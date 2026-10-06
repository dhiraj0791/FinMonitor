import { act, fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";

import type { ImportPreview } from "@/types/api";

// Real import screen -> services/finance (importApi) -> services/api. Mocked: fetch, auth, the
// document picker and expo-file-system's File (to verify the temp copy is deleted).
const API = "https://api.example.test";
jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));
const store = { token: "jwt-alice" as string | null };
jest.mock("@/services/auth", () => ({
  tokenStore: { get: async () => store.token, set: async (t: string) => { store.token = t; }, clear: async () => { store.token = null; } },
  authApi: { login: jest.fn(), register: jest.fn(), me: async () => ({ id: 1, name: "Asha", email: "a@x.co", role: "user", created_at: "" }) },
}));
const mockPick = jest.fn();
jest.mock("expo-document-picker", () => ({ getDocumentAsync: (...a: unknown[]) => mockPick(...a) }));
const mockDeleted: string[] = [];
jest.mock("expo-file-system", () => ({
  File: class MockFile { uri: string; constructor(uri: string) { this.uri = uri; } get exists() { return true; } delete() { mockDeleted.push(this.uri); } },
  Paths: { cache: { uri: "file:///data/app/cache/" } },
}));

const LONG = "Transactions_September_2026_exported_from_my_bank_statement.csv";
const asset = (name = LONG, size = 2048) => ({ canceled: false, assets: [{ name, size, uri: `file:///data/app/cache/DocumentPicker/${name}`, mimeType: "text/comma-separated-values" }] });
const assets = (...names: string[]) => ({ canceled: false, assets: names.map((name) => ({
  name, size: 2048, uri: `file:///data/app/cache/DocumentPicker/${name}`, mimeType: "text/csv" })) });
const txFormat = {
  columns: [
    { name: "date", required: true, description: "Transaction date, YYYY-MM-DD" },
    { name: "description", required: true, description: "Plain text, 1-255 characters" },
    { name: "amount", required: true, description: "Positive number" },
    { name: "category", required: true, description: "One of: ..." },
    { name: "type", required: true, description: "income or expense" },
    { name: "payment_method", required: false, description: "Optional" },
  ],
  allowed_values: {}, max_file_bytes: 5 * 1024 * 1024, max_rows: 10000,
  template_csv: "date,description,amount,category,type,payment_method\n2026-09-01,Salary September,50000.00,Salary,income,bank_transfer\n",
};
const preview = (over: Partial<ImportPreview<unknown>> = {}): ImportPreview<unknown> => ({
  filename: LONG, file_sha256: "a".repeat(64), total_rows: 3, valid_rows: 3, invalid_rows: 0, errors: [], errors_truncated: false,
  sample: [
    { date: "2026-09-01", description: "Salary September", amount: 1234567.89, category: "Salary", transaction_type: "income", payment_method: "bank_transfer" },
    { date: "2026-09-03", description: "Amazon, Hyderabad", amount: 123456.78, category: "Shopping", transaction_type: "expense", payment_method: "upi" },
    { date: "2026-09-05", description: "Netflix subscription", amount: 649, category: "Entertainment", transaction_type: "expense", payment_method: null },
  ],
  already_imported: null, can_import: true, ...over,
});

type R = { status: number; body?: unknown };
let routes: Record<string, (form: any, url: string) => R | Promise<R>>;
const fetchMock = jest.fn();
const sent = (method: string, path: string) => fetchMock.mock.calls.filter(([u, i]) => i.method === method && String(u).replace(API, "").split("?")[0] === path);
/** A field from the multipart body, whichever FormData implementation the test env provides. */
const field = (fd: any, name: string) => (typeof fd.get === "function" ? fd.get(name) : fd.getParts().find((p: any) => p.fieldName === name)?.string);
const fieldNames = (fd: any): string[] => (typeof fd.keys === "function" ? [...fd.keys()] : fd.getParts().map((p: any) => p.fieldName));

beforeEach(() => {
  store.token = "jwt-alice";
  mockDeleted.length = 0;
  mockPick.mockReset().mockResolvedValue(asset());
  routes = {
    "GET /api/transactions/import/format": () => ({ status: 200, body: txFormat }),
    "POST /api/transactions/import/preview": () => ({ status: 200, body: preview() }),
    "POST /api/transactions/import/confirm": () => ({ status: 201, body: { import_id: 5, imported: 3, filename: LONG } }),
    "GET /api/budgets/import/format": () => ({ status: 200, body: { ...txFormat, columns: [
      { name: "year", required: true, description: "Four-digit year" }, { name: "month", required: true, description: "1-12" },
      { name: "category", required: true, description: "not Salary" }, { name: "amount", required: true, description: "Positive" }],
      template_csv: "year,month,category,amount\n2026,7,Food,4500.00\n" } }),
    "GET /api/transactions": () => ({ status: 200, body: [] }),
    "GET /api/budgets/status": () => ({ status: 200, body: { year: 2026, month: 10, period_status: "in_progress", as_of: "",
      thresholds: { warning: 75, near_limit: 90, exceeded: 100 }, categories: [], totals: null } }),
  };
  fetchMock.mockReset().mockImplementation(async (url: string, init: { method: string; body?: unknown }) => {
    const path = url.replace(API, "").split("?")[0];
    const r = await (routes[`${init.method} ${path}`]?.(init.body, url) ?? { status: 404, body: { error: { code: "not_found", message: "Not found" } } });
    return { ok: r.status < 400, status: r.status, headers: new Headers(), json: async () => (r.body === undefined ? Promise.reject(new SyntaxError()) : structuredClone(r.body)) };
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const open = (kind = "transactions") => renderRouter("./app", { initialUrl: `/import/${kind}` });
const ready = () => screen.findByTestId("pick-file");
async function pickAndPreview(kind = "transactions") {
  const app = open(kind);
  await ready();
  await waitFor(() => expect(screen.getByTestId("pick-file")).toBeEnabled()); // format loaded
  await act(async () => { fireEvent.press(screen.getByTestId("pick-file")); });
  return app;
}

describe("transaction CSV import", () => {
  test("entry point from Transactions; format comes from the server (column `type`, limits)", async () => {
    const app = renderRouter("./app", { initialUrl: "/transactions" });
    fireEvent.press(await screen.findByTestId("import-transactions"));
    await waitFor(() => expect(app.getPathname()).toBe("/import/transactions"));
    expect(await screen.findByText(/up to 5\.0 MB and 10,000 rows per file/)).toBeTruthy();
    expect(screen.getByText("type")).toBeTruthy();
    expect(screen.getByText(/2026-09-01,Salary September/)).toBeTruthy();
  });

  test("cancelled picker: nothing happens", async () => {
    mockPick.mockResolvedValue({ canceled: true, assets: null });
    await pickAndPreview();
    expect(sent("POST", "/api/transactions/import/preview")).toHaveLength(0);
    expect(screen.queryByTestId("import-ready")).toBeNull();
  });

  test("the picker allows several files at once", async () => {
    await pickAndPreview();
    expect(mockPick.mock.calls[0][0]).toMatchObject({ multiple: true });
  });

  test("light local checks only: wrong extension / over the server's size limit never upload", async () => {
    mockPick.mockResolvedValue(asset("statement.xlsx"));
    await pickAndPreview();
    expect(await screen.findByText("Choose a .csv file.")).toBeTruthy();
    mockPick.mockResolvedValue(asset("big.csv", 6 * 1024 * 1024));
    await act(async () => { fireEvent.press(screen.getByTestId("pick-file")); });
    expect(await screen.findByText("This file is 6.0 MB; the maximum is 5.0 MB.")).toBeTruthy();
    expect(sent("POST", "/api/transactions/import/preview")).toHaveLength(0);
  });

  test("valid file: checked automatically (no preview button), shown as 'all valid', then confirm with the same file + sha256", async () => {
    const app = await pickAndPreview();
    expect(await screen.findByTestId("import-ready")).toHaveTextContent("✓ 3 rows, all valid");
    expect(screen.getByTestId("import-filename")).toHaveTextContent(`${LONG} · 2 KB`); // long name in full
    expect(screen.queryByText("+ ₹1,234,567.89")).toBeNull();                          // no sample rows any more
    expect(screen.queryByTestId("import-preview")).toBeNull();
    const previewForm = sent("POST", "/api/transactions/import/preview")[0][1].body;
    expect(fieldNames(previewForm)).toEqual(["file"]);
    expect(screen.getByTestId("confirm-import")).toHaveTextContent("Import 1 file (3 transactions)");

    await act(async () => { fireEvent.press(screen.getByTestId("confirm-import")); });
    expect(await screen.findByText("Import complete")).toBeTruthy();
    expect(screen.getByText("3 transactions imported.")).toBeTruthy();
    const confirm = sent("POST", "/api/transactions/import/confirm")[0][1];
    expect(fieldNames(confirm.body).sort()).toEqual(["file", "file_sha256"]); // never a user id
    expect(field(confirm.body, "file_sha256")).toBe("a".repeat(64));
    expect(confirm.headers.Authorization).toBe("Bearer jwt-alice");
    expect(mockDeleted).toContain(`file:///data/app/cache/DocumentPicker/${LONG}`);   // temp copy gone after import

    fireEvent.press(screen.getByText("View Transactions"));
    await waitFor(() => expect(app.getPathname()).toBe("/transactions"));
    await waitFor(() => expect(sent("GET", "/api/transactions").length).toBeGreaterThan(0));
  });

  test("invalid rows: the server's row errors, the file is skipped, Import stays off", async () => {
    routes["POST /api/transactions/import/preview"] = () => ({ status: 200, body: preview({
      valid_rows: 1, invalid_rows: 2, can_import: false, sample: [], errors_truncated: true,
      errors: [{ row: 12, field: "amount", message: "Use a plain number such as 649.00" }, { row: 27, field: "date", message: "Use the date format YYYY-MM-DD" }],
    }) });
    await pickAndPreview();
    expect(await screen.findByTestId("import-failed")).toHaveTextContent("This file will be skipped");
    expect(screen.getByText(/2 rows contain errors/)).toBeTruthy();
    const errs = screen.getAllByTestId("import-error");
    expect(within(errs[0]).getByText("Row 12 · amount")).toBeTruthy();
    expect(within(errs[0]).getByText("Use a plain number such as 649.00")).toBeTruthy();
    expect(within(errs[1]).getByText("Row 27 · date")).toBeTruthy();
    expect(screen.getByText("Only the first 2 problems are listed.")).toBeTruthy();
    expect(screen.getByTestId("confirm-import")).toBeDisabled();
  });

  test("already-imported file (server duplicate check): warned, skipped", async () => {
    routes["POST /api/transactions/import/preview"] = () => ({ status: 200, body: preview({
      can_import: false, already_imported: { imported_at: "2026-09-02T10:00:00", row_count: 3 } }) });
    await pickAndPreview();
    expect(await screen.findByText(/This exact file was already imported on .* \(3 rows\)\. It will be skipped\./)).toBeTruthy();
    expect(screen.getByTestId("confirm-import")).toBeDisabled();
  });

  test("file-level rejection (bad header 422 / 413): the server's message on that file, nothing imported", async () => {
    routes["POST /api/transactions/import/preview"] = () => ({ status: 422, body: { error: { code: "unprocessable",
      message: "Header row: missing column type. Expected columns: date,description,amount,category,type,payment_method." } } });
    await pickAndPreview();
    expect(await screen.findByText(/missing column type/)).toBeTruthy();
    routes["POST /api/transactions/import/preview"] = () => ({ status: 413, body: { error: { code: "payload_too_large", message: "The file is larger than 5 MB" } } });
    mockPick.mockResolvedValue(asset("other.csv"));
    await act(async () => { fireEvent.press(screen.getByTestId("pick-file")); });
    expect(await screen.findByText("The file is larger than 5 MB")).toBeTruthy();
    expect(sent("POST", "/api/transactions/import/confirm")).toHaveLength(0);
    expect(screen.getByTestId("confirm-import")).toBeDisabled();
  });

  test("confirm rejected (409 / atomic failure): that file shows the error, never 'complete'", async () => {
    routes["POST /api/transactions/import/confirm"] = () => ({ status: 409, body: { error: { code: "conflict",
      message: "This file is different from the one you previewed. Preview it again before importing." } } });
    await pickAndPreview();
    await screen.findByTestId("import-ready");
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-import")); });
    expect(await screen.findByText(/different from the one you previewed/)).toBeTruthy();
    expect(screen.getByText("Some files were not imported. See the list above.")).toBeTruthy();
    expect(screen.queryByText("Import complete")).toBeNull();
  });

  test("double tap on Import sends one confirm and keeps 'Import complete'", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    routes["POST /api/transactions/import/confirm"] = async () => { await gate; return { status: 201, body: { import_id: 5, imported: 3, filename: LONG } }; };
    await pickAndPreview();
    await screen.findByTestId("import-ready");
    const btn = screen.getByTestId("confirm-import");
    await act(async () => { fireEvent.press(btn); fireEvent.press(btn); fireEvent.press(btn); });
    await act(async () => { release(); });
    expect(await screen.findByText("Import complete")).toBeTruthy();
    expect(sent("POST", "/api/transactions/import/confirm")).toHaveLength(1);
  });

  test("several files at once: each is checked, one Import saves every valid file", async () => {
    mockPick.mockResolvedValue(assets("Jan.csv", "Feb.csv", "Mar.csv"));
    await pickAndPreview();
    await waitFor(() => expect(screen.getAllByTestId("import-ready")).toHaveLength(3));
    expect(sent("POST", "/api/transactions/import/preview")).toHaveLength(3);
    expect(screen.getByTestId("confirm-import")).toHaveTextContent("Import 3 files (9 transactions)");
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-import")); });
    expect(await screen.findByText("Import complete")).toBeTruthy();
    expect(sent("POST", "/api/transactions/import/confirm")).toHaveLength(3);
    expect(screen.getByText("9 transactions imported.")).toBeTruthy();
  });

  test("a bad file in the batch is skipped; the valid ones still import", async () => {
    let n = 0;
    routes["POST /api/transactions/import/preview"] = () => ({ status: 200, body: ++n === 2
      ? preview({ valid_rows: 0, invalid_rows: 1, can_import: false, sample: [], errors: [{ row: 2, field: "amount", message: "Use a plain number such as 649.00" }] })
      : preview() });
    mockPick.mockResolvedValue(assets("Jan.csv", "Bad.csv", "Mar.csv"));
    await pickAndPreview();
    await waitFor(() => expect(screen.getAllByTestId("import-ready")).toHaveLength(2));
    expect(screen.getByTestId("confirm-import")).toHaveTextContent("Import 2 files (6 transactions)");
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-import")); });
    await waitFor(() => expect(sent("POST", "/api/transactions/import/confirm")).toHaveLength(2));
  });

  test("files can be added in steps; the same file twice is ignored", async () => {
    mockPick.mockResolvedValueOnce(assets("Jan.csv")).mockResolvedValueOnce(assets("Jan.csv", "Feb.csv"));
    await pickAndPreview();
    await screen.findByTestId("import-ready");
    await act(async () => { fireEvent.press(screen.getByTestId("pick-file")); });
    await waitFor(() => expect(screen.getAllByTestId("import-ready")).toHaveLength(2));
    expect(screen.getAllByTestId("import-filename").map((n) => n.props.children.join?.("") ?? "")).toHaveLength(2);
    expect(sent("POST", "/api/transactions/import/preview")).toHaveLength(2);       // Jan.csv was not checked twice
  });

  test("at most 10 files: the rest are left out and the user is told", async () => {
    mockPick.mockResolvedValue(assets(...Array.from({ length: 12 }, (_, i) => `f${i}.csv`)));
    await pickAndPreview();
    await waitFor(() => expect(screen.getAllByTestId("import-ready")).toHaveLength(10));
    expect(screen.getByText(/You can import at most 10 files at a time\. Only the first 10 of the files you chose were added\./)).toBeTruthy();
    expect(sent("POST", "/api/transactions/import/preview")).toHaveLength(10);
  });

  test("trash icon asks first; Cancel keeps the file, Remove drops it and its temp copy", async () => {
    mockPick.mockResolvedValue(assets("Jan.csv", "Feb.csv"));
    await pickAndPreview();
    await waitFor(() => expect(screen.getAllByTestId("import-ready")).toHaveLength(2));
    fireEvent.press(screen.getByTestId("remove-Jan.csv"));
    expect(await screen.findByText("Remove this file?")).toBeTruthy();
    fireEvent.press(within(screen.getByTestId("confirm-dialog")).getByText("Cancel"));   // the dialog's own Cancel
    await waitFor(() => expect(screen.queryByText("Remove this file?")).toBeNull());
    expect(screen.getAllByTestId("import-ready")).toHaveLength(2);
    fireEvent.press(screen.getByTestId("remove-Jan.csv"));
    fireEvent.press(await screen.findByTestId("confirm-action"));
    await waitFor(() => expect(screen.getAllByTestId("import-ready")).toHaveLength(1));
    expect(mockDeleted).toContain("file:///data/app/cache/DocumentPicker/Jan.csv");
    expect(screen.getByTestId("confirm-import")).toHaveTextContent("Import 1 file (3 transactions)");
  });

  test("401 during preview signs out", async () => {
    routes["POST /api/transactions/import/preview"] = () => ({ status: 401, body: { error: { code: "unauthorized", message: "x" } } });
    const app = await pickAndPreview();
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
  });

  test("Cancel discards the temp copy", async () => {
    const app = await pickAndPreview();
    await screen.findByTestId("import-ready");
    fireEvent.press(screen.getByText("Cancel"));
    await waitFor(() => expect(app.getPathname()).toBe("/transactions"));
    expect(mockDeleted).toContain(`file:///data/app/cache/DocumentPicker/${LONG}`);
  });
});

describe("budget CSV import", () => {
  const budgetPreview = (over: Partial<ImportPreview<unknown>> = {}) => preview({
    filename: "Budgets_January_2026.csv", total_rows: 2, valid_rows: 2,
    sample: [{ category: "Food", month: 1, year: 2026, budget_amount: 5000 }, { category: "Transportation", month: 1, year: 2026, budget_amount: 1234567.89 }],
    ...over,
  });

  test("valid file: checked, shown as 'all valid', confirm imports, View Budgets", async () => {
    mockPick.mockResolvedValue(asset("Budgets_January_2026.csv"));
    routes["POST /api/budgets/import/preview"] = () => ({ status: 200, body: budgetPreview() });
    routes["POST /api/budgets/import/confirm"] = () => ({ status: 201, body: { import_id: null, imported: 2, filename: "Budgets_January_2026.csv" } });
    const app = await pickAndPreview("budgets");
    expect(await screen.findByTestId("import-ready")).toHaveTextContent("✓ 2 rows, all valid");
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-import")); });
    expect(await screen.findByText("2 budgets imported.")).toBeTruthy();
    fireEvent.press(screen.getByText("View Budgets"));
    await waitFor(() => expect(app.getPathname()).toBe("/budgets"));
  });

  test("Salary / duplicate budgets are rejected by the server and shown as row errors", async () => {
    mockPick.mockResolvedValue(asset("Budgets.csv"));
    routes["POST /api/budgets/import/preview"] = () => ({ status: 200, body: budgetPreview({
      valid_rows: 0, invalid_rows: 2, can_import: false, sample: [],
      errors: [
        { row: 2, field: "category", message: "Input should be 'Food', 'Transportation', 'Bills', 'Shopping', 'Entertainment', 'Healthcare', 'Rent', 'Education', 'Investment' or 'Other'" },
        { row: 3, field: "category", message: "A budget already exists for Food / January 2026. Edit it on the Budgets page instead" },
      ] }) });
    await pickAndPreview("budgets");
    expect(await screen.findByTestId("import-failed")).toBeTruthy();
    expect(screen.getByText(/A budget already exists for Food \/ January 2026/)).toBeTruthy();
    expect(screen.getByTestId("confirm-import")).toBeDisabled();
    expect(sent("POST", "/api/budgets/import/confirm")).toHaveLength(0);
  });
});

test("an import makes Home refetch on its next focus", async () => {
  routes["GET /api/analytics/overview"] = () => ({ status: 500, body: {} });
  const overview = () => sent("GET", "/api/analytics/overview").length;
  const app = renderRouter("./app", { initialUrl: "/home" });
  await waitFor(() => expect(overview()).toBe(1));
  fireEvent.press(screen.getByRole("button", { name: /Transactions/ }));
  fireEvent.press(await screen.findByTestId("import-transactions"));
  await waitFor(() => expect(app.getPathname()).toBe("/import/transactions"));
  await waitFor(() => expect(screen.getByTestId("pick-file")).toBeEnabled());
  await act(async () => { fireEvent.press(screen.getByTestId("pick-file")); });
  await waitFor(() => expect(screen.getByTestId("confirm-import")).toBeEnabled());
  await act(async () => { fireEvent.press(screen.getByTestId("confirm-import")); });
  fireEvent.press(await screen.findByText("View Transactions"));
  fireEvent.press(screen.getByRole("button", { name: /Home/ }));
  await waitFor(() => expect(overview()).toBe(2));
});

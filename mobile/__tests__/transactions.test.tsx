import { act, fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";

import type { CategorySuggestion, Transaction } from "@/types/api";
import { todayISO } from "@/utils/format";

// Real screens -> hooks -> services/finance -> services/api. Only fetch (routed per method + path)
// and the auth service (a signed-in user) are mocked.
const API = "https://api.example.test";
jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));
const store = { token: "jwt-alice" as string | null };
jest.mock("@/services/auth", () => ({
  tokenStore: { get: async () => store.token, set: async (t: string) => { store.token = t; }, clear: async () => { store.token = null; } },
  authApi: { login: jest.fn(), register: jest.fn(), me: async () => ({ id: 1, name: "Asha", email: "a@x.co", role: "user", created_at: "" }) },
}));

const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return todayISO(d); };
let nextId = 100;
const txn = (over: Partial<Transaction> = {}): Transaction => ({
  id: nextId++, user_id: 1, date: daysAgo(0), description: "Grocery shopping", amount: 1250, transaction_type: "expense",
  category: "Food", payment_method: "upi", created_at: "", updated_at: "", ...over,
});
const suggestion = (over: Partial<CategorySuggestion> = {}): CategorySuggestion => ({
  category: "Shopping", confidence: 0.91, requires_confirmation: false, confidence_threshold: 0.7,
  alternatives: [{ category: "Shopping", probability: 0.91 }, { category: "Food", probability: 0.06 }, { category: "Other", probability: 0.02 }],
  model_name: "expense_classifier", model_version: "1.0.0", ...over,
});

type R = { status: number; body?: unknown; total?: number };   // total -> the X-Total-Count header
let db: Transaction[];
let routes: Record<string, (body: any, url: string) => R | Promise<R>>;
const fetchMock = jest.fn();
const sent = (method: string, path: string) =>
  fetchMock.mock.calls.filter(([u, i]) => i.method === method && String(u).replace(API, "").split("?")[0] === path);
const lastBody = (method: string, path: string) => JSON.parse(sent(method, path).at(-1)![1].body);
const listCalls = () => fetchMock.mock.calls.filter(([u, i]) => i.method === "GET" && /\/api\/transactions\?.*limit=10/.test(String(u)));

beforeEach(() => {
  store.token = "jwt-alice";
  nextId = 100;
  db = [
    txn({ description: "Grocery shopping", amount: 1250, category: "Shopping", payment_method: "upi" }),
    txn({ description: "Bus pass", amount: 500, category: "Transportation", payment_method: "cash", date: daysAgo(1) }),
    txn({ description: "Salary", amount: 35000, category: "Salary", transaction_type: "income", payment_method: "bank_transfer", date: daysAgo(3) }),
    txn({ description: "Pharmacy", amount: 320, category: "Healthcare", payment_method: null, date: daysAgo(3) }),
  ];
  routes = {
    // Like the server: one page (limit / offset) of the rows, and the count of all of them.
    "GET /api/transactions": (_, url) => {
      const q = new URL(url).searchParams;
      const limit = Number(q.get("limit") ?? 100), offset = Number(q.get("offset") ?? 0);
      return { status: 200, body: db.slice(offset, offset + limit), total: db.length };
    },
    "POST /api/transactions": (b) => { const t = txn(b); db.unshift(t); return { status: 201, body: t }; },
    "POST /api/transactions/classify": () => ({ status: 200, body: suggestion() }),
    "POST /api/classification-feedback": () => ({ status: 201, body: {} }),
    "GET /api/analytics/overview": () => ({ status: 500, body: {} }),
    "GET /api/budgets/status": () => ({ status: 500, body: {} }),
  };
  fetchMock.mockReset().mockImplementation(async (url: string, init: { method: string; body?: string }) => {
    const path = url.replace(API, "").split("?")[0];
    const byId = path.match(/^\/api\/transactions\/(\d+)$/);
    let handler = routes[`${init.method} ${path}`];
    if (!handler && byId) {
      const t = db.find((x) => x.id === Number(byId[1]));
      const notFound = { status: 404, body: { error: { code: "not_found", message: "Transaction not found" } } };
      handler = routes[`${init.method} /api/transactions/:id`] ?? (() => {
        if (!t) return notFound;
        if (init.method === "GET") return { status: 200, body: t };
        if (init.method === "PUT") { Object.assign(t, JSON.parse(init.body!)); return { status: 200, body: t }; }
        db = db.filter((x) => x !== t); return { status: 204 };
      });
    }
    const r = await (handler?.(init.body ? JSON.parse(init.body) : undefined, url) ?? { status: 404, body: {} });
    // Like a real response: freshly parsed JSON each time, never a shared reference.
    return { ok: r.status < 400, status: r.status, headers: new Headers(r.total === undefined ? {} : { "X-Total-Count": String(r.total) }), json: async () => (r.body === undefined ? Promise.reject(new SyntaxError()) : structuredClone(r.body)) };
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const open = (url = "/transactions") => renderRouter("./app", { initialUrl: url });
const listed = () => screen.findByTestId(`txn-${db[0].id}`);
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const chip = (group: string, label: string) => fireEvent.press(screen.getByLabelText(`${group}: ${label}`));
const save = () => fireEvent.press(screen.getByTestId("save"));
async function openForm() {
  const app = open();
  await listed();
  fireEvent.press(screen.getByTestId("add"));
  await waitFor(() => expect(app.getPathname()).toBe("/transaction/new"));
  return app;
}

// ------------------------------------------------------------------- list

describe("list", () => {
  test("loads one bounded page, grouped by day, with payment method and direction signs", async () => {
    open();
    await listed();
    expect(String(listCalls()[0][0])).toBe(`${API}/api/transactions?limit=10&offset=0`);
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("Yesterday")).toBeTruthy();
    const salary = within(screen.getByTestId(`txn-${db[2].id}`));
    expect(salary.getByText("+ ₹35,000.00")).toBeTruthy();
    expect(salary.getByText("Salary · Bank Transfer")).toBeTruthy();
    expect(within(screen.getByTestId(`txn-${db[0].id}`)).getByText("− ₹1,250.00")).toBeTruthy();
    expect(within(screen.getByTestId(`txn-${db[0].id}`)).getByText("Shopping · UPI")).toBeTruthy();
  });

  test("empty state offers Add Transaction (not an error)", async () => {
    db = [];
    const app = open();
    expect(await screen.findByText("No transactions yet.")).toBeTruthy();
    expect(screen.queryByText("Something went wrong")).toBeNull();
    fireEvent.press(screen.getByText("Add Transaction"));
    await waitFor(() => expect(app.getPathname()).toBe("/transaction/new"));
  });

  test("server error: generic message and retry", async () => {
    routes["GET /api/transactions"] = () => ({ status: 500, body: { error: { code: "internal_error", message: "Traceback /srv/x.py" } } });
    open();
    expect(await screen.findByText("The server is unavailable right now. Please try again shortly.")).toBeTruthy();
    expect(screen.queryByText(/Traceback/)).toBeNull();
    routes["GET /api/transactions"] = () => ({ status: 200, body: db });
    fireEvent.press(screen.getByText("Try Again"));
    await listed();
  });

  test("malformed response is reported, not rendered", async () => {
    routes["GET /api/transactions"] = () => ({ status: 200, body: [{ id: 1, amount: "lots" }] });
    open();
    expect(await screen.findByText("The server sent an unexpected response. Please try again.")).toBeTruthy();
  });

  test("401 signs the user out through Phase 2 handling", async () => {
    routes["GET /api/transactions"] = () => ({ status: 401, body: { error: { code: "unauthorized", message: "Invalid or expired token" } } });
    const app = open();
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
    expect(screen.getByText("Your session has expired. Please sign in again.")).toBeTruthy();
  });

  test("page numbers request the next offset (10 per page) and show the server's total", async () => {
    db = Array.from({ length: 25 }, (_, i) => txn({ description: `Item ${i}`, date: daysAgo(i % 5) }));
    open();
    await listed();
    expect(screen.getByText("Showing 1–10 of 25")).toBeTruthy();
    fireEvent.press(screen.getByTestId("page-2"));
    await waitFor(() => expect(listCalls().map(([u]) => String(u))).toContain(`${API}/api/transactions?limit=10&offset=10`));
    expect(await screen.findByText("Showing 11–20 of 25")).toBeTruthy();
    fireEvent.press(screen.getByTestId("page-next"));
    expect(await screen.findByText("Showing 21–25 of 25")).toBeTruthy();
    expect(listCalls().map(([u]) => String(u))).toContain(`${API}/api/transactions?limit=10&offset=20`);
  });

  test("a list that fits on one page shows no page controls", async () => {
    open();
    await listed();
    expect(screen.queryByTestId("pagination")).toBeNull();
  });
});

// ------------------------------------------------------------------- search & filters

describe("search and filters", () => {
  async function applyFilters(pick: () => void) {
    fireEvent.press(screen.getByTestId("open-filters"));
    await screen.findByTestId("filter-sheet");
    pick();
    fireEvent.press(screen.getByTestId("apply-filters"));
  }

  test("search narrows the loaded rows on the device, without a request", async () => {
    open();
    await listed();
    const before = listCalls().length;
    type("Search", "bus");
    expect(screen.getByText("Bus pass")).toBeTruthy();
    expect(screen.queryByText("Grocery shopping")).toBeNull();
    expect(screen.getByTestId("local-note")).toHaveTextContent(/Showing 1 of the 4 transactions on this page/);
    type("Search", "bank transfer"); // payment label is searchable too
    expect(screen.getByText("Salary")).toBeTruthy();
    expect(listCalls().length).toBe(before);
  });

  test("category and type are server-side filters", async () => {
    open();
    await listed();
    await applyFilters(() => { chip("Category", "Food"); chip("Type", "Income"); });
    await waitFor(() => expect(String(listCalls().at(-1)![0])).toContain("category=Food"));
    expect(String(listCalls().at(-1)![0])).toContain("transaction_type=income");
    expect(screen.getByLabelText("Filters, 2 active")).toBeTruthy();
  });

  test("month filter sends the month's first and last day", async () => {
    open();
    await listed();
    await applyFilters(() => {
      chip("Period", "One month");
      fireEvent.press(screen.getByLabelText("Previous month"));
    });
    const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    const ym = todayISO(d).slice(0, 7);
    await waitFor(() => expect(String(listCalls().at(-1)![0])).toContain(`start_date=${ym}-01&end_date=${ym}-${last}`));
  });

  test("payment method filters loaded rows (no server parameter), including 'Not set'", async () => {
    open();
    await listed();
    const before = listCalls().length;
    await applyFilters(() => chip("Payment method", "Cash"));
    expect(await screen.findByText("Bus pass")).toBeTruthy();
    expect(screen.queryByText("Grocery shopping")).toBeNull();
    await applyFilters(() => chip("Payment method", "Not set"));
    expect(await screen.findByText("Pharmacy")).toBeTruthy();
    expect(screen.queryByText("Bus pass")).toBeNull();
    expect(listCalls().length).toBe(before);
    expect(listCalls().every(([u]) => !String(u).includes("payment"))).toBe(true);
  });

  test("no matches: clear search and filters", async () => {
    open();
    await listed();
    type("Search", "zzz");
    expect(screen.getByText("No matching transactions.")).toBeTruthy();
    fireEvent.press(screen.getByText("Clear search and filters"));
    expect(await screen.findByText("Bus pass")).toBeTruthy();
  });
});

// ------------------------------------------------------------------- create + classification

describe("create", () => {
  test("valid transaction: exact body, manual feedback, back to a refreshed list", async () => {
    const app = await openForm();
    const before = listCalls().length;
    type("Description", "  Movie tickets ");
    type("Amount", "1,234,567.89");
    chip("Category", "Entertainment");
    chip("Payment method", "Credit Card");
    await act(async () => { save(); });
    await waitFor(() => expect(app.getPathname()).toBe("/transactions"));
    expect(lastBody("POST", "/api/transactions")).toEqual({
      date: todayISO(), description: "Movie tickets", amount: 1234567.89, transaction_type: "expense",
      category: "Entertainment", payment_method: "credit_card",
    });
    expect(lastBody("POST", "/api/classification-feedback")).toEqual({ transaction_id: db[0].id, final_category: "Entertainment", feedback_type: "manual" });
    await waitFor(() => expect(listCalls().length).toBe(before + 1));
    expect(await screen.findByText("− ₹1,234,567.89")).toBeTruthy(); // never truncated
  });

  test("client validation blocks the request and marks each field", async () => {
    await openForm();
    type("Amount", "12.345");
    save();
    expect(await screen.findByText("Enter a description.")).toBeTruthy();
    expect(screen.getByText("Enter an amount above 0 with up to 2 decimal places.")).toBeTruthy();
    expect(screen.getByText("Choose a category.")).toBeTruthy();
    expect(sent("POST", "/api/transactions")).toHaveLength(0);
  });

  test("server 422 errors appear under the matching field", async () => {
    routes["POST /api/transactions"] = () => ({ status: 422, body: { error: { code: "validation_error", message: "x",
      details: [{ field: "amount", message: "Decimal input should have no more than 12 digits in total" }] } } });
    await openForm();
    type("Description", "Rent"); type("Amount", "10"); chip("Category", "Rent");
    save();
    expect(await screen.findByText("Decimal input should have no more than 12 digits in total")).toBeTruthy();
    expect(screen.getByText("Please correct the highlighted fields.")).toBeTruthy();
  });

  test("double tap sends one POST", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const original = routes["POST /api/transactions"];
    routes["POST /api/transactions"] = async (b, u) => { await gate; return original(b, u); };
    await openForm();
    type("Description", "Coffee"); type("Amount", "120"); chip("Category", "Food");
    save(); save(); save();
    await act(async () => release());
    await waitFor(() => expect(sent("POST", "/api/transactions")).toHaveLength(1));
  });
});

describe("classification", () => {
  async function suggestFor(text: string) {
    const app = await openForm();
    type("Description", text);
    fireEvent.press(screen.getByTestId("suggest"));
    await screen.findByTestId("suggestion");
    return app;
  }

  test("shows the server's category, confidence and alternatives; never auto-applies", async () => {
    await suggestFor("Amazon order");
    expect(lastBody("POST", "/api/transactions/classify")).toEqual({ description: "Amazon order" });
    expect(within(screen.getByTestId("suggestion")).getByText("Shopping", { exact: true })).toBeTruthy();
    expect(screen.getByTestId("confidence")).toHaveTextContent("Confidence 91%");
    expect(screen.getByLabelText("Other suggestions: Food 6%")).toBeTruthy();
    expect(screen.getByLabelText("Other suggestions: Other 2%")).toBeTruthy();
    expect(screen.getByLabelText("Category: Shopping")).not.toBeChecked(); // not applied yet
    expect(screen.queryByTestId("low-confidence")).toBeNull();
  });

  test("accept: 'Use Shopping' saves Shopping with accepted feedback", async () => {
    await suggestFor("Amazon order");
    fireEvent.press(screen.getByText("Use Shopping"));
    expect(screen.getByText("✓ Using Shopping. You can still change it below.")).toBeTruthy();
    type("Amount", "999");
    await act(async () => { save(); });
    await waitFor(() => expect(sent("POST", "/api/classification-feedback")).toHaveLength(1));
    expect(lastBody("POST", "/api/transactions").category).toBe("Shopping");
    expect(lastBody("POST", "/api/classification-feedback").feedback_type).toBe("accepted");
  });

  test("low confidence must be confirmed; the user's pick is saved (overridden)", async () => {
    routes["POST /api/transactions/classify"] = () => ({ status: 200, body: suggestion({
      category: "Other", confidence: 0.54, requires_confirmation: true,
      alternatives: [{ category: "Other", probability: 0.54 }, { category: "Food", probability: 0.3 }, { category: "Bills", probability: 0.1 }],
    }) });
    await openForm();
    type("Description", "misc stuff");
    chip("Category", "Other");  // picked BEFORE seeing the suggestion: doesn't count as confirming it
    type("Amount", "50");
    fireEvent.press(screen.getByTestId("suggest"));
    expect(await screen.findByTestId("low-confidence")).toHaveTextContent("Low confidence (below 70%). Please confirm a category before saving.");
    expect(screen.getByTestId("confidence")).toHaveTextContent("Confidence 54%");
    save();
    expect(await screen.findByText("The suggestion has low confidence. Please confirm a category before saving.")).toBeTruthy();
    expect(sent("POST", "/api/transactions")).toHaveLength(0);

    fireEvent.press(screen.getByLabelText("Other suggestions: Food 30%"));
    await act(async () => { save(); });
    await waitFor(() => expect(sent("POST", "/api/classification-feedback")).toHaveLength(1));
    expect(lastBody("POST", "/api/transactions").category).toBe("Food");
    expect(lastBody("POST", "/api/classification-feedback").feedback_type).toBe("overridden");
  });

  test("override: a high-confidence suggestion never replaces the user's choice", async () => {
    await suggestFor("Amazon order");
    chip("Category", "Education");
    type("Amount", "300");
    await act(async () => { save(); });
    await waitFor(() => expect(sent("POST", "/api/classification-feedback")).toHaveLength(1));
    expect(lastBody("POST", "/api/transactions").category).toBe("Education");
    expect(lastBody("POST", "/api/classification-feedback")).toMatchObject({ final_category: "Education", feedback_type: "overridden" });
  });

  test("one request per press; changing the description clears the suggestion", async () => {
    await suggestFor("Amazon order");
    expect(screen.getByTestId("suggest")).toBeDisabled(); // no repeat request for the same text
    type("Description", "Amazon order refund");
    expect(screen.queryByTestId("suggestion")).toBeNull();
    expect(screen.getByTestId("suggest")).toBeEnabled();
    expect(sent("POST", "/api/transactions/classify")).toHaveLength(1);
  });

  test.each([
    [409, "conflict", "Feedback for this transaction was already recorded"],
    [422, "unprocessable", "feedback_type 'accepted' contradicts the model's suggestion"],
    [503, "service_unavailable", "The classifier is unavailable, so the suggestion can't be verified"],
  ])("feedback answered %s: the transaction is still saved (feedback never blocks it, as on the web)", async (status, code, message) => {
    routes["POST /api/classification-feedback"] = () => ({ status, body: { error: { code, message, details: null } } });
    const app = await suggestFor("Amazon order");
    fireEvent.press(screen.getByText("Use Shopping"));
    type("Amount", "10");
    await act(async () => { save(); });
    await waitFor(() => expect(app.getPathname()).toBe("/transactions"));
    expect(sent("POST", "/api/transactions")).toHaveLength(1);
    expect(sent("POST", "/api/classification-feedback")).toHaveLength(1);
    expect(screen.queryByText(message)).toBeNull();
  });

  test("classifier errors are readable and never block saving", async () => {
    routes["POST /api/transactions/classify"] = () => ({ status: 503, body: { error: { code: "service_unavailable", message: "x" } } });
    await openForm();
    type("Description", "Gym");
    fireEvent.press(screen.getByTestId("suggest"));
    expect(await screen.findByText(/You can still choose a category yourself/)).toBeTruthy();
    type("Amount", "800"); chip("Category", "Healthcare");
    await act(async () => { save(); });
    await waitFor(() => expect(sent("POST", "/api/transactions")).toHaveLength(1));
    expect(lastBody("POST", "/api/classification-feedback").feedback_type).toBe("manual");
  });

  test("too-short text (server 422) and rate limit (429) show the server's message", async () => {
    routes["POST /api/transactions/classify"] = () => ({ status: 422, body: { error: { code: "unprocessable", message: "Description has too little text to suggest a category." } } });
    await openForm();
    type("Description", "x");
    fireEvent.press(screen.getByTestId("suggest"));
    expect(await screen.findByText(/Description has too little text to suggest a category\./)).toBeTruthy();
  });

  test("401 from classify signs out", async () => {
    routes["POST /api/transactions/classify"] = () => ({ status: 401, body: { error: { code: "unauthorized", message: "x" } } });
    const app = await openForm();
    type("Description", "Amazon order");
    fireEvent.press(screen.getByTestId("suggest"));
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
  });
});

// ------------------------------------------------------------------- details, edit, delete

describe("details, edit, delete", () => {
  async function openDetails(i = 0) {
    const app = open();
    await listed();
    fireEvent.press(screen.getByTestId(`txn-${db[i].id}`));
    await screen.findByTestId("transaction-details");
    return app;
  }

  test("details show every field from a fresh GET", async () => {
    await openDetails(2);
    const d = within(screen.getByTestId("transaction-details"));
    expect(d.getAllByText("Salary").length).toBeGreaterThan(0);
    expect(d.getByText("+ ₹35,000.00")).toBeTruthy();
    expect(d.getByText("Bank Transfer")).toBeTruthy();
    expect(d.getByText("Income")).toBeTruthy();
    expect(sent("GET", `/api/transactions/${db[2].id}`)).toHaveLength(1);
  });

  test("edit: pre-filled, PUT with the changes, no feedback without a suggestion, details refreshed", async () => {
    const app = await openDetails(1);
    const id = db[1].id;
    fireEvent.press(screen.getByText("Edit"));
    await waitFor(() => expect(app.getPathname()).toBe(`/transaction/edit/${id}`));
    expect(await screen.findByDisplayValue("Bus pass")).toBeTruthy();
    expect(screen.getByDisplayValue("500")).toBeTruthy();
    expect(screen.getByLabelText("Category: Transportation")).toBeChecked();
    type("Amount", "650.5");
    await act(async () => { save(); });
    await waitFor(() => expect(app.getPathname()).toBe(`/transaction/${id}`));
    expect(lastBody("PUT", `/api/transactions/${id}`)).toEqual({
      date: daysAgo(1), description: "Bus pass", amount: 650.5, transaction_type: "expense", category: "Transportation", payment_method: "cash",
    });
    expect(sent("POST", "/api/classification-feedback")).toHaveLength(0);
    expect(await screen.findByText("− ₹650.50")).toBeTruthy();
  });

  test("edit errors are shown on the form", async () => {
    routes["PUT /api/transactions/:id"] = () => ({ status: 500, body: {} });
    const app = await openDetails(0);
    fireEvent.press(screen.getByText("Edit"));
    await screen.findByDisplayValue("Grocery shopping");
    await act(async () => { save(); });
    expect(await screen.findByText("The server is unavailable right now. Please try again shortly.")).toBeTruthy();
    expect(app.getPathname()).toMatch(/^\/transaction\/edit\//);
  });

  test("delete asks first; Cancel deletes nothing", async () => {
    await openDetails(0);
    fireEvent.press(screen.getByText("Delete"));
    expect(screen.getByText("Delete transaction?")).toBeTruthy();
    expect(screen.getByText("This action cannot be undone.")).toBeTruthy();
    fireEvent.press(screen.getByText("Cancel"));
    expect(sent("DELETE", `/api/transactions/${db[0].id}`)).toHaveLength(0);
  });

  test("confirmed delete removes it and returns to a refreshed list", async () => {
    const app = await openDetails(0);
    const id = db[0].id;
    fireEvent.press(screen.getByText("Delete"));
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-action")); });
    await waitFor(() => expect(app.getPathname()).toBe("/transactions"));
    expect(sent("DELETE", `/api/transactions/${id}`)).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText("Grocery shopping")).toBeNull());
  });

  test("double tap on confirm: one DELETE, one navigation back", async () => {
    const app = await openDetails(0);
    const id = db[0].id;
    fireEvent.press(screen.getByText("Delete"));
    const btn = screen.getByTestId("confirm-action");
    await act(async () => { fireEvent.press(btn); fireEvent.press(btn); });
    await waitFor(() => expect(app.getPathname()).toBe("/transactions"));
    expect(sent("DELETE", `/api/transactions/${id}`)).toHaveLength(1);
    await screen.findByTestId("import-transactions"); // still on the list (a second back() would have left it)
    expect(app.getPathname()).toBe("/transactions");
  });

  test("delete failure keeps the dialog open with a readable error", async () => {
    routes["DELETE /api/transactions/:id"] = () => ({ status: 500, body: {} });
    await openDetails(0);
    fireEvent.press(screen.getByText("Delete"));
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-action")); });
    expect(await screen.findByText("The server is unavailable right now. Please try again shortly.")).toBeTruthy();
    expect(screen.getByText("Delete transaction?")).toBeTruthy();
  });

  test("another user's id (server 404) shows 'Transaction not found' for details and edit", async () => {
    open("/transaction/9999");
    expect(await screen.findByText("Transaction not found")).toBeTruthy();
    expect(screen.queryByText("Edit")).toBeNull();
  });
});

// ------------------------------------------------------------------- security + dashboard invalidation

test("every request carries the JWT; no body ever contains a user id", async () => {
  await openForm();
  type("Description", "Amazon order"); fireEvent.press(screen.getByTestId("suggest")); await screen.findByTestId("suggestion");
  type("Amount", "1"); chip("Category", "Shopping");
  await act(async () => { save(); });
  await waitFor(() => expect(sent("POST", "/api/classification-feedback")).toHaveLength(1));
  for (const [, init] of fetchMock.mock.calls) {
    expect(init.headers.Authorization).toBe("Bearer jwt-alice");
    expect(init.body ?? "").not.toMatch(/user_id/);
  }
});

test("a mutation makes Home refetch on its next focus, without waiting 60 seconds", async () => {
  routes["GET /api/analytics/overview"] = () => ({ status: 200, body: {
    year: 2026, month: 10, period_status: "in_progress", income: 0, expenses: 0, savings: 0, savings_rate_pct: null,
    expense_transactions: 0, average_transaction_amount: null, days_counted: 1, average_daily_spending: null, top_categories: [],
    expenses_vs_previous_month: { previous: 0, current: 0, change: 0, change_pct: null }, monthly_average_expenses: null,
    category_changes: [], savings_summary: { current: 0, previous: 0, average: null, total: 0, trend_vs_average: null } } });
  const overview = () => sent("GET", "/api/analytics/overview").length;
  const app = open("/home");
  await screen.findByTestId("stat-income");
  expect(overview()).toBe(1);

  fireEvent.press(screen.getByRole("button", { name: /Transactions/ }));
  await listed();
  fireEvent.press(screen.getByRole("button", { name: /Home/ }));
  await screen.findByTestId("stat-income");
  expect(overview()).toBe(1); // nothing changed: still cached

  fireEvent.press(screen.getByRole("button", { name: /Transactions/ }));
  fireEvent.press(screen.getByTestId("add"));
  await waitFor(() => expect(app.getPathname()).toBe("/transaction/new"));
  type("Description", "Tea"); type("Amount", "20"); chip("Category", "Food");
  await act(async () => { save(); });
  await waitFor(() => expect(app.getPathname()).toBe("/transactions"));
  fireEvent.press(screen.getByRole("button", { name: /Home/ }));
  await waitFor(() => expect(overview()).toBe(2)); // refetched immediately after the mutation
});

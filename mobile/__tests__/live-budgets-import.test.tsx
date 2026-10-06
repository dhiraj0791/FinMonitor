/// <reference types="node" />
/**
 * Live budgets + CSV import against a REAL running FastAPI backend (skipped unless LIVE_API_URL is
 * set). Use a throwaway server/database: this creates users, budgets and imports.
 *
 *   LIVE_API_URL=http://127.0.0.1:8765 npx jest live-budgets-import
 *
 * Uploads go through the app's own code (services/finance uploadForm) using React Native's FormData
 * semantics: a { uri, name, type } part whose file is read from disk, as on a device.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { act, fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";

import { ApiError, configureApi, request } from "@/services/api";
import { authApi } from "@/services/auth";
import { budgetsApi, importApi, transactionsApi, type PickedFile } from "@/services/finance";
import { assertIsolatedServer } from "@/test-utils/liveEnv";
import { installNodeFetch, RNFormData } from "@/test-utils/nodeFetch";
import type { TransactionInput } from "@/types/api";
import { shiftMonth, thisMonth } from "@/utils/format";
import { registerInput } from "@/test-utils/registerInput";

const API = process.env.LIVE_API_URL;
const live = API ? describe : describe.skip;

jest.mock("@/services/config", () => ({
  config: { apiUrl: process.env.LIVE_API_URL ?? "", error: null, isDev: true, requestTimeoutMs: 15000, currency: "INR" },
}));
const mockKeystore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: async (k: string) => mockKeystore.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeystore.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeystore.delete(k); },
}));
const mockPick = jest.fn();
jest.mock("expo-document-picker", () => ({ getDocumentAsync: (...a: unknown[]) => mockPick(...a) }));
jest.mock("expo-file-system", () => ({ File: class MockFile { get exists() { return false; } delete() {} } }));

jest.setTimeout(90_000);
beforeAll(assertIsolatedServer); // user models must go to the server's temp USER_MODELS_DIR
beforeAll(() => { installNodeFetch(); (globalThis as any).FormData = RNFormData; });

const run = Date.now().toString(36);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "csv-"));
/** Writes a CSV to a temp file and returns it as the picker would (file:// uri). */
function csv(name: string, text: string): PickedFile {
  const p = path.join(dir, name);
  fs.writeFileSync(p, text);
  return { name, size: fs.statSync(p).size, uri: pathToFileURL(p).href };
}
const status = (p: Promise<unknown>) => p.then(() => 200, (e) => (e instanceof ApiError ? e.status : -1));
let tokenA = "", tokenB = "";
const as = (t: string) => configureApi({ getToken: () => t, onUnauthorized: () => {} });
const now = thisMonth();
const next = shiftMonth(now, 1);

live("live backend: budgets + CSV import", () => {
  let foodId = 0;

  beforeAll(async () => {
    for (const [who, set] of [["a", (t: string) => (tokenA = t)], ["b", (t: string) => (tokenB = t)]] as const) {
      const u = { name: `Imp ${who}`, email: `imp.${who}.${run}@example.com`, password: `password-${who}-123` };
      await authApi.register(registerInput(u));
      set(await authApi.login(u));
    }
  });

  test("budget create / read / update / delete, server rules", async () => {
    as(tokenA);
    const food = await budgetsApi.create({ category: "Food", month: now.month, year: now.year, budget_amount: 5000 });
    foodId = food.id;
    expect(await budgetsApi.get(food.id)).toMatchObject({ category: "Food", budget_amount: 5000 });
    expect(await budgetsApi.update(food.id, { category: "Food", month: now.month, year: now.year, budget_amount: 4000 }))
      .toMatchObject({ budget_amount: 4000 });
    expect(await status(budgetsApi.create({ category: "Food", month: now.month, year: now.year, budget_amount: 1 }))).toBe(409);
    expect(await status(budgetsApi.create({ category: "Salary" as never, month: now.month, year: now.year, budget_amount: 1 }))).toBe(422);
    // DELETE: another user's id answers 404 like a missing one; the owner gets 204 and the budget is gone.
    const spare = await budgetsApi.create({ category: "Bills", month: now.month, year: now.year, budget_amount: 900 });
    as(tokenB);
    expect(await status(budgetsApi.remove(spare.id))).toBe(404);
    as(tokenA);
    await budgetsApi.remove(spare.id);
    expect(await status(budgetsApi.get(spare.id))).toBe(404);
    expect(await status(budgetsApi.remove(spare.id))).toBe(404);
  });

  test("budget status: the server's spent / remaining / utilization / status for the chosen month", async () => {
    as(tokenA);
    const d = `${now.year}-${String(now.month).padStart(2, "0")}-01`;
    await transactionsApi.create({ date: d, description: `Groceries ${run}`, amount: 4400, transaction_type: "expense", category: "Food", payment_method: null });
    const s = await budgetsApi.status(now);
    const food = s.categories.find((c) => c.category === "Food")!;
    expect(food).toMatchObject({ budget_id: foodId, budget: 4000, spent: 4400, remaining: -400, variance: 400, status: "exceeded" });
    expect(food.utilization_percentage).toBeCloseTo(110, 5);
    expect(s.totals).toMatchObject({ budget: 4000, spent: 4400 });
    const empty = await budgetsApi.status(next);
    expect([empty.month, empty.year, empty.totals]).toEqual([next.month, next.year, null]);
  });

  test("transaction CSV: preview -> confirm -> stored exactly; same file again is refused (409)", async () => {
    as(tokenA);
    const f = csv(`Transactions_${run}.csv`, [
      "date,description,amount,category,type,payment_method",
      `2026-08-01,Salary ${run},52000.00,Salary,income,bank_transfer`,
      `2026-08-03,Amazon ${run},1234567.89,Shopping,expense,upi`,
      `2026-08-05,Netflix ${run},649.00,Entertainment,expense,`,
    ].join("\n"));
    const p = await importApi.preview<TransactionInput>("transactions", f);
    expect(p).toMatchObject({ total_rows: 3, valid_rows: 3, invalid_rows: 0, can_import: true, already_imported: null });
    expect(p.sample[1]).toMatchObject({ description: `Amazon ${run}`, amount: 1234567.89, transaction_type: "expense", payment_method: "upi" });
    const done = await importApi.confirm("transactions", f, p.file_sha256);
    expect(done.imported).toBe(3);
    const rows = (await transactionsApi.list({ start_date: "2026-08-01", end_date: "2026-08-31", limit: 50 }))
      .filter((t) => t.description.endsWith(run));
    expect(rows.map((t) => [t.description, t.amount, t.transaction_type, t.payment_method]).sort()).toEqual([
      [`Amazon ${run}`, 1234567.89, "expense", "upi"], [`Netflix ${run}`, 649, "expense", null], [`Salary ${run}`, 52000, "income", "bank_transfer"],
    ].sort());
    const again = await importApi.preview("transactions", f);
    expect(again).toMatchObject({ can_import: false, already_imported: { row_count: 3 } });
    expect(await status(importApi.confirm("transactions", f, again.file_sha256))).toBe(409);
  });

  test("invalid transaction CSV: row errors; confirm is refused and nothing is imported (atomic)", async () => {
    as(tokenA);
    const before = (await transactionsApi.list({ limit: 500 })).length;
    const f = csv("bad.csv", [
      "date,description,amount,category,type,payment_method",
      "2026-08-10,Good row,10.00,Food,expense,cash",
      "2026-08-11,Bad amount,₹12,Food,expense,cash",
      "2026-13-40,Bad date,10.00,Food,expense,cash",
    ].join("\n"));
    const p = await importApi.preview("transactions", f);
    expect(p).toMatchObject({ total_rows: 3, valid_rows: 1, invalid_rows: 2, can_import: false });
    expect(p.errors.map((e) => [e.row, e.field])).toEqual([[3, "amount"], [4, "date"]]);
    expect(await status(importApi.confirm("transactions", f, p.file_sha256))).toBe(422);
    expect((await transactionsApi.list({ limit: 500 })).length).toBe(before);
  });

  test("file-level rules: wrong header 422, not .csv 415, changed after preview 409", async () => {
    as(tokenA);
    expect(await status(importApi.preview("transactions", csv("header.csv", "date,description,amount\n2026-01-01,x,1\n")))).toBe(422);
    expect(await status(importApi.preview("transactions", csv("notes.txt", "date,description\n")))).toBe(415);
    const f = csv(`changing_${run}.csv`, `date,description,amount,category,type,payment_method\n2026-07-01,One ${run},5.00,Food,expense,\n`);
    const p = await importApi.preview("transactions", f);
    fs.appendFileSync(fileURLToPath(f.uri), `2026-07-02,Two ${run},6.00,Food,expense,\n`);
    expect(await status(importApi.confirm("transactions", f, p.file_sha256))).toBe(409);
  });

  test("budget CSV: imports valid rows; Salary + existing budgets are row errors; all-or-nothing", async () => {
    as(tokenA);
    const ok = csv("budgets_ok.csv", `year,month,category,amount\n${next.year},${next.month},Food,5000.00\n${next.year},${next.month},Transportation,1234567.89\n`);
    const p = await importApi.preview("budgets", ok);
    expect(p).toMatchObject({ total_rows: 2, can_import: true });
    expect((await importApi.confirm("budgets", ok, p.file_sha256)).imported).toBe(2);
    const s = await budgetsApi.status(next);
    expect(s.categories.map((c) => [c.category, c.budget]).sort()).toEqual([["Food", 5000], ["Transportation", 1234567.89]]);

    const bad = csv("budgets_bad.csv", `year,month,category,amount\n${next.year},${next.month},Salary,100.00\n${next.year},${next.month},Food,300.00\n${next.year},${next.month},Bills,800.00\n`);
    const pb = await importApi.preview("budgets", bad);
    expect(pb).toMatchObject({ total_rows: 3, valid_rows: 1, invalid_rows: 2, can_import: false });
    expect(pb.errors.map((e) => e.row)).toEqual([2, 3]);
    expect(pb.errors[1].message).toMatch(/already exists/);
    expect(await status(importApi.confirm("budgets", bad, pb.file_sha256))).toBe(422);
    expect((await budgetsApi.status(next)).categories.some((c) => c.category === "Bills")).toBe(false); // the valid row wasn't saved either
  });

  test("user B: A's budget is 404 for read and update; B's months and lists show none of A's data", async () => {
    as(tokenB);
    expect(await status(budgetsApi.get(foodId))).toBe(404);
    expect(await status(budgetsApi.update(foodId, { category: "Food", month: now.month, year: now.year, budget_amount: 1 }))).toBe(404);
    expect((await budgetsApi.status(now)).totals).toBeNull();
    expect((await transactionsApi.list({ limit: 500 })).some((t) => t.description.endsWith(run))).toBe(false);
    as(tokenA);
    expect((await budgetsApi.get(foodId)).budget_amount).toBe(4000); // untouched
  });

  test("the real import screen: pick -> server preview -> confirm -> complete", async () => {
    const f = csv(`Budgets_UI_${run}.csv`, `year,month,category,amount\n${next.year},${next.month},Healthcare,2500.00\n`);
    mockPick.mockResolvedValue({ canceled: false, assets: [{ name: f.name, size: f.size, uri: f.uri, mimeType: "text/csv" }] });
    mockKeystore.set("finmonitor.access_token", tokenA);
    renderRouter("./app", { initialUrl: "/import/budgets" });
    jest.useRealTimers(); // renderRouter fakes timers; these waits are on real network I/O
    await waitFor(() => expect(screen.getByTestId("pick-file")).toBeEnabled(), { timeout: 20000 });
    await act(async () => { fireEvent.press(screen.getByTestId("pick-file")); });
    // The file is checked by the server as soon as it is picked (no sample table any more).
    expect(await screen.findByTestId("import-ready", {}, { timeout: 20000 })).toHaveTextContent(/\b1 rows?, all valid/);
    expect(within(screen.getByTestId(`import-file-${f.name}`)).getByTestId("import-filename")).toHaveTextContent(new RegExp(`^${f.name.replace(/\./g, "\\.")}`));
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-import")); });
    expect(await screen.findByTestId("import-done", {}, { timeout: 20000 })).toHaveTextContent(/1 budget imported/);
    as(tokenA);
    expect((await budgetsApi.status(next)).categories.find((c) => c.category === "Healthcare")?.budget).toBe(2500);
  });
});


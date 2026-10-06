/// <reference types="node" />
/**
 * Live transactions + classification against a REAL running FastAPI backend (skipped unless
 * LIVE_API_URL is set). Use a throwaway server/database: this creates users and transactions.
 *
 *   LIVE_API_URL=http://127.0.0.1:8765 npx jest live-transactions
 */
import { act, fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";

import { ApiError, configureApi, request } from "@/services/api";
import { authApi } from "@/services/auth";
import { feedbackApi, transactionsApi } from "@/services/finance";
import { assertIsolatedServer } from "@/test-utils/liveEnv";
import { installNodeFetch } from "@/test-utils/nodeFetch";
import { CATEGORIES, type Transaction } from "@/types/api";
import { todayISO } from "@/utils/format";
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

jest.setTimeout(90_000);
beforeAll(installNodeFetch);
beforeAll(assertIsolatedServer); // user models must go to the server's temp USER_MODELS_DIR

const run = Date.now().toString(36);
let tokenA = "";
let tokenB = "";
const as = (token: string) => configureApi({ getToken: () => token, onUnauthorized: () => {} });
const status = (p: Promise<unknown>) => p.then(() => 200, (e) => (e instanceof ApiError ? e.status : -1));

live("live backend: transactions + classification", () => {
  let mine: Transaction;

  beforeAll(async () => {
    for (const [who, set] of [["a", (t: string) => (tokenA = t)], ["b", (t: string) => (tokenB = t)]] as const) {
      const u = { name: `Txn ${who}`, email: `txn.${who}.${run}@example.com`, password: `password-${who}-123` };
      await authApi.register(registerInput(u));
      set(await authApi.login(u));
    }
  });

  test("create -> read -> update -> list -> delete through the mobile service layer", async () => {
    as(tokenA);
    const body = { date: todayISO(), description: `Bus pass ${run}`, amount: 1234567.89, transaction_type: "expense" as const,
                   category: "Transportation" as const, payment_method: "upi" as const };
    mine = await transactionsApi.create(body);
    expect(mine).toMatchObject(body);
    expect(await transactionsApi.get(mine.id)).toMatchObject(body);

    const updated = await transactionsApi.update(mine.id, { ...body, amount: 650.5, payment_method: null });
    expect(updated).toMatchObject({ amount: 650.5, payment_method: null });

    const temp = await transactionsApi.create({ ...body, description: `Temp ${run}` });
    expect((await transactionsApi.list({ limit: 50 })).map((t) => t.id)).toEqual(expect.arrayContaining([mine.id, temp.id]));
    await transactionsApi.remove(temp.id);
    expect(await status(transactionsApi.get(temp.id))).toBe(404);
  });

  test("server-side filters and bounded paging", async () => {
    as(tokenA);
    const base = { date: "2026-03-15", amount: 10, payment_method: "cash" as const };
    await transactionsApi.create({ ...base, description: `March food ${run}`, transaction_type: "expense", category: "Food" });
    await transactionsApi.create({ ...base, description: `March pay ${run}`, transaction_type: "income", category: "Salary" });
    const march = await transactionsApi.list({ start_date: "2026-03-01", end_date: "2026-03-31", limit: 50 });
    expect(march.map((t) => t.description).sort()).toEqual([`March food ${run}`, `March pay ${run}`]);
    expect((await transactionsApi.list({ transaction_type: "income", limit: 50 })).every((t) => t.transaction_type === "income")).toBe(true);
    expect((await transactionsApi.list({ category: "Food", limit: 50 })).every((t) => t.category === "Food")).toBe(true);
    const [p1, p2] = [await transactionsApi.list({ limit: 1, offset: 0 }), await transactionsApi.list({ limit: 1, offset: 1 })];
    expect(p1).toHaveLength(1);
    expect(p1[0].id).not.toBe(p2[0].id);
    expect(await status(transactionsApi.list({ limit: 501 }))).toBe(422); // the server's bound
  });

  test("classification comes from the server's model, with its own confidence rule", async () => {
    as(tokenA);
    for (const text of ["Uber ride to the airport", "Monthly electricity bill", "Pizza delivery dinner"]) {
      const s = await transactionsApi.classify(text);
      expect(CATEGORIES).toContain(s.category);
      expect(s.confidence).toBeGreaterThan(0);
      expect(s.confidence).toBeLessThanOrEqual(1);
      expect(s.requires_confirmation).toBe(s.confidence < s.confidence_threshold);
      expect(s.alternatives[0]).toEqual({ category: s.category, probability: s.confidence });
      const p = s.alternatives.map((a) => a.probability);
      expect(p).toEqual([...p].sort((a, b) => b - a));
      expect(s.model_name).toBeTruthy();
    }
    expect(await status(transactionsApi.classify("x"))).toBe(422); // too little text
  });

  test("feedback: accepted / overridden are verified by the server against its own prediction", async () => {
    as(tokenA);
    const desc = `Uber ride home ${run}`;
    const s = await transactionsApi.classify(desc);
    const base = { date: todayISO(), description: desc, amount: 300, transaction_type: "expense" as const, payment_method: null };
    const accepted = await transactionsApi.create({ ...base, category: s.category });
    await feedbackApi.record({ transaction_id: accepted.id, final_category: s.category, feedback_type: "accepted" });
    const other = CATEGORIES.find((c) => c !== s.category && c !== "Salary")!;
    const overridden = await transactionsApi.create({ ...base, category: other });
    await feedbackApi.record({ transaction_id: overridden.id, final_category: other, feedback_type: "overridden" });
    // Why the app derives the type exactly like the web: a contradiction is rejected.
    const lying = await transactionsApi.create({ ...base, category: other });
    expect(await status(feedbackApi.record({ transaction_id: lying.id, final_category: other, feedback_type: "accepted" }))).toBe(422);
    expect(await status(feedbackApi.record({ transaction_id: accepted.id, final_category: s.category, feedback_type: "accepted" }))).toBe(409);
  });

  test("user B can't read, change or delete A's transaction by id, and never sees it listed", async () => {
    as(tokenB);
    expect(await status(transactionsApi.get(mine.id))).toBe(404);
    expect(await status(transactionsApi.update(mine.id, { date: todayISO(), description: "hijacked", amount: 1,
      transaction_type: "income", category: "Other", payment_method: null }))).toBe(404);
    expect(await status(transactionsApi.remove(mine.id))).toBe(404);
    expect(await status(feedbackApi.record({ transaction_id: mine.id, final_category: "Transportation", feedback_type: "manual" }))).toBe(404);
    expect((await transactionsApi.list({ limit: 500 })).some((t) => t.id === mine.id)).toBe(false);
    // A smuggled user_id is ignored: the row belongs to B (the token), never to A.
    const smuggled = await request<Transaction>("POST", "/api/transactions", { body: { date: todayISO(), description: "smuggle",
      amount: 1, transaction_type: "expense", category: "Other", payment_method: null, user_id: mine.user_id } });
    expect(smuggled.user_id).not.toBe(mine.user_id);

    as(tokenA);
    expect(await transactionsApi.get(mine.id)).toMatchObject({ description: `Bus pass ${run}`, amount: 650.5 }); // untouched
  });

  test("the real form: suggest -> use suggestion -> save -> details, all against the server", async () => {
    mockKeystore.set("finmonitor.access_token", tokenA);
    const app = renderRouter("./app", { initialUrl: "/transaction/new" });
    jest.useRealTimers(); // renderRouter fakes timers; these waits are on real network I/O
    await screen.findByTestId("suggest", {}, { timeout: 20000 });
    const desc = `Netflix subscription ${run}`;
    fireEvent.changeText(screen.getByLabelText("Description"), desc);
    fireEvent.press(screen.getByTestId("suggest"));
    const card = await screen.findByTestId("suggestion", {}, { timeout: 20000 });
    const suggested = (await (async () => { as(tokenA); return transactionsApi.classify(desc); })()).category;
    expect(within(card).getByText(suggested, { exact: true })).toBeTruthy(); // same answer the server gives
    if (screen.queryByText(`Use ${suggested}`)) fireEvent.press(screen.getByText(`Use ${suggested}`));
    fireEvent.changeText(screen.getByLabelText("Amount"), "649");
    await act(async () => { fireEvent.press(screen.getByTestId("save")); });
    await waitFor(() => expect(app.getPathname()).toBe("/transactions"), { timeout: 20000 });
    as(tokenA);
    const saved = (await transactionsApi.list({ limit: 5 })).find((t) => t.description === desc)!;
    expect(saved).toMatchObject({ category: suggested, amount: 649, transaction_type: "expense", date: todayISO() });
    const fb = await request<{ transaction_id: number; feedback_type: string; status: string }[]>("GET", "/api/classification-feedback");
    expect(fb.find((f) => f.transaction_id === saved.id)).toMatchObject({ feedback_type: "accepted", status: "pending" });
  });
});

/// <reference types="node" />
/**
 * Live dashboard integration against a REAL running FastAPI backend (skipped unless LIVE_API_URL is set).
 * Seeds data through the real API, then checks the mobile data layer and the real Home screen.
 *
 *   LIVE_API_URL=http://127.0.0.1:8765 npx jest live-dashboard      (throwaway database only)
 *
 * The expected numbers are computed HERE, in the test, from the seeded rows, to verify the server's
 * figures reach the screen unchanged. The app itself never computes them.
 */
import { renderRouter, screen, waitFor, within } from "expo-router/testing-library";

import { configureApi, request } from "@/services/api";
import { authApi } from "@/services/auth";
import { analyticsApi, budgetsApi, transactionsApi } from "@/services/finance";
import { assertIsolatedServer } from "@/test-utils/liveEnv";
import { installNodeFetch } from "@/test-utils/nodeFetch";
import type { Transaction } from "@/types/api";
import { formatMoney } from "@/utils/format";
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
const now = new Date();
const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
const thisMonth = ym(now);
const lastMonth = ym(new Date(now.getFullYear(), now.getMonth() - 1, 1));

// Seed for user A: current month (day 01 so it's never future-dated) and last month.
const seed = [
  { date: `${thisMonth}-01`, description: `Salary ${run}`, amount: 40000, transaction_type: "income", category: "Salary" },
  { date: `${thisMonth}-01`, description: `Rent ${run}`, amount: 15000, transaction_type: "expense", category: "Rent" },
  { date: `${thisMonth}-01`, description: `Groceries ${run}`, amount: 4250.5, transaction_type: "expense", category: "Food" },
  { date: `${thisMonth}-01`, description: `Restaurant ${run}`, amount: 1200, transaction_type: "expense", category: "Food" },
  { date: `${thisMonth}-01`, description: `Shoes ${run}`, amount: 3100, transaction_type: "expense", category: "Shopping" },
  { date: `${thisMonth}-01`, description: `Electricity ${run}`, amount: 2600, transaction_type: "expense", category: "Bills" },
  { date: `${lastMonth}-01`, description: `Old groceries ${run}`, amount: 3000, transaction_type: "expense", category: "Food" },
] as const;
const income = 40000;
const expenses = 15000 + 4250.5 + 1200 + 3100 + 2600; // 26150.5
const budgetsSeed = [
  { category: "Food", budget_amount: 5000 }, { category: "Shopping", budget_amount: 3000 }, { category: "Bills", budget_amount: 4500 },
];

let tokenA = "";
let tokenB = "";
const as = (token: string) => configureApi({ getToken: () => token, onUnauthorized: () => {} });

live("live backend: dashboard", () => {
  beforeAll(async () => {
    for (const [who, set] of [["a", (t: string) => (tokenA = t)], ["b", (t: string) => (tokenB = t)]] as const) {
      const u = { name: `Dash ${who.toUpperCase()}`, email: `dash.${who}.${run}@example.com`, password: `password-${who}-123` };
      await authApi.register(registerInput(u));
      set(await authApi.login(u));
    }
    as(tokenA);
    for (const t of seed) await request("POST", "/api/transactions", { body: { ...t, payment_method: "upi" } });
    for (const b of budgetsSeed) {
      await request("POST", "/api/budgets", { body: { ...b, month: now.getMonth() + 1, year: now.getFullYear() } });
    }
  });

  test("overview: the server's income / expenses / savings / rate for the current month", async () => {
    as(tokenA);
    const o = await analyticsApi.overview();
    expect([o.year, o.month]).toEqual([now.getFullYear(), now.getMonth() + 1]);
    expect(o.period_status).toBe("in_progress");
    expect(o.income).toBe(income);
    expect(o.expenses).toBe(expenses);
    expect(o.savings).toBe(income - expenses);
    expect(o.savings_rate_pct).toBeCloseTo(((income - expenses) / income) * 100, 2);
    const cur = Object.fromEntries(o.category_changes.map((c) => [c.category, c.current]));
    expect(cur).toMatchObject({ Rent: 15000, Food: 5450.5, Shopping: 3100, Bills: 2600 });
    expect(o.category_changes.find((c) => c.category === "Food")?.previous).toBe(3000);
    expect(cur.Salary).toBeUndefined(); // income is never "spending"
  });

  test("budget status: server totals and statuses, no Salary budget", async () => {
    as(tokenA);
    const b = await budgetsApi.status();
    expect(b.totals).toMatchObject({ budget: 12500, spent: 5450.5 + 3100 + 2600 });
    const byCat = Object.fromEntries(b.categories.map((c) => [c.category, c]));
    expect(byCat.Food).toMatchObject({ spent: 5450.5, budget: 5000, status: "exceeded" });
    expect(byCat.Shopping.spent).toBe(3100);
    expect(byCat.Salary).toBeUndefined();
    const salary = await request("POST", "/api/budgets", { body: { category: "Salary", budget_amount: 1, month: 1, year: 2030 } }).catch((e) => e);
    expect(salary).toMatchObject({ status: 422 }); // the server, not the app, enforces it
  });

  test("recent: bounded to 5, newest first", async () => {
    as(tokenA);
    const r = await transactionsApi.recent(5);
    expect(r).toHaveLength(5);
    expect(r.every((t: Transaction) => t.date === `${thisMonth}-01`)).toBe(true); // last month's row is older
  });

  test("user B sees none of A's data", async () => {
    as(tokenB);
    const [o, b, r] = await Promise.all([analyticsApi.overview(), budgetsApi.status(), transactionsApi.recent(5)]);
    expect([o.income, o.expenses, o.savings]).toEqual([0, 0, 0]);
    expect(o.category_changes).toEqual([]);
    expect(b.totals).toBeNull();
    expect(r).toEqual([]);
  });

  test("the real Home screen renders A's server values", async () => {
    mockKeystore.set("finmonitor.access_token", tokenA);
    renderRouter("./app", { initialUrl: "/home" });
    jest.useRealTimers(); // renderRouter fakes timers; these waits are on real network I/O
    await waitFor(() => expect(screen.getByTestId("stat-income")).toBeTruthy(), { timeout: 20000 });
    expect(within(screen.getByTestId("stat-income")).getByText(formatMoney(income))).toBeTruthy();
    expect(within(screen.getByTestId("stat-expenses")).getByText(formatMoney(expenses))).toBeTruthy();
    expect(within(screen.getByTestId("stat-savings")).getByText(formatMoney(income - expenses))).toBeTruthy();
    expect(within(screen.getByTestId("stat-rate")).getByText(`${(((income - expenses) / income) * 100).toFixed(1)}%`)).toBeTruthy();
    expect(within(screen.getByTestId("budget-Food")).getByText(`${formatMoney(5450.5)} of ${formatMoney(5000)} · Exceeded`)).toBeTruthy();
    expect(within(screen.getByTestId("category-Rent")).getByText(formatMoney(15000))).toBeTruthy();
    expect(screen.getByText(`Groceries ${run}`)).toBeTruthy();
    expect(screen.queryByText(`Old groceries ${run}`)).toBeNull(); // outside the 5 most recent
  });
});

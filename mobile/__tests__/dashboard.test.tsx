import { act, fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";

import type { BudgetStatus, Overview, Transaction } from "@/types/api";

// Real Home -> useDashboard -> services/finance -> services/api; only fetch and the auth service are mocked.
const API = "https://api.example.test";
jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));
const store = { token: "jwt-alice" as string | null };
const alice = { id: 1, name: "Asha Rao", email: "asha@example.com", role: "user", created_at: "2026-01-01T00:00:00" };
jest.mock("@/services/auth", () => ({
  tokenStore: {
    get: async () => store.token,
    set: async (t: string) => { store.token = t; },
    clear: async () => { store.token = null; },
  },
  authApi: { login: jest.fn(), register: jest.fn(), me: async () => alice },
}));

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return iso(d); };
const change = (previous: number, current: number) => ({ previous, current, change: current - previous, change_pct: previous ? ((current - previous) / previous) * 100 : null });

const overview = (over: Partial<Overview> = {}): Overview => ({
  year: 2026, month: 10, period_status: "in_progress",
  income: 40000, expenses: 30000, savings: 10000, savings_rate_pct: 25,
  expense_transactions: 12, average_transaction_amount: 2500, days_counted: 2, average_daily_spending: 15000,
  top_categories: [{ category: "Rent", amount: 18000, share_pct: 60 }],
  expenses_vs_previous_month: change(25000, 30000), monthly_average_expenses: 27500,
  category_changes: [
    { category: "Food", ...change(3000, 4250) }, { category: "Rent", ...change(18000, 18000) },
    { category: "Travel-zero", ...change(900, 0) }, { category: "Bills", ...change(3500, 3800) },
  ],
  savings_summary: { current: 10000, previous: 5000, average: 7500, total: 15000, trend_vs_average: 2500 },
  ...over,
});
const cat = (category: string, budget: number, spent: number, util: number, status: string, id: number) => ({
  budget_id: id, category, budget, spent, remaining: budget - spent, variance: spent - budget, utilization_percentage: util,
  status, predicted: null, forecast_variance: null, forecast_status: "no_forecast", forecast_model_version: null,
});
const budgets = (over: Partial<BudgetStatus> = {}): BudgetStatus => ({
  month: 10, year: 2026, period_status: "in_progress", as_of: "2026-10-02",
  thresholds: { warning: 75, near_limit: 90, exceeded: 100 },
  categories: [
    cat("Food", 5000, 4250, 85, "warning", 1), cat("Shopping", 1000, 1200, 120, "exceeded", 2),
    cat("Bills", 4500, 3800, 84.44, "warning", 3), cat("Rent", 20000, 18000, 90, "near_limit", 4),
    cat("Healthcare", 2000, 0, 0, "normal", 5),
  ],
  totals: { budget: 32500, spent: 27250, remaining: 5250, variance: -5250, utilization_percentage: 83.85,
            status: "warning", predicted: null, forecast_variance: null, forecast_status: "no_forecast" },
  ...over,
} as BudgetStatus);
const txn = (id: number, date: string, description: string, amount: number, type: "income" | "expense", category: string): Transaction => ({
  id, user_id: 1, date, description, amount, transaction_type: type, category: category as Transaction["category"],
  payment_method: "upi", created_at: "", updated_at: "",
});
const recent = () => [
  txn(9, daysAgo(0), "Grocery Shopping", 1250, "expense", "Food"),
  txn(8, daysAgo(1), "Bus Pass", 500, "expense", "Transportation"),
  txn(7, "2025-09-30", "Salary", 35000, "income", "Salary"),
];

type Reply = { status: number; body?: unknown } | Promise<{ status: number; body?: unknown }>;
let routes: Record<string, () => Reply>;
const fetchMock = jest.fn();
const calls = (path: string) => fetchMock.mock.calls.filter(([u]) => String(u).replace(API, "").split("?")[0] === path);
const dataCalls = () => fetchMock.mock.calls.filter(([u]) => !String(u).includes("/api/auth/"));
/** Only Home's three requests (the Transactions and Budgets tabs load their own data when visited). */
const homeCalls = () => dataCalls().filter(([u]) => /overview$|budgets\/status$|transactions\?limit=5$/.test(String(u)));

beforeEach(() => {
  store.token = "jwt-alice";
  routes = {
    "/api/analytics/overview": () => ({ status: 200, body: overview() }),
    "/api/budgets/status": () => ({ status: 200, body: budgets() }),
    "/api/transactions": () => ({ status: 200, body: recent() }),
  };
  fetchMock.mockReset().mockImplementation(async (url: string) => {
    const path = url.replace(API, "").split("?")[0];
    const r = await (routes[path]?.() ?? { status: 404, body: { error: { code: "not_found", message: "Not found" } } });
    return { ok: r.status < 400, status: r.status, json: async () => (r.body === undefined ? Promise.reject(new SyntaxError()) : r.body) };
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const open = (url = "/home") => renderRouter("./app", { initialUrl: url });
const loaded = () => screen.findByTestId("stat-income");

test("shows the loading state, then the dashboard (3 concurrent requests)", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  routes["/api/analytics/overview"] = async () => { await gate; return { status: 200, body: overview() }; };
  open();
  expect(await screen.findByText("Loading financial summary...")).toBeTruthy();
  expect(dataCalls()).toHaveLength(3); // all three sent before any answered
  await act(async () => release());
  await loaded();
  expect(screen.queryByText("Loading financial summary...")).toBeNull();
});

test("header: server period and the authenticated user's first name", async () => {
  open();
  await loaded();
  expect(screen.getByTestId("period")).toHaveTextContent("October 2026 · so far");
  expect(screen.getByText(/, Asha$/)).toBeTruthy();
});

test("summary shows the server's values verbatim (no client-side math)", async () => {
  // Deliberately inconsistent numbers: the app must display, not recompute.
  routes["/api/analytics/overview"] = () => ({ status: 200, body: overview({ income: 1000, expenses: 1, savings: 7, savings_rate_pct: 12.34 }) });
  open();
  await loaded();
  expect(within(screen.getByTestId("stat-income")).getByText("₹1,000.00")).toBeTruthy();
  expect(within(screen.getByTestId("stat-expenses")).getByText("₹1.00")).toBeTruthy();
  expect(within(screen.getByTestId("stat-savings")).getByText("₹7.00")).toBeTruthy();
  expect(within(screen.getByTestId("stat-rate")).getByText("12.3%")).toBeTruthy();
});

test("expenses change vs last month and a null savings rate follow the web's wording", async () => {
  routes["/api/analytics/overview"] = () => ({ status: 200, body: overview({ savings_rate_pct: null }) });
  open();
  await loaded();
  expect(screen.getByText("+₹5,000.00 (+20.0%) vs last month")).toBeTruthy();
  expect(within(screen.getByTestId("stat-rate")).getByText("—")).toBeTruthy();
  expect(screen.getByText("No income recorded this month")).toBeTruthy();
});

test("budget overview: totals, most-used first, server status labels, preview limit", async () => {
  open();
  await loaded();
  expect(within(screen.getByTestId("budget-totals")).getByText("₹27,250.00 spent")).toBeTruthy();
  expect(screen.getByText(/84% used · Within budget · ₹5,250.00 remaining/)).toBeTruthy();
  const order = screen.getAllByTestId(/^budget-(?!totals)/).map((n) => n.props.testID);
  expect(order).toEqual(["budget-Shopping", "budget-Rent", "budget-Food", "budget-Bills"]);
  expect(within(screen.getByTestId("budget-Shopping")).getByText("₹1,200.00 of ₹1,000.00 · Exceeded")).toBeTruthy();
  // near_limit is still "within budget", exactly like the web.
  expect(within(screen.getByTestId("budget-Rent")).queryByText(/Exceeded/)).toBeNull();
  expect(screen.getByText("+1 more budgeted categories")).toBeTruthy();
});

test("spending by category: server amounts, largest first, zero categories hidden", async () => {
  open();
  await loaded();
  const ids = screen.getAllByTestId(/^category-/).map((n) => n.props.testID);
  expect(ids).toEqual(["category-Rent", "category-Food", "category-Bills"]);
  expect(within(screen.getByTestId("category-Food")).getByText("₹4,250.00")).toBeTruthy();
});

test("recent transactions: bounded request, day groups, direction signs", async () => {
  open();
  await loaded();
  expect(calls("/api/transactions")[0][0]).toBe(`${API}/api/transactions?limit=5`);
  expect(screen.getByText("Today")).toBeTruthy();
  expect(screen.getByText("Yesterday")).toBeTruthy();
  expect(screen.getByText(/30 Sept? 2025/)).toBeTruthy();
  expect(within(screen.getByTestId("txn-9")).getByText("− ₹1,250.00")).toBeTruthy();
  expect(within(screen.getByTestId("txn-7")).getByText("+ ₹35,000.00")).toBeTruthy();
});

test("every request carries the JWT and no user id", async () => {
  open();
  await loaded();
  for (const [url, init] of dataCalls()) {
    expect(init.headers.Authorization).toBe("Bearer jwt-alice");
    expect(String(url)).not.toMatch(/user/);
  }
});

test("empty states: no budgets, no spending, no transactions (not errors)", async () => {
  routes["/api/budgets/status"] = () => ({ status: 200, body: budgets({ categories: [], totals: null }) });
  routes["/api/analytics/overview"] = () => ({ status: 200, body: overview({ income: 0, expenses: 0, savings: 0, savings_rate_pct: null, category_changes: [] }) });
  routes["/api/transactions"] = () => ({ status: 200, body: [] });
  open();
  await loaded();
  expect(screen.getByText("No budgets for this period.")).toBeTruthy();
  expect(screen.getByText("Create a budget to start monitoring spending.")).toBeTruthy();
  expect(screen.getByText("No spending recorded for this period.")).toBeTruthy();
  expect(screen.getByText("No transactions yet.")).toBeTruthy();
  expect(screen.queryByText("Something went wrong")).toBeNull();
});

test("everything fails (5xx): one generic error, no server detail, Try Again recovers", async () => {
  const fail = () => ({ status: 500, body: { error: { code: "internal_error", message: "sqlite3.OperationalError at /srv/app.py" } } });
  routes["/api/analytics/overview"] = fail; routes["/api/budgets/status"] = fail; routes["/api/transactions"] = fail;
  open();
  expect(await screen.findByText("Something went wrong")).toBeTruthy();
  expect(screen.getAllByText("Something went wrong")).toHaveLength(1);
  expect(screen.getByText("The server is unavailable right now. Please try again shortly.")).toBeTruthy();
  expect(screen.queryByText(/sqlite|srv/)).toBeNull();

  routes["/api/analytics/overview"] = () => ({ status: 200, body: overview() });
  routes["/api/budgets/status"] = () => ({ status: 200, body: budgets() });
  routes["/api/transactions"] = () => ({ status: 200, body: recent() });
  fireEvent.press(screen.getByText("Try Again"));
  await loaded();
});

test("one section failing doesn't blank the others", async () => {
  routes["/api/budgets/status"] = () => ({ status: 503, body: { error: { code: "service_unavailable", message: "x" } } });
  open();
  await loaded();
  expect(screen.getByText("Something went wrong")).toBeTruthy(); // budget card only
  expect(screen.getByTestId("txn-9")).toBeTruthy();
  expect(screen.getByTestId("category-Rent")).toBeTruthy();
});

test("malformed responses are reported, not rendered", async () => {
  routes["/api/analytics/overview"] = () => ({ status: 200, body: { unexpected: true } });
  routes["/api/transactions"] = () => ({ status: 200 }); // 200 with a non-JSON body
  open();
  await screen.findByTestId("budget-totals");
  // overview feeds two sections (summary + categories), plus recent transactions
  expect(screen.getAllByText("The server sent an unexpected response. Please try again.")).toHaveLength(3);
});

test("refresh (button and pull) refetches the 3 resources and updates the values", async () => {
  open();
  await loaded();
  expect(dataCalls()).toHaveLength(3);
  routes["/api/analytics/overview"] = () => ({ status: 200, body: overview({ income: 50000 }) });
  fireEvent.press(screen.getByLabelText("Refresh dashboard"));
  expect(await screen.findByText("₹50,000.00")).toBeTruthy();
  expect(dataCalls()).toHaveLength(6);

  routes["/api/analytics/overview"] = () => ({ status: 200, body: overview({ income: 60000 }) });
  await act(async () => { screen.getByTestId("screen-scroll").props.refreshControl.props.onRefresh(); });
  expect(await screen.findByText("₹60,000.00")).toBeTruthy();
  expect(dataCalls()).toHaveLength(9);
});

test("a slow older response never overwrites a newer refresh", async () => {
  open();
  await loaded();
  let releaseOld!: () => void;
  const old = new Promise<void>((r) => { releaseOld = r; });
  routes["/api/analytics/overview"] = async () => { await old; return { status: 200, body: overview({ income: 111 }) }; };
  fireEvent.press(screen.getByLabelText("Refresh dashboard")); // slow
  routes["/api/analytics/overview"] = () => ({ status: 200, body: overview({ income: 222 }) });
  await act(async () => { screen.getByTestId("screen-scroll").props.refreshControl.props.onRefresh(); }); // fast
  expect(await screen.findByText("₹222.00")).toBeTruthy();
  await act(async () => releaseOld());
  expect(screen.queryByText("₹111.00")).toBeNull();
  expect(screen.getByText("₹222.00")).toBeTruthy();
});

test("a failed refresh keeps the earlier data and says so", async () => {
  open();
  await loaded();
  routes["/api/transactions"] = () => ({ status: 500, body: {} });
  fireEvent.press(screen.getByLabelText("Refresh dashboard"));
  expect(await screen.findByText(/Couldn't refresh everything/)).toBeTruthy();
  expect(screen.getByTestId("txn-9")).toBeTruthy();
});

test("tab switches within 60s cost 0 requests; returning after that refetches once", async () => {
  open();
  await loaded();
  expect(homeCalls()).toHaveLength(3);
  for (const tab of ["Transactions", "Budgets", "More", "Home"]) {
    fireEvent.press(screen.getByRole("button", { name: new RegExp(tab) }));
  }
  await screen.findByTestId("stat-income");
  expect(homeCalls()).toHaveLength(3);

  jest.setSystemTime(Date.now() + 61_000);
  fireEvent.press(screen.getByRole("button", { name: /More/ }));
  fireEvent.press(screen.getByRole("button", { name: /Home/ }));
  await waitFor(() => expect(homeCalls()).toHaveLength(6));
});

test("a 401 from a dashboard request ends the session (Phase 2 handling, nothing duplicated)", async () => {
  const unauthorized = () => ({ status: 401, body: { error: { code: "unauthorized", message: "Invalid or expired token" } } });
  routes["/api/analytics/overview"] = unauthorized;
  const app = open();
  await waitFor(() => expect(app.getPathname()).toBe("/login"));
  expect(screen.getByText("Your session has expired. Please sign in again.")).toBeTruthy();
  expect(store.token).toBeNull();
});

test("signed out: /home is unreachable and no dashboard request is made", async () => {
  store.token = null;
  const app = open("/home");
  await waitFor(() => expect(app.getPathname()).toBe("/login"));
  expect(dataCalls()).toHaveLength(0);
});

import { router } from "expo-router";
import { act, fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";

import { markFinanceChanged } from "@/hooks/financeVersion";
import { clearResourceCache } from "@/hooks/useResource";
import type { Prediction, PredictionGenerateResponse } from "@/types/api";
import { monthLabel, shiftMonth, thisMonth } from "@/utils/format";

// Real Predictions / Analytics screens -> useResource -> services/finance -> services/api.
// Only fetch (routed per method + path) and the auth service are mocked.
const API = "https://api.example.test";
jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));
const store = { token: "jwt-alice" as string | null };
jest.mock("@/services/auth", () => ({
  tokenStore: { get: async () => store.token, set: async (t: string) => { store.token = t; }, clear: async () => { store.token = null; } },
  authApi: { login: jest.fn(), register: jest.fn(), me: async () => ({ id: 1, name: "Asha", email: "a@x.co", role: "user", created_at: "" }) },
}));

const now = thisMonth();
const pred = (id: number, category: string, amount: number, created = "2026-10-02T09:00:00"): Prediction => ({
  id, category, prediction_month: now.month, prediction_year: now.year, predicted_amount: amount,
  model_name: "budget_predictor", model_version: "1.0.0", created_at: created,
});
// Deliberately: Total (99,999.99) != sum of categories. The app must show the server's total.
const latestRows = [pred(1, "Food", 5120), pred(2, "Bills", 4180.5), pred(3, "Transportation", 2650), pred(4, "Total", 99999.99),
  pred(5, "Food", 4000, "2026-09-01T09:00:00"), pred(6, "Total", 8000, "2026-09-01T09:00:00")];
const historyRows = [pred(4, "Total", 99999.99), pred(6, "Total", 8000, "2026-09-01T09:00:00")];
const modelInfo = {
  model_name: "budget_predictor", model_version: "1.0.0", display_name: "Budget Predictor 1.0.0", model_type: "random_forest",
  total_method: "sum_of_categories", trained_at: "2026-06-01T10:00:00", min_history_months: 1,
  inputs: "Your own complete past months only (no other users' data).",
  offline_evaluation: { data: "synthetic", method: "rolling-origin backtest", category_mae: 210.5, total_mae: 812.25,
    note: "Measured on generated data during training. It is NOT your real forecast accuracy." },
};
const completed = (): PredictionGenerateResponse => ({
  status: "completed", message: "Prediction for October 2026 from 4 months of history.", prediction_month: now.month, prediction_year: now.year,
  predictions: [pred(11, "Rent", 18000, "2026-10-02T12:00:00"), pred(12, "Food", 6100.75, "2026-10-02T12:00:00")],
  total_predicted_amount: 1234567.89, model_name: "budget_predictor", model_version: "1.0.0", model_type: "random_forest",
  total_method: "sum_of_categories", history_months: 4, min_history_months: 1,
});

const overview = (o: Record<string, unknown> = {}) => ({
  year: now.year, month: now.month, period_status: "in_progress", income: 52000, expenses: 32413.25, savings: 19586.75, savings_rate_pct: 37.7,
  expense_transactions: 7, average_transaction_amount: 4630.46, days_counted: 2, average_daily_spending: 16206.63,
  top_categories: [], expenses_vs_previous_month: { previous: 4100, current: 32413.25, change: 28313.25, change_pct: 690.6 },
  monthly_average_expenses: 18256.62,
  category_changes: [
    { category: "Food", previous: 4100, current: 5515.25, change: 1415.25, change_pct: 34.5 },
    { category: "Rent", previous: 0, current: 18000, change: 18000, change_pct: null },
    { category: "Travel", previous: 900, current: 0, change: -900, change_pct: -100 },
  ],
  savings_summary: { current: 0, previous: 0, average: null, total: 0, trend_vs_average: null }, ...o,
});
const trends = (months: number) => Array.from({ length: months }, (_, i) => {
  const p = shiftMonth(now, i - months + 1);
  return { year: p.year, month: p.month, logged: i !== 0, complete: i !== months - 1, income: 1000 * (i + 1), expenses: 500 * (i + 1),
    savings: i === 1 ? -250 : 500 * (i + 1), savings_rate_pct: null, expenses_change: null, expenses_change_pct: i ? 12.5 : null, monthly_average_expenses: 1750 };
});
const anomalies = (p = now) => ({
  year: p.year, month: p.month, period_status: "in_progress", flagged_count: 1, summary: "1 category shows unusually high spending this month.",
  method: "Flagged when the month's spending exceeds both mean + 2×std and the usual maximum.",
  categories: [
    { category: "Food", current: 5515.25, history_months: 3, typical_mean: 4000, typical_std: 300, threshold: 4600, z_score: 5, status: "within_usual_range" },
    { category: "Shopping", current: 6200, history_months: 3, typical_mean: 3100, typical_std: 400, threshold: 3900, z_score: 7.8, status: "unusually_high" },
    { category: "Rent", current: 18000, history_months: 0, typical_mean: null, typical_std: null, threshold: null, z_score: null, status: "insufficient_history" },
  ],
});
const recurring = [{ description: "Netflix subscription", category: "Entertainment", typical_amount: 649, occurrences: 4, first_date: "2026-06-05",
  last_date: "2026-09-05", typical_interval_days: 30, skipped_months: 0, next_expected: "2026-10-05", label: "Potential recurring expense" }];
const budgetHistory = [
  { year: 2026, month: 8, period_status: "complete", budget: 31000, actual: 29100, variance: -1900, utilization_percentage: 93.87, categories_budgeted: 5, categories_exceeded: 0 },
  { year: 2026, month: 9, period_status: "complete", budget: 30500, actual: 32413, variance: 1913, utilization_percentage: 106.27, categories_budgeted: 5, categories_exceeded: 2 },
];

type R = { status: number; body?: unknown };
let routes: Record<string, (url: string) => R | Promise<R>>;
const fetchMock = jest.fn();
const sent = (method: string, path: string) => fetchMock.mock.calls.filter(([u, i]) => i.method === method && String(u).replace(API, "").split("?")[0] === path);
const urls = (path: string) => sent("GET", path).map(([u]) => String(u).replace(API, ""));
const fail = (status = 500): R => ({ status, body: { error: { code: "x", message: "Traceback at /srv/app/x.py" } } });

beforeEach(() => {
  store.token = "jwt-alice";
  clearResourceCache(); // module-level cache: never let one test see another's data
  routes = {
    "GET /api/predictions": (u) => ({ status: 200, body: u.includes("category=Total") ? historyRows : latestRows }),
    "GET /api/predictions/model": () => ({ status: 200, body: modelInfo }),
    "POST /api/predictions/generate": () => ({ status: 200, body: completed() }),
    "GET /api/analytics/overview": (u) => ({ status: 200, body: overview(u.includes(`month=${now.month}&`) || u.endsWith(`month=${now.month}`) ? {} : { income: 1, month: Number(u.match(/month=(\d+)/)![1]) }) }),
    "GET /api/analytics/trends": (u) => ({ status: 200, body: trends(Number(u.match(/months=(\d+)/)![1])) }),
    "GET /api/analytics/recurring": () => ({ status: 200, body: recurring }),
    "GET /api/analytics/anomalies": () => ({ status: 200, body: anomalies() }),
    "GET /api/analytics/budget-history": () => ({ status: 200, body: budgetHistory }),
  };
  fetchMock.mockReset().mockImplementation(async (url: string, init: { method: string }) => {
    const path = url.replace(API, "").split("?")[0];
    const r = await (routes[`${init.method} ${path}`]?.(url) ?? { status: 500, body: {} });
    return { ok: r.status < 400, status: r.status, json: async () => (r.body === undefined ? Promise.reject(new SyntaxError()) : structuredClone(r.body)) };
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const open = (url: string) => renderRouter("./app", { initialUrl: url });

// =================================================================== predictions

describe("predictions", () => {
  test("opening the screen: 2 bounded requests, no model info request, never a generate", async () => {
    open("/predictions");
    await screen.findByTestId("pred-total");
    expect(urls("/api/predictions").sort()).toEqual(["/api/predictions?category=Total&limit=12", "/api/predictions?limit=22"]);
    expect(sent("GET", "/api/predictions/model")).toHaveLength(0);   // the screen shows no model information
    expect(sent("POST", "/api/predictions/generate")).toHaveLength(0);
  });

  test("latest run: server amounts, largest first, the server's total (not a client sum), period and model", async () => {
    open("/predictions");
    await screen.findByTestId("pred-total");
    expect(screen.getByTestId("prediction-period")).toHaveTextContent(`Predicted spending · ${monthLabel(now.year, now.month)}`);
    const ids = screen.getAllByTestId(/^pred-(?!total|iction)/).map((n) => n.props.testID);
    expect(ids).toEqual(["pred-Food", "pred-Bills", "pred-Transportation"]); // the older run's Food isn't mixed in
    expect(within(screen.getByTestId("pred-Bills")).getByText("₹4,180.50")).toBeTruthy();
    expect(within(screen.getByTestId("pred-total")).getByText("₹99,999.99")).toBeTruthy();
    expect(screen.queryByTestId("model")).toBeNull();                 // no model card, name, version or accuracy note
    expect(screen.queryByText(/Random Forest|Budget Predictor|budget_predictor|forecast accuracy/)).toBeNull();
  });

  test("history: one row per run (Total), server values", async () => {
    open("/predictions");
    const h = within(await screen.findByTestId("history-6"));
    expect(h.getByText("₹8,000.00")).toBeTruthy();
    expect(h.queryByText(/budget_predictor|1\.0\.0/)).toBeNull();     // no model name / version in the history
    expect(screen.getByText("Latest 2 runs (predicted totals).")).toBeTruthy();
  });

  test("no prediction yet: empty state with the Generate action", async () => {
    routes["GET /api/predictions"] = () => ({ status: 200, body: [] });
    open("/predictions");
    expect(await screen.findByText("No prediction available yet.")).toBeTruthy();
    expect(screen.getByText("No predictions yet.")).toBeTruthy();
  });

  test("generate (completed): one POST despite repeated taps, values straight from the response, history refetched", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    routes["POST /api/predictions/generate"] = async () => { await gate; return { status: 200, body: completed() }; };
    open("/predictions");
    await screen.findByTestId("pred-total");
    const historyBefore = urls("/api/predictions").filter((u) => u.includes("Total")).length;
    fireEvent.press(screen.getByTestId("generate"));
    fireEvent.press(screen.getByTestId("generate"));
    fireEvent.press(screen.getByTestId("generate"));
    await act(async () => release());
    await waitFor(() => expect(within(screen.getByTestId("pred-total")).getByText("₹1,234,567.89")).toBeTruthy());
    expect(sent("POST", "/api/predictions/generate")).toHaveLength(1);
    expect(within(screen.getByTestId("pred-Rent")).getByText("₹18,000.00")).toBeTruthy();
    expect(screen.getByText("Prediction for October 2026 from 4 months of history.")).toBeTruthy();
    await waitFor(() => expect(urls("/api/predictions").filter((u) => u.includes("Total")).length).toBe(historyBefore + 1));
  });

  test("insufficient history: the server's message, no prediction invented, Try Again", async () => {
    routes["GET /api/predictions"] = () => ({ status: 200, body: [] });
    routes["POST /api/predictions/generate"] = () => ({ status: 200, body: { ...completed(), status: "insufficient_history", predictions: [],
      total_predicted_amount: null, history_months: 0, min_history_months: 1,
      message: "Not enough historical data to generate a reliable prediction. Add transactions for the complete month right before October 2026." } });
    open("/predictions");
    await screen.findByText("No prediction available yet.");
    await act(async () => { fireEvent.press(screen.getByTestId("generate")); });
    const card = within(await screen.findByTestId("insufficient"));
    expect(card.getByText("Prediction unavailable")).toBeTruthy();
    expect(card.getByText(/Not enough historical data/)).toBeTruthy();
    expect(screen.queryByTestId("pred-total")).toBeNull();
    await act(async () => { fireEvent.press(card.getByText("Try Again")); });
    await waitFor(() => expect(sent("POST", "/api/predictions/generate")).toHaveLength(2));
  });

  test("training: the server's 'try again' message", async () => {
    routes["POST /api/predictions/generate"] = () => ({ status: 200, body: { ...completed(), status: "training", predictions: [], total_predicted_amount: null,
      message: "Your prediction is being prepared from your data. Try again in a few seconds." } });
    open("/predictions");
    await screen.findByTestId("pred-total");
    await act(async () => { fireEvent.press(screen.getByTestId("generate")); });
    expect(within(await screen.findByTestId("training")).getByText(/being prepared/)).toBeTruthy();
  });

  test("generation errors (503 / 429) are readable, never internal", async () => {
    routes["POST /api/predictions/generate"] = () => fail(503);
    open("/predictions");
    await screen.findByTestId("pred-total");
    await act(async () => { fireEvent.press(screen.getByTestId("generate")); });
    expect(await screen.findByText(/Unable to generate the prediction\. The server is unavailable right now/)).toBeTruthy();
    expect(screen.queryByText(/srv/)).toBeNull();
    routes["POST /api/predictions/generate"] = () => ({ status: 429, body: { error: { code: "rate_limited", message: "Too many requests. Please wait and try again." } } });
    await act(async () => { fireEvent.press(screen.getByTestId("generate")); });
    expect(await screen.findByText(/Too many requests/)).toBeTruthy();
  });

  test("malformed list is reported, not rendered", async () => {
    routes["GET /api/predictions"] = () => ({ status: 200, body: [{ id: 1, predicted_amount: "lots" }] });
    open("/predictions");
    expect((await screen.findAllByText("The server sent an unexpected response. Please try again.")).length).toBeGreaterThan(0);
    expect(screen.queryByText("lots")).toBeNull();
  });

  test("401 signs out", async () => {
    routes["GET /api/predictions"] = () => ({ status: 401, body: { error: { code: "unauthorized", message: "x" } } });
    const app = open("/predictions");
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
  });

  test("reached from More", async () => {
    const app = open("/more");
    fireEvent.press(await screen.findByTestId("open-predictions"));
    await waitFor(() => expect(app.getPathname()).toBe("/predictions"));
  });
});

// =================================================================== analytics

describe("analytics", () => {
  const dataGets = () => fetchMock.mock.calls.filter(([u]) => String(u).includes("/api/analytics/"));
  const loaded = async () => {
    await screen.findByTestId(`cat-Food`);
    await screen.findByTestId("recurring-item");
    await screen.findByTestId(`bh-2026-9`);
    await screen.findByTestId("anomaly-Shopping");
  };

  test("first open: 5 concurrent requests with the server-supported parameters", async () => {
    open("/analytics");
    await loaded();
    expect(dataGets().map(([u]) => String(u).replace(API, "")).sort()).toEqual([
      `/api/analytics/anomalies?year=${now.year}&month=${now.month}`,
      "/api/analytics/budget-history?months=6",
      `/api/analytics/overview?year=${now.year}&month=${now.month}`,
      "/api/analytics/recurring",
      "/api/analytics/trends?months=6",
    ]);
  });

  test("overview + category spending: server values verbatim, previous-month change", async () => {
    open("/analytics");
    await loaded();
    const ov = within(screen.getByTestId("overview"));
    for (const t of ["₹52,000.00", "₹32,413.25", "₹19,586.75", "37.7%", "₹16,206.63", "₹18,256.62"]) expect(ov.getByText(t)).toBeTruthy();
    expect(ov.getByText("+₹28,313.25 (+690.6%) vs last month")).toBeTruthy();
    const order = screen.getAllByTestId(/^cat-/).map((n) => n.props.testID);
    expect(order).toEqual(["cat-Rent", "cat-Food", "cat-Travel"]);
    expect(within(screen.getByTestId("cat-Rent")).getByText("+₹18,000.00 (—) vs ₹0.00")).toBeTruthy();
    expect(within(screen.getByTestId("cat-Travel")).getByText("−₹900.00 (−100.0%) vs ₹900.00")).toBeTruthy();
  });

  test("trends: newest first, metric switch costs no request, range change refetches trends only", async () => {
    open("/analytics");
    await loaded();
    const months = screen.getAllByTestId(/^trend-/).map((n) => n.props.testID);
    expect(months[0]).toBe(`trend-${now.year}-${now.month}`);
    expect(within(screen.getByTestId(`trend-${now.year}-${now.month}`)).getByText("So far this month")).toBeTruthy();
    expect(screen.getByText(/No transactions/)).toBeTruthy(); // the unlogged month is labelled, not hidden
    const before = dataGets().length;
    fireEvent.press(screen.getByLabelText("Show: Savings"));
    const prev2 = shiftMonth(now, -4); // i === 1 in a 6-month window: savings -250
    expect(within(screen.getByTestId(`trend-${prev2.year}-${prev2.month}`)).getByText("-₹250.00")).toBeTruthy();
    expect(dataGets().length).toBe(before);
    fireEvent.press(within(screen.getByTestId("trends")).getByLabelText("Range: 12 months"));
    await waitFor(() => expect(screen.getAllByTestId(/^trend-/)).toHaveLength(12));
    expect(dataGets().slice(before).map(([u]) => String(u).replace(API, ""))).toEqual(["/api/analytics/trends?months=12"]);
  });

  test("month change refetches only overview + unusual spending", async () => {
    open("/analytics");
    await loaded();
    const before = dataGets().length;
    fireEvent.press(within(screen.getByTestId("analytics-month").parent!.parent!).getByLabelText("Previous month"));
    const p = shiftMonth(now, -1);
    await waitFor(() => expect(dataGets().length).toBe(before + 2));
    expect(dataGets().slice(before).map(([u]) => String(u).replace(API, "").split("?")[0]).sort()).toEqual(["/api/analytics/anomalies", "/api/analytics/overview"]);
    expect(String(dataGets().at(-1)![0])).toContain(`year=${p.year}&month=${p.month}`);
  });

  test("recurring: the server's patterns; empty state when none", async () => {
    open("/analytics");
    await loaded();
    const r = within(screen.getByTestId("recurring-item"));
    expect(r.getByText("Netflix subscription")).toBeTruthy();
    expect(r.getByText("₹649.00")).toBeTruthy();
    expect(r.getByText(/seen 4× about every 30 days · next expected 5 Oct 2026/)).toBeTruthy();
  });

  test("recurring empty", async () => {
    routes["GET /api/analytics/recurring"] = () => ({ status: 200, body: [] });
    open("/analytics");
    expect(await screen.findByText("No recurring expenses detected.")).toBeTruthy();
  });

  test("unusual spending: server summary + statuses as text, flagged first, never 'fraud'", async () => {
    open("/analytics");
    await loaded();
    const a = within(screen.getByTestId("anomalies"));
    expect(a.getByText("1 category shows unusually high spending this month.")).toBeTruthy();
    const order = screen.getAllByTestId(/^anomaly-/).map((n) => n.props.testID);
    expect(order[0]).toBe("anomaly-Shopping");
    expect(within(screen.getByTestId("anomaly-Shopping")).getByText("Unusually high")).toBeTruthy();
    expect(within(screen.getByTestId("anomaly-Shopping")).getByText("Usual ₹3,100.00 ± ₹400.00 over 3 months")).toBeTruthy();
    expect(within(screen.getByTestId("anomaly-Rent")).getByText("Not enough history")).toBeTruthy();
    expect(a.getByText(/this is not fraud detection/)).toBeTruthy();
    expect(a.queryByText(/fraudulent|financial crime/i)).toBeNull();
  });

  test("budget history: server values, exceeded count (no invented status), range refetches only it", async () => {
    open("/analytics");
    await loaded();
    const sep = within(screen.getByTestId("bh-2026-9"));
    expect(sep.getByText("₹32,413.00")).toBeTruthy();
    expect(sep.getByText("of ₹30,500.00 budget · 106% used · over by ₹1,913.00")).toBeTruthy();
    expect(sep.getByText("2 of 5 budgeted categories exceeded")).toBeTruthy();
    expect(within(screen.getByTestId("bh-2026-8")).getByText("of ₹31,000.00 budget · 94% used · ₹1,900.00 under")).toBeTruthy();
    const before = dataGets().length;
    fireEvent.press(within(screen.getByTestId("budget-history")).getByLabelText("Range: 12 months"));
    await waitFor(() => expect(dataGets().length).toBe(before + 1));
    expect(String(dataGets().at(-1)![0])).toContain("/api/analytics/budget-history?months=12");
  });

  test("independent failures: trends fails, everything else renders; Retry refetches trends only", async () => {
    routes["GET /api/analytics/trends"] = () => fail(500);
    routes["GET /api/analytics/anomalies"] = () => ({ status: 200, body: { year: 2026 } }); // malformed
    open("/analytics");
    await screen.findByTestId("cat-Food");
    await screen.findByTestId("recurring-item");
    const t = within(screen.getByTestId("trends"));
    expect(await t.findByText("The server is unavailable right now. Please try again shortly.")).toBeTruthy();
    expect(within(screen.getByTestId("anomalies")).getByText("The server sent an unexpected response. Please try again.")).toBeTruthy();
    expect(screen.queryByText(/srv/)).toBeNull();
    routes["GET /api/analytics/trends"] = (u) => ({ status: 200, body: trends(Number(u.match(/months=(\d+)/)![1])) });
    const before = dataGets().length;
    fireEvent.press(t.getByText("Try Again"));
    await screen.findAllByTestId(/^trend-/);
    expect(dataGets().slice(before).map(([u]) => String(u).replace(API, ""))).toEqual(["/api/analytics/trends?months=6"]);
  });

  test("empty account: empty states, not errors", async () => {
    routes["GET /api/analytics/budget-history"] = () => ({ status: 200, body: [] });
    routes["GET /api/analytics/overview"] = () => ({ status: 200, body: overview({ category_changes: [] }) });
    open("/analytics");
    expect(await screen.findByText("No budgets in this period.")).toBeTruthy();
    expect(screen.getByText("No spending this month or last month.")).toBeTruthy();
    expect(screen.queryByText("Something went wrong")).toBeNull();
  });

  async function reopen() {
    await act(async () => { router.back(); });
    fireEvent.press(await screen.findByTestId("open-analytics"));
    await loaded();
  }

  test("reopening within 60s costs 0 requests (cached in memory)", async () => {
    open("/more");
    fireEvent.press(await screen.findByTestId("open-analytics"));
    await loaded();
    expect(dataGets()).toHaveLength(5);
    await reopen();
    expect(dataGets()).toHaveLength(5);
  });

  test("a transaction / budget / import change, or 60s passing, refetches every section on the next open", async () => {
    open("/more");
    fireEvent.press(await screen.findByTestId("open-analytics"));
    await loaded();
    markFinanceChanged(); // what every create / edit / delete / import calls
    await reopen();
    await waitFor(() => expect(dataGets()).toHaveLength(10));
    jest.setSystemTime(Date.now() + 61_000);
    await reopen();
    await waitFor(() => expect(dataGets()).toHaveLength(15));
  });

  test("signing out drops the cache: the next user's open fetches their own data", async () => {
    open("/more");
    fireEvent.press(await screen.findByTestId("open-analytics"));
    await loaded();
    await act(async () => { router.back(); });
    fireEvent.press(await screen.findByText("Sign out"));
    await screen.findByText("Welcome back");
    store.token = "jwt-bob";             // next session (restored on the next launch)
    open("/analytics");
    await loaded();
    expect(dataGets()).toHaveLength(10); // Bob's 5 fresh requests, not Alice's cached answers
    expect(dataGets().slice(5).every(([, i]) => i.headers.Authorization === "Bearer jwt-bob")).toBe(true);
  });

  test("401 signs out", async () => {
    routes["GET /api/analytics/recurring"] = () => ({ status: 401, body: { error: { code: "unauthorized", message: "x" } } });
    const app = open("/analytics");
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
  });
});

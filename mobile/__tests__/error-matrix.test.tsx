import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";

import { clearResourceCache } from "@/hooks/useResource";
import { thisMonth } from "@/utils/format";

// Phase 8 error-recovery matrix: every data screen x (401 / network / 5xx / empty / retry).
// Real screens -> hooks -> services -> api; only fetch and the auth service are mocked.
const API = "https://api.example.test";
jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));
const mockSession = { token: "jwt-rev" as string | null };
jest.mock("@/services/auth", () => ({
  tokenStore: { get: async () => mockSession.token, set: async (t: string) => { mockSession.token = t; }, clear: async () => { mockSession.token = null; } },
  authApi: { login: jest.fn(), register: jest.fn(), me: async () => ({ id: 9, name: "Rita", email: "r@x.co", role: "reviewer", created_at: "" }) },
}));

const now = thisMonth();
const zeroTrends = (n: number) => Array.from({ length: n }, (_, i) => ({ year: now.year, month: ((now.month - n + i + 12) % 12) + 1,
  logged: false, complete: i < n - 1, income: 0, expenses: 0, savings: 0, savings_rate_pct: null, expenses_change: null,
  expenses_change_pct: null, monthly_average_expenses: null }));
/** A brand-new user's answers: valid, but nothing in them. */
const EMPTY: Record<string, (url: string) => unknown> = {
  "/api/analytics/overview": () => ({ year: now.year, month: now.month, period_status: "in_progress", income: 0, expenses: 0, savings: 0,
    savings_rate_pct: null, expense_transactions: 0, average_transaction_amount: null, days_counted: 2, average_daily_spending: 0,
    top_categories: [], expenses_vs_previous_month: { previous: 0, current: 0, change: 0, change_pct: null }, monthly_average_expenses: null,
    category_changes: [], savings_summary: { current: 0, previous: 0, average: null, total: 0, trend_vs_average: null } }),
  "/api/analytics/trends": (u) => zeroTrends(Number(u.match(/months=(\d+)/)![1])),
  "/api/analytics/recurring": () => [],
  "/api/analytics/anomalies": () => ({ year: now.year, month: now.month, period_status: "in_progress", flagged_count: 0,
    summary: "No unusual spending this month.", method: "x", categories: [] }),
  "/api/analytics/budget-history": () => [],
  "/api/transactions": () => [],
  "/api/budgets/status": () => ({ year: now.year, month: now.month, period_status: "in_progress", as_of: "",
    thresholds: { warning: 75, near_limit: 90, exceeded: 100 }, categories: [], totals: null }),
  "/api/predictions": () => [],
  "/api/predictions/model": () => ({ model_name: "budget_predictor", model_version: "1.0.0", display_name: "Budget Predictor", model_type: "random_forest",
    total_method: "sum_of_categories", trained_at: "", min_history_months: 1, inputs: "", offline_evaluation: { data: "synthetic", method: "rolling-origin backtest", category_mae: null, total_mae: null, note: "" } }),
  "/api/classification-feedback": () => [],
  "/api/review/classification-feedback": () => [],
  "/api/review/evidence": () => ({ label: "Evidence", approved_feedback_progress: "0 / 50", decision_rule: "",
    classification: { status: "insufficient evidence", benchmark_rows: 0, thresholds: { early: 20, sufficient: 50 },
      feedback_by_status: { pending: 0, approved: 0, rejected: 0 }, selection_bias_note: "", message: "", override_rate: null, override_rate_note: "" },
    forecast: { status: "insufficient evidence", stored_forecast_records: 0, completed_months: 0, message: "" }, models: {} }),
};

type Mode = "ok" | "401" | "network" | "5xx";
let mode: Mode;
const fetchMock = jest.fn();
beforeEach(() => {
  mockSession.token = "jwt-rev";
  clearResourceCache();
  mode = "ok";
  fetchMock.mockReset().mockImplementation(async (url: string, init: { method: string }) => {
    const path = url.replace(API, "").split("?")[0];
    if (mode === "network") throw new TypeError("Network request failed");
    if (mode === "401") return { ok: false, status: 401, json: async () => ({ error: { code: "unauthorized", message: "Invalid or expired token" } }) };
    if (mode === "5xx") return { ok: false, status: 500, json: async () => ({ error: { code: "internal_error", message: "Traceback /srv/app/db.py" } }) };
    const body = init.method === "GET" ? EMPTY[path]?.(url) : undefined;
    if (body === undefined) return { ok: false, status: 404, json: async () => ({ error: { code: "not_found", message: `unrouted ${path}` } }) };
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const SCREENS = ["/home", "/transactions", "/budgets", "/predictions", "/analytics", "/review"];
const NETWORK = /Can't reach the server/;
const SERVER = /The server is unavailable right now/;
const ANY_ERROR = /Can't reach the server|server is unavailable|unexpected response|Something went wrong|unrouted|Traceback/;
const settle = async () => {
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
};

describe.each(SCREENS)("%s", (url) => {
  test("401 -> signed out to login, token cleared", async () => {
    mode = "401";
    const app = renderRouter("./app", { initialUrl: url });
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
    expect(mockSession.token).toBeNull();
  });

  test("network failure -> readable message, nothing internal", async () => {
    mode = "network";
    renderRouter("./app", { initialUrl: url });
    expect((await screen.findAllByText(NETWORK)).length).toBeGreaterThan(0);
  });

  test("5xx -> generic server message, no server internals", async () => {
    mode = "5xx";
    renderRouter("./app", { initialUrl: url });
    expect((await screen.findAllByText(SERVER)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Traceback|\/srv\//)).toBeNull();
  });

  test("empty account -> renders without any error", async () => {
    const app = renderRouter("./app", { initialUrl: url });
    await settle();
    expect(app.getPathname()).toBe(url);
    expect(screen.queryAllByText(ANY_ERROR)).toHaveLength(0);
  });

  test("retry after a failure recovers without leaving the screen", async () => {
    mode = "network";
    const app = renderRouter("./app", { initialUrl: url });
    await screen.findAllByText(NETWORK);
    mode = "ok";
    const retries = screen.getAllByText("Try Again");
    await act(async () => { retries.forEach((b) => fireEvent.press(b)); });
    await waitFor(() => expect(screen.queryAllByText(ANY_ERROR)).toHaveLength(0));
    expect(app.getPathname()).toBe(url);
  });
});

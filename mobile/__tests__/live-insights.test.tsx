/// <reference types="node" />
/**
 * Live predictions + analytics against a REAL running FastAPI backend (skipped unless LIVE_API_URL
 * is set). Use a throwaway server/database: this creates users, transactions, budgets, forecasts.
 *
 *   LIVE_API_URL=http://127.0.0.1:8765 npx jest live-insights
 *
 * The expected values below are computed HERE from the seeded rows, to check the server's figures;
 * the app never computes them.
 */
import { fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";

import { clearResourceCache } from "@/hooks/useResource";
import { ApiError, configureApi, request } from "@/services/api";
import { authApi } from "@/services/auth";
import { analyticsApi, budgetsApi, predictionsApi, transactionsApi } from "@/services/finance";
import { assertIsolatedServer, LIVE, REAL_MODELS_DIR, snapshot } from "@/test-utils/liveEnv";
import { installNodeFetch } from "@/test-utils/nodeFetch";
import { TOTAL_CATEGORY, type PredictionGenerateResponse } from "@/types/api";
import { formatMoney, shiftMonth, thisMonth } from "@/utils/format";
import { latestRun } from "@/utils/predictions";
import { registerInput } from "@/test-utils/registerInput";

const API = process.env.LIVE_API_URL;
const live = API ? describe : describe.skip;

jest.mock("@/services/config", () => ({
  config: { apiUrl: process.env.LIVE_API_URL ?? "", error: null, isDev: true, requestTimeoutMs: 30000, currency: "INR" },
}));
const mockKeystore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: async (k: string) => mockKeystore.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeystore.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeystore.delete(k); },
}));

jest.setTimeout(120_000);
beforeAll(installNodeFetch);
beforeAll(assertIsolatedServer); // user models must go to the server's temp USER_MODELS_DIR
beforeEach(clearResourceCache);

const run = Date.now().toString(36);
const now = thisMonth();
const ymd = (p: { year: number; month: number }, d: number) => `${p.year}-${String(p.month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const past = [4, 3, 2, 1].map((n) => shiftMonth(now, -n)); // four complete months, oldest first
const food = [3000, 3100, 2900, 3050], shopping = [2000, 2100, 1900, 2050];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const status = (p: Promise<unknown>) => p.then(() => 200, (e) => (e instanceof ApiError ? e.status : -1));
let tokenA = "", tokenB = "";
const as = (t: string) => configureApi({ getToken: () => t, onUnauthorized: () => {} });

/** Generate, waiting out the server's background "training" status (it says: try again in a few seconds). */
async function generate(): Promise<PredictionGenerateResponse> {
  for (let i = 0; i < 20; i++) {
    const r = await predictionsApi.generate();
    if (r.status !== "training") return r;
    await sleep(1500);
  }
  throw new Error("prediction stayed in training");
}

// The real per-user model folder, before any request: it must be identical after the whole file.
const realModelsBefore = snapshot(REAL_MODELS_DIR);

live("live backend: predictions + analytics", () => {
  let generated: PredictionGenerateResponse;

  afterAll(() => {
    // Regression for the Phase 6 incident: nothing this suite caused may land in the real artifacts.
    expect(snapshot(REAL_MODELS_DIR)).toEqual(realModelsBefore);
  });

  beforeAll(async () => {
    for (const [who, set] of [["a", (t: string) => (tokenA = t)], ["b", (t: string) => (tokenB = t)]] as const) {
      const u = { name: `Ins ${who}`, email: `ins.${who}.${run}@example.com`, password: `password-${who}-123` };
      await authApi.register(registerInput(u));
      set(await authApi.login(u));
    }
    as(tokenA);
    const add = (date: string, description: string, amount: number, category: string, type: "income" | "expense" = "expense") =>
      transactionsApi.create({ date, description, amount, transaction_type: type, category: category as never, payment_method: "upi" });
    for (const [i, p] of past.entries()) {
      await add(ymd(p, 1), `Salary ${run}`, 50000, "Salary", "income");
      await add(ymd(p, 5), "Netflix subscription", 649, "Entertainment");
      await add(ymd(p, 6), `Groceries ${run}`, food[i], "Food");
      await add(ymd(p, 7), `Clothes ${run}`, shopping[i], "Shopping");
      await add(ymd(p, 8), `Rent ${run}`, 15000, "Rent");
    }
    await add(ymd(now, 1), `Big shopping ${run}`, 9000, "Shopping");
    await add(ymd(now, 1), `Groceries now ${run}`, 3000, "Food");
    const last = past[3];
    await budgetsApi.create({ category: "Food", month: last.month, year: last.year, budget_amount: 2500 });
    await budgetsApi.create({ category: "Rent", month: last.month, year: last.year, budget_amount: 16000 });
  });

  test("insufficient history: a new user gets the server's message and nothing is stored", async () => {
    as(tokenB);
    const r = await predictionsApi.generate();
    expect(r.status).toBe("insufficient_history");
    expect(r.predictions).toEqual([]);
    expect(r.total_predicted_amount).toBeNull();
    expect(r.message).toMatch(/Not enough historical data/);
    expect(await predictionsApi.list({ limit: 22 })).toEqual([]);
  });

  test("generate: the server forecasts the current month and stores one run that the list returns unchanged", async () => {
    as(tokenA);
    generated = await generate();
    expect(generated.status).toBe("completed");
    expect([generated.prediction_year, generated.prediction_month]).toEqual([now.year, now.month]);
    expect(generated.predictions.length).toBeGreaterThan(0);
    expect(generated.total_predicted_amount).not.toBeNull();
    const latest = latestRun(await predictionsApi.list({ limit: 22 }))!;
    const byCat = (rows: { category: string; predicted_amount: number }[]) => Object.fromEntries(rows.map((r) => [r.category, r.predicted_amount]));
    expect(byCat(latest.categories)).toEqual(byCat(generated.predictions));
    expect(latest.total).toBe(generated.total_predicted_amount);
    expect([latest.modelName, latest.modelVersion]).toEqual([generated.model_name, generated.model_version]);
    const history = await predictionsApi.list({ category: TOTAL_CATEGORY, limit: 12 });
    expect(history[0]).toMatchObject({ predicted_amount: generated.total_predicted_amount, created_at: latest.createdAt });
  });

  test("artifact isolation: the server's per-user model is written ONLY to the temp USER_MODELS_DIR", async () => {
    // generate() schedules background training of user A's model; wait for the file the server writes.
    let files: string[] = [];
    for (let i = 0; i < 40 && !files.length; i++) {
      files = Object.keys(snapshot(LIVE.userModelsDir!)).filter((f) => f.endsWith(".joblib"));
      if (!files.length) await sleep(500);
    }
    expect(files.length).toBeGreaterThan(0);          // a user model was created ...
    expect(snapshot(REAL_MODELS_DIR)).toEqual(realModelsBefore); // ... and the real folder is untouched
  });

  test("model info: the server's production model (the app never chooses one)", async () => {
    as(tokenA);
    const m = await predictionsApi.model();
    expect(m.model_version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(m.model_name).toBe(generated.model_name);
    expect(m.display_name).toBe(`Budget Predictor ${m.model_version}`);
    expect(m.offline_evaluation.note).toMatch(/NOT your real forecast accuracy/);
  });

  test("overview + trends: the server's figures match the seeded rows", async () => {
    as(tokenA);
    const last = past[3];
    const o = await analyticsApi.overview(last);
    expect([o.income, o.expenses]).toEqual([50000, 649 + 3050 + 2050 + 15000]);
    expect(o.savings).toBe(50000 - (649 + 3050 + 2050 + 15000));
    const t = await analyticsApi.trends(6);
    expect(t).toHaveLength(6);
    expect([t.at(-1)!.year, t.at(-1)!.month]).toEqual([now.year, now.month]);
    expect(t.slice(1, 5).map((p) => p.expenses)).toEqual(past.map((_, i) => 649 + food[i] + shopping[i] + 15000));
    expect(t[0].logged).toBe(false);
  });

  test("recurring + unusual spending: the server's own rules find the seeded patterns", async () => {
    as(tokenA);
    const rec = await analyticsApi.recurring();
    const netflix = rec.find((r) => r.description === "Netflix subscription")!;
    expect(netflix).toMatchObject({ category: "Entertainment", typical_amount: 649, occurrences: 4, label: "Potential recurring expense" });
    const an = await analyticsApi.anomalies(now);
    expect(an.categories.find((c) => c.category === "Shopping")).toMatchObject({ current: 9000, status: "unusually_high" });
    expect(an.categories.find((c) => c.category === "Food")?.status).toBe("within_usual_range");
    expect(an.flagged_count).toBe(1);
  });

  test("budget history: the server's month record (variance and exceeded count, no status field)", async () => {
    as(tokenA);
    const h = await analyticsApi.budgetHistory(6);
    const last = past[3];
    const m = h.find((x) => x.year === last.year && x.month === last.month)!;
    expect(m).toMatchObject({ budget: 18500, actual: 3050 + 15000, variance: 3050 + 15000 - 18500, categories_budgeted: 2, categories_exceeded: 1 });
    expect("status" in m).toBe(false);
  });

  test("user B sees only B's (empty) predictions and analytics; bad tokens get 401", async () => {
    as(tokenB);
    expect(await predictionsApi.list({ category: TOTAL_CATEGORY, limit: 12 })).toEqual([]);
    expect(await analyticsApi.recurring()).toEqual([]);
    expect(await analyticsApi.budgetHistory(12)).toEqual([]);
    const ob = await analyticsApi.overview(past[3]);
    expect([ob.income, ob.expenses]).toEqual([0, 0]);
    expect((await analyticsApi.anomalies(now)).categories).toEqual([]);
    as("not-a-token");
    // status() attaches a handler to every request immediately, so no rejection goes unhandled.
    const codes = await Promise.all([analyticsApi.trends(6), predictionsApi.list({ limit: 1 }), predictionsApi.model(),
      request("POST", "/api/predictions/generate")].map(status));
    expect(codes).toEqual([401, 401, 401, 401]);
  });

  test("the real Predictions and Analytics screens show A's server values", async () => {
    mockKeystore.set("finmonitor.access_token", tokenA);
    renderRouter("./app", { initialUrl: "/predictions" });
    jest.useRealTimers(); // renderRouter fakes timers; these waits are on real network I/O
    await waitFor(() => expect(screen.getByTestId("pred-total")).toBeTruthy(), { timeout: 30000 });
    expect(within(screen.getByTestId("pred-total")).getByText(formatMoney(generated.total_predicted_amount!))).toBeTruthy();
    const top = [...generated.predictions].sort((a, b) => b.predicted_amount - a.predicted_amount)[0];
    expect(within(screen.getByTestId(`pred-${top.category}`)).getByText(formatMoney(top.predicted_amount))).toBeTruthy();
    // Model names and versions are intentionally not shown to users any more.
    expect(screen.queryByText(new RegExp(`${generated.model_name}|${generated.model_type}|\\b${generated.model_version!.replace(/\./g, "\\.")}\\b`))).toBeNull();

    renderRouter("./app", { initialUrl: "/analytics" });

    jest.useRealTimers(); // renderRouter fakes timers; these waits are on real network I/O
    await waitFor(() => expect(screen.getByTestId("anomaly-Shopping")).toBeTruthy(), { timeout: 30000 });
    expect(within(screen.getByTestId("anomaly-Shopping")).getByText("Unusually high")).toBeTruthy();
    expect(within(screen.getByTestId("cat-Shopping")).getByText(formatMoney(9000))).toBeTruthy();
    await waitFor(() => expect(screen.getAllByTestId("recurring-item").length).toBeGreaterThan(0), { timeout: 30000 });
    fireEvent.press(screen.getAllByLabelText("Previous month")[0]);
    await waitFor(() => expect(within(screen.getByTestId("overview")).getByText(formatMoney(50000))).toBeTruthy(), { timeout: 30000 });
  });
});

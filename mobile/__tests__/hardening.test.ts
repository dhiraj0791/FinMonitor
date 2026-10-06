import { act, renderHook, waitFor } from "@testing-library/react-native";
import path from "path";

import { clearResourceCache, useResource } from "@/hooks/useResource";
import { configureApi } from "@/services/api";
import { parseApiUrl, parseCurrency } from "@/services/config";
import { analyticsApi, budgetsApi, predictionsApi, transactionsApi } from "@/services/finance";
import { isolationProblems, REAL_DB } from "@/test-utils/liveEnv";
import { isPickerCacheCopy } from "@/utils/tempFile";

// Phase 8 hardening: the cross-cutting rules, tested below the screens.
jest.mock("@/services/config", () => ({
  ...jest.requireActual("@/services/config"),
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));
// useResource only needs "run on focus"; outside a navigator that is "run on mount".
jest.mock("expo-router", () => ({ useFocusEffect: (cb: () => void) => require("react").useEffect(cb, [cb]) }));
jest.mock("expo-file-system", () => ({ File: class {}, Paths: { cache: { uri: "file:///data/app/cache/" } } }));

const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

describe("session switch: the resource cache never carries one user's data into the next session", () => {
  beforeEach(() => clearResourceCache());

  test("A's request still in flight at sign-out is dropped, and B's screen loads B's own data", async () => {
    const a = deferred<string>();
    const hookA = renderHook(() => useResource(() => a.promise, "analytics-overview"));
    clearResourceCache(); // A signs out (useAuth.signOut) / B's session starts (establish)
    await act(async () => { a.resolve("ALICE-DATA"); });
    expect(hookA.result.current.data).toBeNull(); // not shown...
    hookA.unmount();

    const loadB = jest.fn(async () => "BOB-DATA");
    const hookB = renderHook(() => useResource(loadB, "analytics-overview"));
    expect(hookB.result.current.data).toBeNull(); // ...and not cached for B
    await waitFor(() => expect(hookB.result.current.data).toBe("BOB-DATA"));
    expect(loadB).toHaveBeenCalledTimes(1);
  });

  test("a POST answer applied after sign-out (setData) is ignored, not cached", async () => {
    const hookA = renderHook(() => useResource(async () => "A1", "predictions-latest"));
    await waitFor(() => expect(hookA.result.current.data).toBe("A1"));
    clearResourceCache();
    act(() => hookA.result.current.setData("A2-after-signout"));
    expect(hookA.result.current.data).toBe("A1");
    hookA.unmount();
    const hookB = renderHook(() => useResource(async () => "B1", "predictions-latest"));
    expect(hookB.result.current.data).toBeNull();
    await waitFor(() => expect(hookB.result.current.data).toBe("B1"));
  });

  test("within one session a fresh answer is reused (0 requests)", async () => {
    const load = jest.fn(async () => "X");
    const h1 = renderHook(() => useResource(load, "k"));
    await waitFor(() => expect(h1.result.current.data).toBe("X"));
    h1.unmount();
    const h2 = renderHook(() => useResource(load, "k"));
    expect(h2.result.current.data).toBe("X");
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe("malformed 200 responses are rejected as bad_response, never rendered", () => {
  const fetchMock = jest.fn();
  beforeEach(() => {
    configureApi({ getToken: () => "tok", onUnauthorized: jest.fn() });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });
  const reply = (body: unknown) => fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => body });
  const txn = { id: 1, amount: 10, description: "Tea", date: "2026-10-01", transaction_type: "expense", category: "Food" };

  test.each<[string, () => Promise<unknown>, unknown]>([
    ["overview: missing fields", () => analyticsApi.overview(), { year: 2026, month: 10 }],
    ["overview: amount as string", () => analyticsApi.overview(), { year: 2026, month: 10, income: "100", expenses: 1, savings: 1,
      savings_rate_pct: null, category_changes: [], expenses_vs_previous_month: { change: 0 } }],
    ["trends: null", () => analyticsApi.trends(6), null],
    ["trends: object instead of list", () => analyticsApi.trends(6), { items: [] }],
    ["transactions: row with null amount", () => transactionsApi.list({ limit: 50 }), [{ ...txn, amount: null }]],
    ["transactions: unknown type", () => transactionsApi.list({ limit: 50 }), [{ ...txn, transaction_type: "refund" }]],
    ["budget status: categories missing", () => budgetsApi.status(), { year: 2026, month: 10 }],
    ["generate: unknown status", () => predictionsApi.generate(), { status: "done", message: "", prediction_month: 10, prediction_year: 2026, predictions: [] }],
    ["generate: completed without a total", () => predictionsApi.generate(), { status: "completed", message: "", prediction_month: 10, prediction_year: 2026, predictions: [] }],
    ["model info: offline_evaluation missing", () => predictionsApi.model(), { model_name: "m", model_version: "1", model_type: "rf",
      min_history_months: 1, offline_evaluation: null }],
    ["classify: HTML string", () => transactionsApi.classify("tea"), "<html>login</html>"],
  ])("%s", async (_, call, body) => {
    reply(body);
    await expect(call()).rejects.toMatchObject({ status: 200, code: "bad_response" });
  });

  test("extra, unknown fields are tolerated (forward compatible)", async () => {
    reply([{ ...txn, merchant_logo: "x", future_field: { a: 1 } }]);
    await expect(transactionsApi.list({ limit: 50 })).resolves.toHaveLength(1);
  });
});

describe("environment config", () => {
  test.each([
    "https://user:pass@api.example.com",
    "https://api.example.com/?token=abc",
    "https://api.example.com/#x",
    "https://*.example.com",
    "https://api.example.com:99999999",
    "ftp://api.example.com",
    "https://api example.com",
  ])("rejects %s", (url) => expect(parseApiUrl(url, true).error).toMatch(/must look like/));

  test.each(["http://10.0.2.2:8000", "http://localhost:8000/", "https://api.example.com/v1", "http://[::1]:8000"])("accepts %s", (url) =>
    expect(parseApiUrl(url, true).error).toBeNull());

  test("currency: a valid ISO code is kept, anything else falls back to INR instead of crashing", () => {
    expect(parseCurrency("USD")).toBe("USD");
    expect(parseCurrency(undefined)).toBe("INR");
    expect(parseCurrency(" usd ")).toBe("USD"); // normalised, still a real code
    expect(parseCurrency("RUPEES")).toBe("INR");
    expect(parseCurrency("")).toBe("INR");
  });
});

describe("temp files: only the picker's own cache copy may be deleted", () => {
  const CACHE = "file:///data/app/cache/";
  test.each([
    [`${CACHE}DocumentPicker/abc/statement.csv`, true],
    [`${CACHE}DocumentPicker/statement.csv`, true],
    [`${CACHE}statement.csv`, false],                              // cache, but not the picker's folder
    [`${CACHE}DocumentPicker/../../files/finance.db`, false],      // traversal
    ["file:///data/app/files/DocumentPicker/x.csv", false],        // outside the cache
    ["file:///sdcard/Download/statement.csv", false],              // the user's own document
    ["content://com.android.providers.downloads/document/12", false],
    ["", false],
    [undefined, false],
  ])("%s -> %s", (uri, ok) => expect(isPickerCacheCopy(uri, CACHE)).toBe(ok));
});

describe("live-test isolation guard (fails closed)", () => {
  const tmp = path.join(require("os").tmpdir(), "fm-live");
  const safe = { userModelsDir: path.join(tmp, "user_models"), uploadsDir: path.join(tmp, "uploads"), databaseUrl: `sqlite:///${path.join(tmp, "live.db")}` };
  const backend = path.dirname(REAL_DB);

  test("a throwaway database + models folder is accepted", () => expect(isolationProblems(safe)).toEqual([]));
  test.each<[string, Partial<typeof safe>, RegExp]>([
    ["missing models dir", { userModelsDir: undefined }, /USER_MODELS_DIR is not set/],
    ["missing uploads dir", { uploadsDir: undefined }, /UPLOADS_DIR is not set/],
    ["uploads dir = real backend/uploads", { uploadsDir: path.join(backend, "uploads") }, /UPLOADS_DIR .* is inside backend/],
    ["models dir = real artifacts", { userModelsDir: path.join(backend, "artifacts", "budget_predictor") }, /inside the real backend\/artifacts/],
    ["missing database", { databaseUrl: undefined }, /DATABASE_URL is not set/],
    ["production finance.db", { databaseUrl: `sqlite:///${REAL_DB}` }, /inside backend/],
    ["any file inside backend/", { databaseUrl: `sqlite:///${path.join(backend, "other.db")}` }, /inside backend/],
    ["relative path (the server's cwd is backend/)", { databaseUrl: "sqlite:///./finance.db" }, /inside backend/],
    ["not sqlite", { databaseUrl: "postgresql://u@h/db" }, /throwaway sqlite/],
  ])("%s is refused", (_, over, msg) => {
    expect(isolationProblems({ ...safe, ...over }).join("; ")).toMatch(msg);
  });
});

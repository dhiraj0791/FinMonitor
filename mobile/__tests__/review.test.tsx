import { router } from "expo-router";
import { act, fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";

import { clearResourceCache } from "@/hooks/useResource";
import type { ReviewedFeedback } from "@/types/api";

// Real feedback / reviewer screens -> useResource -> services/finance -> services/api.
// Mocked: fetch (routed per method + path) and the auth service (whose /me role is switchable).
const API = "https://api.example.test";
jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));
const mockSession = { token: "jwt-rev" as string | null, role: "reviewer" as "user" | "reviewer", name: "Rita Reviewer" };
jest.mock("@/services/auth", () => ({
  tokenStore: { get: async () => mockSession.token, set: async (t: string) => { mockSession.token = t; }, clear: async () => { mockSession.token = null; } },
  authApi: { login: jest.fn(), register: jest.fn(), me: async () => ({ id: 9, name: mockSession.name, email: "x@x.co", role: mockSession.role, created_at: "" }) },
}));

const fb = (id: number, o: Partial<ReviewedFeedback> = {}): ReviewedFeedback => ({
  id, transaction_id: 100 + id, description: "Uber ride to airport ####", predicted_category: "Transportation", final_category: "Transportation",
  confidence: 0.9742, feedback_type: "accepted", model_name: "expense_classifier", model_version: "1.0.0", status: "pending",
  created_at: "2026-10-02T08:00:00", reviewed_at: null, review_notes: null, reviewed_by: null, ...o,
});
const mine = [
  fb(1),
  fb(2, { description: "Amazon order", predicted_category: "Shopping", final_category: "Healthcare", feedback_type: "overridden", confidence: 0.62,
          status: "approved", reviewed_at: "2026-10-02T09:00:00", review_notes: "Pharmacy order, correct override." }),
  fb(3, { description: "Movie night", predicted_category: "Entertainment", final_category: "Other", feedback_type: "manual", status: "rejected",
          reviewed_at: "2026-10-02T10:00:00" }),
];
const queue = [fb(11, { description: "Swiggy dinner", predicted_category: "Food", final_category: "Shopping", feedback_type: "overridden", confidence: 0.62 }), fb(12)];
const evidence = (pending = 12) => ({
  label: "Internal evidence / readiness view. Counts of real data, not model quality ratings.",
  approved_feedback_progress: "3 / 50", decision_rule: "Evidence supports a human decision. Activation is always explicit: python -m app.manage activate.",
  classification: { status: "insufficient evidence", benchmark_rows: 3, thresholds: { early: 20, sufficient: 50 },
    feedback_by_status: { pending, approved: 3, rejected: 1 }, selection_bias_note: "Approved feedback is not a random sample.",
    message: "Insufficient reviewed data for real classification metrics (3 of 50 benchmark records).",
    override_rate: 0.25, override_rate_note: "Override rate is a user-feedback statistic, not the model's error rate." },
  forecast: { status: "insufficient evidence", stored_forecast_records: 0, completed_months: 0, message: "Insufficient real forecast history for evaluation." },
  models: { expense_classifier: { production: "1.0.0", loaded: "1.0.0", candidates: [] }, budget_predictor: { production: "1.0.0", loaded: "1.0.0", candidates: [] } },
});

type R = { status: number; body?: unknown };
let routes: Record<string, (body: any, url: string) => R | Promise<R>>;
const fetchMock = jest.fn();
const calls = (method: string, path: string | RegExp) => fetchMock.mock.calls.filter(([u, i]) => {
  const p = String(u).replace(API, "").split("?")[0];
  return i.method === method && (typeof path === "string" ? p === path : path.test(p));
});
const reviewCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).includes("/api/review/"));
const err = (status: number, code: string, message: string, details: unknown = null): R => ({ status, body: { error: { code, message, details } } });

beforeEach(() => {
  Object.assign(mockSession, { token: "jwt-rev", role: "reviewer", name: "Rita Reviewer" });
  clearResourceCache();
  routes = {
    "GET /api/classification-feedback": () => ({ status: 200, body: mine }),
    "GET /api/review/classification-feedback": (_, u) => ({ status: 200, body: u.includes("status=approved") ? [fb(2, mine[1])] : queue }),
    "GET /api/review/evidence": () => ({ status: 200, body: evidence() }),
    "POST /api/review/classification-feedback/11": (b) => ({ status: 200, body: { ...queue[0], status: b.decision, reviewed_by: 9,
      reviewed_at: "2026-10-02T12:00:00", review_notes: b.note ?? null } }),
    "GET /api/transactions/101": () => ({ status: 200, body: { id: 101, user_id: 9, date: "2026-10-02", description: "Uber ride to airport",
      amount: 450, transaction_type: "expense", category: "Transportation", payment_method: "upi", created_at: "", updated_at: "" } }),
  };
  fetchMock.mockReset().mockImplementation(async (url: string, init: { method: string; body?: string }) => {
    const path = url.replace(API, "").split("?")[0];
    const r = await (routes[`${init.method} ${path}`]?.(init.body ? JSON.parse(init.body) : undefined, url) ?? { status: 500, body: {} });
    return { ok: r.status < 400, status: r.status, json: async () => (r.body === undefined ? Promise.reject(new SyntaxError()) : structuredClone(r.body)) };
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const open = (url: string) => renderRouter("./app", { initialUrl: url });
/** The reviewer entry on More, shown only for the server's reviewer role. */
const reviewEntry = () => screen.queryByTestId("open-review");
async function openSheet(id = 11) {
  open("/review");
  fireEvent.press(await screen.findByTestId(`review-${id}`));
  return within(await screen.findByTestId("review-sheet"));
}

// =================================================================== user feedback

describe("feedback (normal user)", () => {
  beforeEach(() => { mockSession.role = "user"; });

  test("there is no My feedback screen or entry any more, and transaction details show no feedback card", async () => {
    open("/more");
    await screen.findByTestId("open-analytics");
    expect(screen.queryByTestId("open-feedback")).toBeNull();
    expect(screen.queryByText("My feedback")).toBeNull();
    open("/transaction/101");
    await screen.findByTestId("transaction-details");
    expect(screen.queryByTestId("transaction-feedback")).toBeNull();
    expect(calls("GET", "/api/classification-feedback")).toHaveLength(0);     // nothing asks for the user's feedback list
  });

  test("no reviewer entry on More, and a deep link to /review makes no reviewer request", async () => {
    open("/more");
    await screen.findByTestId("open-analytics");
    expect(reviewEntry()).toBeNull();
    open("/review");
    expect(await screen.findByText("Reviewer access required.")).toBeTruthy();
    expect(reviewCalls()).toHaveLength(0);
  });
});

// =================================================================== reviewer

describe("reviewer", () => {
  test("role from /me shows the reviewer entry; queue + evidence load concurrently (2 requests)", async () => {
    const app = open("/more");
    fireEvent.press(await screen.findByTestId("open-review"));
    await waitFor(() => expect(app.getPathname()).toBe("/review"));
    await screen.findByTestId("review-11");
    expect(reviewCalls().map(([u]) => String(u).replace(API, "")).sort()).toEqual([
      "/api/review/classification-feedback?status=pending&limit=50", "/api/review/evidence"]);
  });

  test("counts come from the server, not from the loaded page", async () => {
    open("/review");
    await screen.findByTestId("review-11");
    expect(within(screen.getByTestId("count-pending")).getByText("12")).toBeTruthy(); // 2 items loaded, server says 12
    expect(screen.getByText(/Approved feedback for the benchmark: 3 \/ 50 \(insufficient evidence\)/)).toBeTruthy();
    expect(screen.getByText(/not a random sample/)).toBeTruthy();
    expect(screen.getByText(/Activation is always explicit/)).toBeTruthy();
  });

  test("evidence for one item: prediction, confidence, user decision, model, status", async () => {
    const sheet = await openSheet();
    expect(sheet.getByText("Swiggy dinner")).toBeTruthy();
    expect(sheet.getByText("Food")).toBeTruthy();
    expect(sheet.getByText("Shopping")).toBeTruthy();
    expect(sheet.getByText("62%")).toBeTruthy();
    expect(sheet.getByText("expense_classifier 1.0.0")).toBeTruthy();
    expect(sheet.getByText("Changed the suggestion")).toBeTruthy();
    expect(sheet.getByText("Pending review")).toBeTruthy();
  });

  test("approve with a note: confirm step, exact body, server state shown, queue + counts refetched", async () => {
    const sheet = await openSheet();
    fireEvent.changeText(sheet.getByLabelText("Reviewer note (optional)"), "  Looks right  ");
    fireEvent.press(sheet.getByTestId("approve"));
    expect(await screen.findByTestId("review-confirm")).toBeTruthy();
    expect(calls("POST", /\/review\//)).toHaveLength(0); // not sent before confirming
    const before = reviewCalls().length;
    routes["GET /api/review/evidence"] = () => ({ status: 200, body: evidence(11) });
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-decision")); });
    expect(await screen.findByText("Feedback #11 approved.")).toBeTruthy();
    expect(JSON.parse(calls("POST", "/api/review/classification-feedback/11")[0][1].body)).toEqual({ decision: "approved", note: "Looks right" });
    await waitFor(() => expect(reviewCalls().length).toBe(before + 3)); // POST + queue + evidence
    await waitFor(() => expect(within(screen.getByTestId("count-pending")).getByText("11")).toBeTruthy());
    expect(screen.queryByTestId("review-sheet")).toBeNull();
  });

  test("reject without a note sends no note; repeated taps send one POST", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const original = routes["POST /api/review/classification-feedback/11"];
    routes["POST /api/review/classification-feedback/11"] = async (b, u) => { await gate; return original(b, u); };
    const sheet = await openSheet();
    fireEvent.press(sheet.getByTestId("reject"));
    const confirm = await screen.findByTestId("confirm-decision");
    fireEvent.press(confirm); fireEvent.press(confirm); fireEvent.press(confirm);
    await act(async () => release());
    expect(await screen.findByText("Feedback #11 rejected.")).toBeTruthy();
    expect(calls("POST", /\/review\//)).toHaveLength(1);
    expect(JSON.parse(calls("POST", /\/review\//)[0][1].body)).toEqual({ decision: "rejected" });
  });

  test("self-review: the server's 403 is shown and the item stays pending", async () => {
    routes["POST /api/review/classification-feedback/11"] = () => err(403, "forbidden", "Reviewers can't review their own feedback");
    const sheet = await openSheet();
    fireEvent.press(sheet.getByTestId("approve"));
    await act(async () => { fireEvent.press(await screen.findByTestId("confirm-decision")); });
    expect(await screen.findByText("Reviewers can't review their own feedback")).toBeTruthy();
    expect(within(screen.getByTestId("review-sheet")).getByText("Pending review")).toBeTruthy();
    expect(screen.queryByText(/Feedback #11 approved/)).toBeNull();
  });

  test("concurrent review: a 409 closes the sheet, says so and reconciles with the server", async () => {
    routes["POST /api/review/classification-feedback/11"] = () => err(409, "conflict", "Feedback was already rejected");
    const sheet = await openSheet();
    const before = reviewCalls().length;
    routes["GET /api/review/classification-feedback"] = () => ({ status: 200, body: [fb(12)] }); // the other reviewer won
    fireEvent.press(sheet.getByTestId("approve"));
    await act(async () => { fireEvent.press(await screen.findByTestId("confirm-decision")); });
    expect(await screen.findByText("Feedback was already rejected The queue was refreshed from the server.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("review-11")).toBeNull());
    expect(reviewCalls().length).toBe(before + 3);
  });

  test("server note validation (422) lands on the note field", async () => {
    routes["POST /api/review/classification-feedback/11"] = () => err(422, "validation_error", "x", [{ field: "note", message: "String should have at most 500 characters" }]);
    const sheet = await openSheet();
    fireEvent.press(sheet.getByTestId("reject"));
    await act(async () => { fireEvent.press(await screen.findByTestId("confirm-decision")); });
    expect(await screen.findByText("String should have at most 500 characters")).toBeTruthy();
  });

  test("permission denied by the server (role revoked) is shown, not hidden", async () => {
    routes["GET /api/review/classification-feedback"] = () => err(403, "forbidden", "Reviewer access required");
    routes["GET /api/review/evidence"] = () => err(403, "forbidden", "Reviewer access required");
    open("/review");
    expect((await screen.findAllByText("Reviewer access required")).length).toBe(2);
  });

  test("filters are server parameters; decided items have no Review action", async () => {
    open("/review");
    await screen.findByTestId("review-11");
    fireEvent.press(screen.getByLabelText("Queue: Approved"));
    await screen.findByTestId("feedback-2");
    expect(calls("GET", "/api/review/classification-feedback").map(([u]) => String(u))).toContain(`${API}/api/review/classification-feedback?status=approved&limit=50`);
    expect(screen.queryByTestId("review-2")).toBeNull();
  });

  test("pull to refresh refetches queue + evidence", async () => {
    open("/review");
    await screen.findByTestId("review-11");
    const before = reviewCalls().length;
    await act(async () => { screen.getByTestId("screen-scroll").props.refreshControl.props.onRefresh(); });
    await waitFor(() => expect(reviewCalls().length).toBe(before + 2));
  });

  test("401 signs out", async () => {
    routes["GET /api/review/evidence"] = () => err(401, "unauthorized", "x");
    const app = open("/review");
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
  });

  test("session reset: after the reviewer signs out, a normal user sees no reviewer entry or data", async () => {
    open("/more");
    fireEvent.press(await screen.findByTestId("open-review"));
    await screen.findByTestId("review-11");
    await act(async () => { router.back(); });
    fireEvent.press(await screen.findByText("Sign out"));
    await screen.findByText("Welcome back");
    const before = reviewCalls().length;
    Object.assign(mockSession, { token: "jwt-user", role: "user", name: "Uday User" });
    open("/more");
    await screen.findByTestId("open-analytics");
    expect(reviewEntry()).toBeNull();
    open("/review");
    expect(await screen.findByText("Reviewer access required.")).toBeTruthy();
    expect(screen.queryByText("Swiggy dinner")).toBeNull();
    expect(reviewCalls().length).toBe(before);
  });

  test("notes and descriptions are never logged", async () => {
    const spies = (["log", "warn", "error", "info"] as const).map((m) => jest.spyOn(console, m));
    const sheet = await openSheet();
    fireEvent.changeText(sheet.getByLabelText("Reviewer note (optional)"), "secret reviewer note");
    fireEvent.press(sheet.getByTestId("approve"));
    await act(async () => { fireEvent.press(await screen.findByTestId("confirm-decision")); });
    await screen.findByText("Feedback #11 approved.");
    const logged = spies.flatMap((s) => s.mock.calls.flat().map(String)).join("\n");
    expect(logged).not.toMatch(/secret reviewer note|Swiggy dinner|jwt-rev/);
    spies.forEach((s) => s.mockRestore());
  });
});

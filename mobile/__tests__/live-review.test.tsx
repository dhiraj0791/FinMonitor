/// <reference types="node" />
/**
 * Live classification feedback + reviewer workflow against a REAL throwaway backend
 * (bash scripts/live-backend.sh; skipped unless LIVE_API_URL is set). Reviewer accounts are promoted
 * with the server's own CLI (python -m app.manage set-role), never through the app.
 */
import { act, fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";

import { clearResourceCache } from "@/hooks/useResource";
import { ApiError, configureApi, request } from "@/services/api";
import { authApi } from "@/services/auth";
import { feedbackApi, reviewApi, transactionsApi } from "@/services/finance";
import { assertIsolatedServer, manage } from "@/test-utils/liveEnv";
import { installNodeFetch } from "@/test-utils/nodeFetch";
import type { Category, Feedback, User } from "@/types/api";
import { todayISO } from "@/utils/format";
import { registerInput } from "@/test-utils/registerInput";

const API = process.env.LIVE_API_URL;
const live = API && process.env.LIVE_DATABASE_URL ? describe : describe.skip;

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
beforeAll(assertIsolatedServer);
beforeEach(clearResourceCache);

const run = Date.now().toString(36);
type Acct = { token: string; user: User; email: string };
const accts: Record<"u" | "v" | "r1" | "r2", Acct> = {} as never;
const as = (a: Acct | string) => configureApi({ getToken: () => (typeof a === "string" ? a : a.token), onUnauthorized: () => {} });
const status = (p: Promise<unknown>) => p.then(() => 200, (e) => (e instanceof ApiError ? e.status : -1));
const fbIds: Record<"accepted" | "overridden" | "manual" | "own", number> = {} as never;

live("live backend: classification feedback + review", () => {
  beforeAll(async () => {
    for (const k of ["u", "v", "r1", "r2"] as const) {
      const u = { name: `Rev ${k}`, email: `rev.${k}.${run}@example.com`, password: `password-${k}-123` };
      await authApi.register(registerInput(u));
      const token = await authApi.login(u);
      as(token);
      accts[k] = { token, user: await authApi.me(), email: u.email };
    }
    manage("set-role", accts.r1.email, "reviewer"); // the ONLY way to grant the role (server CLI, audited)
    manage("set-role", accts.r2.email, "reviewer");
  });

  async function saveWithFeedback(who: Acct, description: string, pick: (suggested: Category) => Category, type: "accepted" | "overridden" | "manual") {
    as(who);
    const s = type === "manual" ? null : await transactionsApi.classify(description);
    const category = s ? pick(s.category) : pick("Other");
    const t = await transactionsApi.create({ date: todayISO(), description, amount: 450, transaction_type: "expense", category, payment_method: "upi" });
    const fb = (await feedbackApi.record({ transaction_id: t.id, final_category: category, feedback_type: type })) as Feedback;
    return { t, fb, s };
  }

  test("feedback: accepted / overridden / manual are created pending; the server derives prediction + model", async () => {
    const a = await saveWithFeedback(accts.u, `Uber ride to the airport ${run} 4111222233334444`, (c) => c, "accepted");
    expect(a.fb).toMatchObject({ status: "pending", feedback_type: "accepted", predicted_category: a.s!.category, final_category: a.s!.category });
    expect(a.fb.description).toContain("####");           // the server masks long numbers
    expect(a.fb.description).not.toContain("4111222233334444");
    fbIds.accepted = a.fb.id;
    const o = await saveWithFeedback(accts.u, `Pizza delivery dinner ${run}`, (c) => (c === "Healthcare" ? "Other" : "Healthcare"), "overridden");
    expect(o.fb).toMatchObject({ status: "pending", feedback_type: "overridden", predicted_category: o.s!.category });
    fbIds.overridden = o.fb.id;
    const m = await saveWithFeedback(accts.u, `Monthly electricity bill ${run}`, () => "Bills", "manual");
    expect(m.fb).toMatchObject({ status: "pending", feedback_type: "manual", final_category: "Bills" });
    fbIds.manual = m.fb.id;
  });

  test("feedback errors: duplicate 409, contradiction 422, wrong category 422, smuggled fields 422, another user's transaction 404", async () => {
    as(accts.u);
    expect(await status(feedbackApi.record({ transaction_id: (await feedbackApi.mine({ limit: 1 }))[0].transaction_id, final_category: "Bills", feedback_type: "manual" }))).toBe(409);
    const desc = `Uber ride home ${run}`;
    const s = await transactionsApi.classify(desc);
    const other: Category = s.category === "Food" ? "Rent" : "Food";
    const t = await transactionsApi.create({ date: todayISO(), description: desc, amount: 99, transaction_type: "expense", category: other, payment_method: null });
    expect(await status(feedbackApi.record({ transaction_id: t.id, final_category: other, feedback_type: "accepted" }))).toBe(422); // contradicts the model
    expect(await status(feedbackApi.record({ transaction_id: t.id, final_category: "Shopping", feedback_type: "manual" }))).toBe(422); // not the saved category
    expect(await status(request("POST", "/api/classification-feedback", { body: { transaction_id: t.id, final_category: other, feedback_type: "manual", user_id: accts.r1.user.id, predicted_category: "Food" } }))).toBe(422);
    as(accts.r1);
    expect(await status(feedbackApi.record({ transaction_id: t.id, final_category: other, feedback_type: "manual" }))).toBe(404);
  });

  test("a normal user can't use any reviewer endpoint (403) and sees only their own feedback", async () => {
    as(accts.u);
    expect(await status(reviewApi.queue({ status: "pending", limit: 5 }))).toBe(403);
    expect(await status(reviewApi.evidence())).toBe(403);
    expect(await status(reviewApi.decide(fbIds.accepted, { decision: "approved" }))).toBe(403);
    expect((await authApi.me()).role).toBe("user");
    as(accts.v);
    expect(await feedbackApi.mine({ limit: 50 })).toEqual([]);
    expect(await status(reviewApi.queue({ status: "pending", limit: 5 }))).toBe(403);
  });

  test("reviewer: queue + evidence, approve with a note, reject; the submitter sees the result", async () => {
    as(accts.r1);
    expect((await authApi.me()).role).toBe("reviewer");
    const q = await reviewApi.queue({ status: "pending", limit: 500 });
    expect(q.map((f) => f.id)).toEqual(expect.arrayContaining([fbIds.accepted, fbIds.overridden, fbIds.manual]));
    const ev = await reviewApi.evidence();
    expect(ev.classification.feedback_by_status.pending).toBeGreaterThanOrEqual(3);
    const approved = await reviewApi.decide(fbIds.accepted, { decision: "approved", note: "Looks right" });
    expect(approved).toMatchObject({ status: "approved", reviewed_by: accts.r1.user.id, review_notes: "Looks right" });
    const rejected = await reviewApi.decide(fbIds.overridden, { decision: "rejected" });
    expect(rejected).toMatchObject({ status: "rejected", reviewed_by: accts.r1.user.id, review_notes: null });
    expect(await status(reviewApi.decide(fbIds.accepted, { decision: "rejected" }))).toBe(409); // decisions are final
    expect(await status(request("POST", `/api/review/classification-feedback/${fbIds.manual}`, { body: { decision: "approved", reviewed_by: accts.r2.user.id } }))).toBe(422);
    as(accts.u);
    const mine = Object.fromEntries((await feedbackApi.mine({ limit: 50 })).map((f) => [f.id, f]));
    expect(mine[fbIds.accepted]).toMatchObject({ status: "approved", review_notes: "Looks right" });
    expect(mine[fbIds.overridden].status).toBe("rejected");
    expect(mine[fbIds.manual].status).toBe("pending");
  });

  test("self-review is refused (403) and the feedback stays pending", async () => {
    const own = await saveWithFeedback(accts.r1, `Bus pass monthly ${run}`, () => "Transportation", "manual");
    fbIds.own = own.fb.id;
    as(accts.r1);
    expect(await status(reviewApi.decide(fbIds.own, { decision: "approved" }))).toBe(403);
    as(accts.r2);
    expect((await reviewApi.queue({ status: "pending", limit: 500 })).find((f) => f.id === fbIds.own)?.status).toBe("pending");
  });

  test("concurrent decisions: exactly one reviewer wins, the other gets 409, the server keeps the winner's", async () => {
    // Each request reads its token synchronously when sent, so these are two reviewers racing for real.
    const [c1, c2] = await Promise.all([
      (async () => { as(accts.r1); return status(reviewApi.decide(fbIds.manual, { decision: "approved" })); })(),
      (async () => { as(accts.r2); return status(reviewApi.decide(fbIds.manual, { decision: "rejected" })); })(),
    ]);
    expect([c1, c2].sort()).toEqual([200, 409]);
    const winner = c1 === 200 ? { decision: "approved", by: accts.r1.user.id } : { decision: "rejected", by: accts.r2.user.id };
    as(accts.r1);
    const item = (await reviewApi.queue({ status: winner.decision as "approved", limit: 500 })).find((f) => f.id === fbIds.manual);
    expect(item).toMatchObject({ status: winner.decision, reviewed_by: winner.by });
    fbIds.manual = item!.id;
    (fbIds as Record<string, unknown>).manualWinner = winner;
  });

  test("every decision and denial is in the server's audit log", () => {
    const log = manage("audit", "--limit", "200");
    const has = (re: RegExp) => expect(log).toMatch(re);
    has(new RegExp(`user:${accts.r1.user.id}\\s+feedback\\.review\\s+feedback:${fbIds.accepted}\\s+approved`));
    has(new RegExp(`user:${accts.r1.user.id}\\s+feedback\\.review\\s+feedback:${fbIds.overridden}\\s+rejected`));
    has(new RegExp(`user:${accts.r1.user.id}\\s+feedback\\.review\\s+feedback:${fbIds.own}\\s+denied\\s+own feedback`));
    has(new RegExp(`user\\.role_change\\s+user:${accts.r1.user.id}\\s+success\\s+user -> reviewer`));
    // The concurrent race: exactly one decision event, by the winner.
    const w = (fbIds as unknown as { manualWinner: { decision: string; by: number } }).manualWinner;
    has(new RegExp(`user:${w.by}\\s+feedback\\.review\\s+feedback:${fbIds.manual}\\s+${w.decision}`));
    expect(log.match(new RegExp(`feedback\\.review\\s+feedback:${fbIds.manual}\\s+(approved|rejected)`, "g"))).toHaveLength(1);
    // The self-review attempt left no decision behind.
    expect(log).not.toMatch(new RegExp(`feedback\\.review\\s+feedback:${fbIds.own}\\s+(approved|rejected)`));
  });

  test("a reviewer gets no access to another user's own resources", async () => {
    as(accts.u);
    const uTxn = (await transactionsApi.list({ limit: 1 }))[0];
    as(accts.r1);
    expect(await status(transactionsApi.get(uTxn.id))).toBe(404);
    expect((await feedbackApi.mine({ limit: 50 })).every((f) => f.id === fbIds.own)).toBe(true); // only r1's own
  });

  test("bad token: 401 on reviewer endpoints", async () => {
    as("not-a-token");
    expect(await Promise.all([reviewApi.queue({ status: "pending", limit: 1 }), reviewApi.evidence()].map(status))).toEqual([401, 401]);
  });

  test("the real reviewer screen approves through the server; the submitter's screen shows it", async () => {
    const pending = await saveWithFeedback(accts.u, `Swiggy dinner ${run}`, (c) => c, "accepted");
    mockKeystore.set("finmonitor.access_token", accts.r2.token);
    renderRouter("./app", { initialUrl: "/review" });
    jest.useRealTimers(); // renderRouter fakes timers; these waits are on real network I/O
    fireEvent.press(await screen.findByTestId(`review-${pending.fb.id}`, {}, { timeout: 30000 }));
    const sheet = within(await screen.findByTestId("review-sheet"));
    fireEvent.changeText(sheet.getByLabelText("Reviewer note (optional)"), "Checked via mobile");
    fireEvent.press(sheet.getByTestId("approve"));
    await act(async () => { fireEvent.press(await screen.findByTestId("confirm-decision")); });
    expect(await screen.findByText(`Feedback #${pending.fb.id} approved.`, {}, { timeout: 30000 })).toBeTruthy();

    // The submitter sees the decision through the API (the app has no "My feedback" screen any more).
    as(accts.u);
    const decided = (await feedbackApi.mine({ limit: 50 })).find((f) => f.id === pending.fb.id)!;
    expect(decided).toMatchObject({ status: "approved", review_notes: "Checked via mobile" });
  });
});

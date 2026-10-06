/// <reference types="node" />
/**
 * Live integration against a REAL running FastAPI backend (skipped unless LIVE_API_URL is set).
 * Real AuthProvider -> real services/api + services/auth -> HTTP -> backend. Only the device keystore
 * is replaced by an in-memory map (Jest has no Android Keystore).
 *
 *   LIVE_API_URL=http://127.0.0.1:8765 LIVE_JWT_SECRET=<that server's SECRET_KEY> npx jest live-auth
 *
 * Use a throwaway server/database: this registers users. LIVE_JWT_SECRET (optional) lets the expiry
 * tests mint genuinely expired tokens; it is a test-server secret and never part of the app.
 */
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { createHmac } from "crypto";
import type { ReactNode } from "react";

import { AuthProvider, SESSION_EXPIRED, useAuth } from "@/hooks/useAuth";
import { ApiError, fieldErrors, request, userMessage } from "@/services/api";
import { authApi } from "@/services/auth";
import type { Transaction, User } from "@/types/api";
import { assertIsolatedServer } from "@/test-utils/liveEnv";
import { installNodeFetch } from "@/test-utils/nodeFetch";
import { registerInput } from "@/test-utils/registerInput";

const API = process.env.LIVE_API_URL;
const SECRET = process.env.LIVE_JWT_SECRET;
const live = API ? describe : describe.skip;
const withSecret = API && SECRET ? test : test.skip;

jest.mock("@/services/config", () => ({
  config: { apiUrl: process.env.LIVE_API_URL ?? "", error: null, isDev: true, requestTimeoutMs: 15000 },
}));
const mockKeystore = new Map<string, string>();
jest.mock("expo-secure-store", () => ({
  getItemAsync: async (k: string) => mockKeystore.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => { mockKeystore.set(k, v); },
  deleteItemAsync: async (k: string) => { mockKeystore.delete(k); },
}));
const storedToken = () => mockKeystore.get("finmonitor.access_token") ?? null;

jest.setTimeout(60_000);

beforeAll(installNodeFetch);
beforeAll(assertIsolatedServer); // user models must go to the server's temp USER_MODELS_DIR

const run = Date.now().toString(36);
const alice = { name: "Alice Live", email: `alice.${run}@example.com`, password: "alice-password-1" };
const bob = { name: "Bob Live", email: `bob.${run}@example.com`, password: "bob-password-1" };

const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;
async function launch() {
  const hook = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(hook.result.current.isLoading).toBe(false), { timeout: 15000 });
  return hook;
}

/** HS256 JWT with the backend's required claims (sub, type, iat, exp), signed with the test server's key. */
function mintToken(userId: number, expSecondsFromNow: number, key = SECRET!): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: String(userId), type: "access", iat: now - 120, exp: now + expSecondsFromNow })}`;
  return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
}

live("live backend: authentication", () => {
  let aliceUser: User;
  let bobUser: User;

  beforeEach(() => mockKeystore.clear());

  test("register -> automatic real login -> authenticated; token stored; /me is that user", async () => {
    const { result, unmount } = await launch();
    expect(result.current.status).toBe("signedOut");
    await act(() => result.current.register(registerInput(alice)));
    expect(result.current.status).toBe("signedIn");
    expect(result.current.user).toMatchObject({ name: alice.name, email: alice.email, role: "user" });
    aliceUser = result.current.user!;
    expect(storedToken()).toBe(result.current.token);
    expect(storedToken()!.split(".")).toHaveLength(3); // a real JWT from the server
    unmount();
  });

  test("duplicate registration is rejected with a readable 409", async () => {
    const err = await authApi.register(registerInput(alice)).catch((e) => e);
    expect(err).toMatchObject({ status: 409, code: "conflict" });
    expect(userMessage(err)).toBe("An account with this email already exists");
  });

  test("server validation errors map to fields", async () => {
    const err = await authApi.register({ ...registerInput({ name: "X", email: "not-an-email", password: "short" }), username: "x" }).catch((e) => e);
    expect(err).toMatchObject({ status: 422, code: "validation_error" });
    expect(Object.keys(fieldErrors(err)!).sort()).toEqual(["email", "password", "username"]);
  });

  test("wrong password: 401 'Invalid email or password', nothing stored, still signed out", async () => {
    const { result, unmount } = await launch();
    let err: unknown;
    await act(async () => { await result.current.signIn(alice.email, "wrong-password").catch((e) => { err = e; }); });
    expect(err).toBeInstanceOf(ApiError);
    expect(userMessage(err)).toBe("Invalid email or password");
    expect(result.current.status).toBe("signedOut");
    expect(storedToken()).toBeNull();
    unmount();
  });

  test("login -> stored token restores the session on the next launch -> logout clears it", async () => {
    const first = await launch();
    await act(() => first.result.current.signIn(alice.email.toUpperCase(), alice.password)); // server lowercases
    expect(first.result.current.user?.id).toBe(aliceUser.id);
    const token = storedToken();
    first.unmount();

    const second = await launch(); // app relaunch: token read from the mockKeystore, validated with /me
    expect(second.result.current).toMatchObject({ status: "signedIn", token });
    expect(second.result.current.user?.id).toBe(aliceUser.id);

    await act(() => second.result.current.signOut());
    expect(second.result.current).toMatchObject({ status: "signedOut", user: null, token: null });
    expect(storedToken()).toBeNull();
    second.unmount();

    const third = await launch();
    expect(third.result.current.status).toBe("signedOut");
    third.unmount();
  });

  test("garbage / forged stored token: server 401 -> token removed -> signed out with notice", async () => {
    mockKeystore.set("finmonitor.access_token", "not.a.jwt");
    const a = await launch();
    expect(a.result.current).toMatchObject({ status: "signedOut", notice: SESSION_EXPIRED });
    expect(storedToken()).toBeNull();
    a.unmount();
  });

  withSecret("expired stored token (correctly signed): 401 on launch -> cleared, signed out", async () => {
    mockKeystore.set("finmonitor.access_token", mintToken(aliceUser.id, -60));
    const a = await launch();
    expect(a.result.current).toMatchObject({ status: "signedOut", notice: SESSION_EXPIRED });
    expect(storedToken()).toBeNull();
    a.unmount();
  });

  withSecret("token expires mid-session: the next API call gets 401 -> session cleared", async () => {
    mockKeystore.set("finmonitor.access_token", mintToken(aliceUser.id, 3));
    const a = await launch();
    expect(a.result.current.status).toBe("signedIn"); // still valid at launch
    await new Promise((r) => setTimeout(r, 4500));
    await act(async () => { await request("GET", "/api/transactions").catch(() => {}); });
    expect(a.result.current).toMatchObject({ status: "signedOut", user: null, notice: SESSION_EXPIRED });
    expect(storedToken()).toBeNull();
    a.unmount();
  });

  test("two users: identity and data never cross", async () => {
    const { result, unmount } = await launch();
    await act(() => result.current.register(registerInput(bob)));
    bobUser = result.current.user!;
    expect(bobUser.id).not.toBe(aliceUser.id);
    const bobToken = result.current.token;
    // Bob creates a transaction. Ownership comes from the JWT; the client sends no user id.
    const tx = await request<Transaction>("POST", "/api/transactions", { body: {
      date: "2026-09-15", description: `bob-private-${run}`, amount: 12.5,
      transaction_type: "expense", category: "Food", payment_method: "cash",
    } });
    expect(tx.user_id).toBe(bobUser.id);
    await act(() => result.current.signOut());

    await act(() => result.current.signIn(alice.email, alice.password));
    expect(result.current.user).toMatchObject({ id: aliceUser.id, email: alice.email });
    expect(result.current.token).not.toBe(bobToken);
    expect(storedToken()).toBe(result.current.token);
    expect((await authApi.me()).id).toBe(aliceUser.id);
    const aliceTx = await request<Transaction[]>("GET", "/api/transactions");
    expect(aliceTx.some((t) => t.description === `bob-private-${run}`)).toBe(false);
    const peek = await request("GET", `/api/transactions/${tx.id}`).catch((e) => e);
    expect(peek).toMatchObject({ status: 404 }); // Alice can't even see that Bob's row exists
    // Sending someone else's user_id in a body is ignored: the server derives ownership from the token.
    const mine = await request<Transaction>("POST", "/api/transactions", { body: {
      date: "2026-09-16", description: `alice-${run}`, amount: 1, transaction_type: "expense",
      category: "Food", payment_method: "cash", user_id: bobUser.id,
    } });
    expect(mine.user_id).toBe(aliceUser.id);
    await act(() => result.current.signOut());

    await act(() => result.current.signIn(bob.email, bob.password));
    expect(result.current.user?.id).toBe(bobUser.id);
    const bobTx = await request<Transaction[]>("GET", "/api/transactions");
    expect(bobTx.map((t) => t.description)).toEqual([`bob-private-${run}`]);
    unmount();
  });
});

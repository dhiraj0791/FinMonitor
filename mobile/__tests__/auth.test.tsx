import { act, renderHook, waitFor } from "@testing-library/react-native";
import type { ReactNode } from "react";

import { AuthProvider, SESSION_EXPIRED, useAuth } from "@/hooks/useAuth";
import { ApiError, request } from "@/services/api";

// Keystore + auth endpoints are mocked; the real API client (services/api) is used for 401 handling.
const store = { token: null as string | null };
const mockAuth = { login: jest.fn(), register: jest.fn(), me: jest.fn() };
jest.mock("@/services/auth", () => ({
  tokenStore: {
    get: jest.fn(async () => store.token),
    set: jest.fn(async (t: string) => { store.token = t; }),
    clear: jest.fn(async () => { store.token = null; }),
  },
  authApi: {
    login: (...a: unknown[]) => mockAuth.login(...a),
    register: (...a: unknown[]) => mockAuth.register(...a),
    me: (...a: unknown[]) => mockAuth.me(...a),
  },
}));
jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000 },
}));

const alice = { id: 1, name: "Alice", email: "alice@example.com", role: "user", created_at: "2026-01-01T00:00:00" };
const bob = { ...alice, id: 2, name: "Bob", email: "bob@example.com" };
const unauthorized = () => new ApiError(401, "unauthorized", "Invalid or expired token");

const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider>{children}</AuthProvider>;
async function start() {
  const hook = renderHook(() => useAuth(), { wrapper });
  await waitFor(() => expect(hook.result.current.isLoading).toBe(false));
  return hook.result;
}

beforeEach(() => {
  store.token = null;
  Object.values(mockAuth).forEach((m) => m.mockReset());
  globalThis.fetch = jest.fn();
});

describe("startup", () => {
  test("no stored token -> signed out without calling the server", async () => {
    const auth = await start();
    expect(auth.current.status).toBe("signedOut");
    expect(mockAuth.me).not.toHaveBeenCalled();
  });

  test("stored token is validated with /me before it counts as a session", async () => {
    store.token = "stored";
    mockAuth.me.mockResolvedValue(alice);
    const auth = await start();
    expect(auth.current).toMatchObject({ status: "signedIn", isAuthenticated: true, user: alice, token: "stored" });
  });

  test("stored token rejected with 401 -> removed, signed out, expiry notice", async () => {
    store.token = "expired";
    mockAuth.me.mockRejectedValue(unauthorized());
    const auth = await start();
    expect(auth.current).toMatchObject({ status: "signedOut", user: null, token: null, notice: SESSION_EXPIRED });
    expect(store.token).toBeNull();
  });

  test("server unreachable -> token kept, retry offered, retry restores the session", async () => {
    store.token = "maybe-valid";
    mockAuth.me.mockRejectedValueOnce(new ApiError(0, "network_error", "offline"));
    const auth = await start();
    expect(auth.current.status).toBe("unreachable");
    expect(store.token).toBe("maybe-valid");

    mockAuth.me.mockResolvedValue(alice);
    await act(() => auth.current.retry());
    expect(auth.current.status).toBe("signedIn");
  });
});

describe("signIn", () => {
  test("success: login -> /me -> token stored -> signed in", async () => {
    mockAuth.login.mockResolvedValue("jwt-a");
    mockAuth.me.mockResolvedValue(alice);
    const auth = await start();
    await act(() => auth.current.signIn("  alice@example.com ", "pw"));
    expect(mockAuth.login).toHaveBeenCalledWith({ email: "alice@example.com", password: "pw" });
    expect(store.token).toBe("jwt-a");
    expect(auth.current).toMatchObject({ status: "signedIn", user: alice });
  });

  test("invalid credentials: error surfaces, nothing stored", async () => {
    mockAuth.login.mockRejectedValue(new ApiError(401, "unauthorized", "Invalid email or password"));
    const auth = await start();
    await expect(act(() => auth.current.signIn("a@b.co", "wrong"))).rejects.toThrow("Invalid email or password");
    expect(store.token).toBeNull();
    expect(auth.current.status).toBe("signedOut");
  });
});

describe("register", () => {
  test("success: register, then a real login with the same credentials", async () => {
    mockAuth.register.mockResolvedValue(alice);
    mockAuth.login.mockResolvedValue("jwt-a");
    mockAuth.me.mockResolvedValue(alice);
    const auth = await start();
    await act(() => auth.current.register({ first_name: " Alice ", last_name: "Rao", email: "alice@example.com", username: "alice_r", password: "password1", verification_token: "tok" }));
    expect(mockAuth.register).toHaveBeenCalledWith({ first_name: "Alice", last_name: "Rao", email: "alice@example.com", username: "alice_r", password: "password1", verification_token: "tok" });
    expect(mockAuth.login).toHaveBeenCalledWith({ email: "alice@example.com", password: "password1" });
    expect(auth.current.status).toBe("signedIn");
  });

  test("duplicate email: 409 surfaces and no login is attempted", async () => {
    mockAuth.register.mockRejectedValue(new ApiError(409, "conflict", "An account with this email already exists"));
    const auth = await start();
    await expect(act(() => auth.current.register({ first_name: "A", last_name: "B", email: "a@b.co", username: "a_b", password: "password1", verification_token: "tok" }))).rejects.toThrow("already exists");
    expect(mockAuth.login).not.toHaveBeenCalled();
  });

  test("account created but follow-up login fails: says so", async () => {
    mockAuth.register.mockResolvedValue(alice);
    mockAuth.login.mockRejectedValue(new ApiError(429, "rate_limited", "Too many requests. Please wait and try again."));
    const auth = await start();
    await expect(act(() => auth.current.register({ first_name: "A", last_name: "B", email: "a@b.co", username: "a_b", password: "password1", verification_token: "tok" })))
      .rejects.toMatchObject({ code: "registered_not_signed_in" });
    expect(auth.current.status).toBe("signedOut");
  });
});

describe("session end", () => {
  async function signedInAs(user: typeof alice, token: string) {
    mockAuth.login.mockResolvedValue(token);
    mockAuth.me.mockResolvedValue(user);
    const auth = await start();
    await act(() => auth.current.signIn(user.email, "pw"));
    return auth;
  }

  test("signOut clears token and user", async () => {
    const auth = await signedInAs(alice, "jwt-a");
    await act(() => auth.current.signOut());
    expect(auth.current).toMatchObject({ status: "signedOut", user: null, token: null, notice: null });
    expect(store.token).toBeNull();
  });

  test("any API 401 for the current token ends the session once, with a notice", async () => {
    const auth = await signedInAs(alice, "jwt-a");
    (globalThis.fetch as jest.Mock).mockResolvedValue({ ok: false, status: 401, json: async () => ({ error: { code: "unauthorized", message: "x" } }) });
    await act(async () => { await request("GET", "/api/transactions").catch(() => {}); });
    const [, init] = (globalThis.fetch as jest.Mock).mock.calls[0];
    expect(init.headers.Authorization).toBe("Bearer jwt-a");
    expect(auth.current).toMatchObject({ status: "signedOut", user: null, notice: SESSION_EXPIRED });
    expect(store.token).toBeNull();
  });

  test("a late 401 for a previous user's token does not sign out the new user", async () => {
    const auth = await signedInAs(alice, "jwt-a");
    let reply!: (v: unknown) => void;
    (globalThis.fetch as jest.Mock).mockReturnValue(new Promise((r) => { reply = r; }));
    const inFlight = request("GET", "/api/transactions").catch(() => {}); // sent with Alice's token

    await act(() => auth.current.signOut());
    mockAuth.login.mockResolvedValue("jwt-b");
    mockAuth.me.mockResolvedValue(bob);
    await act(() => auth.current.signIn(bob.email, "pw"));

    await act(async () => { reply({ ok: false, status: 401, json: async () => ({}) }); await inFlight; });
    expect(auth.current).toMatchObject({ status: "signedIn", user: bob, token: "jwt-b" });
    expect(store.token).toBe("jwt-b");
  });
});

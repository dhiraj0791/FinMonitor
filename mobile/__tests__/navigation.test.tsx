import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";

import { ApiError } from "@/services/api";

// Keystore and auth endpoints are mocked; screens, hook, router guards and validation are real.
const store = { token: null as string | null, hang: false };
const mockAuth = { login: jest.fn(), register: jest.fn(), me: jest.fn() };
jest.mock("@/services/auth", () => ({
  tokenStore: {
    get: () => (store.hang ? new Promise(() => {}) : Promise.resolve(store.token)),
    set: async (t: string) => { store.token = t; },
    clear: async () => { store.token = null; },
  },
  authApi: {
    login: (...a: unknown[]) => mockAuth.login(...a),
    register: (...a: unknown[]) => mockAuth.register(...a),
    me: (...a: unknown[]) => mockAuth.me(...a),
  },
}));

const alice = { id: 1, name: "Alice Tester", email: "alice@example.com", role: "user", created_at: "2026-01-01T00:00:00" };

beforeEach(() => {
  Object.assign(store, { token: null, hang: false });
  Object.values(mockAuth).forEach((m) => m.mockReset());
});

const open = (initialUrl = "/") => renderRouter("./app", { initialUrl });
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const press = (text: string) => fireEvent.press(screen.getByText(text));

test("shows the loading state while the stored session is checked", async () => {
  store.hang = true;
  open();
  expect(await screen.findByText("Loading...")).toBeTruthy();
});

describe("signed out", () => {
  test.each(["/", "/home", "/transactions", "/budgets", "/more"])("deep link %s lands on /login", async (url) => {
    const app = open(url);
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
    expect(screen.queryByText("Financial dashboard will be implemented in Phase 3.")).toBeNull();
  });

  test("no preview/bypass path exists", async () => {
    open();
    await screen.findByText("Welcome back");
    expect(screen.queryByText(/preview/i)).toBeNull();
  });

  test("login <-> register navigation", async () => {
    const app = open();
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
    press("Create an account");
    await waitFor(() => expect(app.getPathname()).toBe("/register"));
    press("Sign in");
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
  });
});

describe("signed in", () => {
  beforeEach(() => {
    store.token = "stored";
    mockAuth.me.mockResolvedValue(alice);
  });

  test("a valid stored token opens the tabs", async () => {
    const app = open();
    await waitFor(() => expect(app.getPathname()).toBe("/home"));
  });

  test.each(["/login", "/register"])("auth route %s is unreachable and redirects home", async (url) => {
    const app = open(url);
    await waitFor(() => expect(app.getPathname()).toBe("/home"));
    expect(screen.queryByText("Welcome back")).toBeNull();
  });

  test("tabs are reachable, More shows the server's user, sign out returns to login", async () => {
    const app = open("/more");
    await waitFor(() => expect(app.getPathname()).toBe("/more"));
    expect(screen.getByTestId("profile-name")).toHaveTextContent("Alice Tester");
    expect(screen.getByTestId("profile-email")).toHaveTextContent("alice@example.com");
    for (const [tab, path] of [["Transactions", "/transactions"], ["Budgets", "/budgets"], ["Home", "/home"]] as const) {
      fireEvent.press(screen.getByRole("button", { name: new RegExp(tab) }));
      await waitFor(() => expect(app.getPathname()).toBe(path));
    }
    fireEvent.press(screen.getByRole("button", { name: /More/ }));
    press("Sign out");
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
    expect(store.token).toBeNull();
    expect(screen.queryByText(/expired/)).toBeNull(); // a deliberate sign-out is not an expiry
  });
});

test("an expired stored token returns to login with an explanation", async () => {
  store.token = "expired";
  mockAuth.me.mockRejectedValue(new ApiError(401, "unauthorized", "Invalid or expired token"));
  const app = open("/home");
  await waitFor(() => expect(app.getPathname()).toBe("/login"));
  expect(screen.getByText("Your session has expired. Please sign in again.")).toBeTruthy();
  expect(store.token).toBeNull();
});

test("server unreachable at startup offers retry instead of discarding the session", async () => {
  store.token = "stored";
  mockAuth.me.mockRejectedValueOnce(new ApiError(0, "network_error", "x")).mockResolvedValue(alice);
  const app = open();
  await screen.findByText(/Couldn't restore your session/);
  press("Try Again");
  await waitFor(() => expect(app.getPathname()).toBe("/home"));
});

describe("startup failure modes always end on a usable screen", () => {
  test("unreadable secure storage -> login (never stuck on Loading)", async () => {
    jest.spyOn(jest.requireMock("@/services/auth").tokenStore, "get").mockRejectedValueOnce(new Error("keystore unavailable"));
    const app = open("/home");
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
  });

  test("bad EXPO_PUBLIC_API_URL -> the configuration problem is shown, with retry and sign out", async () => {
    store.token = "stored";
    mockAuth.me.mockRejectedValue(new ApiError(0, "config_error", "EXPO_PUBLIC_API_URL is not set. Copy .env.example to .env and set it."));
    open();
    expect(await screen.findByText(/Couldn't restore your session\. EXPO_PUBLIC_API_URL is not set/)).toBeTruthy();
    expect(screen.getByText("Try Again")).toBeTruthy();
    press("Sign out");
    await waitFor(() => expect(store.token).toBeNull());
  });

  test("server 5xx at startup is treated like offline (token kept)", async () => {
    store.token = "stored";
    mockAuth.me.mockRejectedValue(new ApiError(503, "service_unavailable", "x"));
    open();
    expect(await screen.findByText(/The server is unavailable right now/)).toBeTruthy();
    expect(store.token).toBe("stored");
  });

  test("malformed /me answer -> token discarded, back to login", async () => {
    store.token = "stored";
    mockAuth.me.mockRejectedValue(new ApiError(200, "bad_response", "Unexpected response from the server."));
    const app = open("/home");
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
    expect(store.token).toBeNull();
  });
});

describe("login form", () => {
  test("submit is disabled until both fields are filled", async () => {
    open();
    await screen.findByText("Welcome back");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
    type("Email or username", "alice@example.com");
    type("Password", "pw");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  test("a username works as well as an email (the server decides which account it is)", async () => {
    mockAuth.login.mockReturnValue(new Promise(() => {}));
    open();
    await screen.findByText("Welcome back");
    type("Email or username", "alice_r");
    type("Password", "pw");
    await act(async () => { press("Sign in"); });
    expect(mockAuth.login).toHaveBeenCalledWith({ email: "alice_r", password: "pw" });
  });

  test("wrong password shows the server's message and stays on login", async () => {
    mockAuth.login.mockRejectedValue(new ApiError(401, "unauthorized", "Invalid email or password"));
    const app = open();
    await screen.findByText("Welcome back");
    type("Email or username", "alice@example.com");
    type("Password", "wrong-password");
    press("Sign in");
    expect(await screen.findByText("Invalid email or password")).toBeTruthy();
    expect(app.getPathname()).toBe("/login");
    expect(store.token).toBeNull();
  });

  test("network failure shows a readable message", async () => {
    mockAuth.login.mockRejectedValue(new ApiError(0, "network_error", "Can't reach the server. Check your connection and try again."));
    open();
    await screen.findByText("Welcome back");
    type("Email or username", "alice@example.com");
    type("Password", "pw");
    press("Sign in");
    expect(await screen.findByText("Can't reach the server. Check your connection and try again.")).toBeTruthy();
  });

  test("double tap on Sign in sends one login", async () => {
    mockAuth.login.mockReturnValue(new Promise(() => {})); // still in flight
    open();
    await screen.findByText("Welcome back");
    type("Email or username", "alice@example.com");
    type("Password", "pw");
    await act(async () => { press("Sign in"); press("Sign in"); });
    expect(mockAuth.login).toHaveBeenCalledTimes(1);
  });

  test("valid credentials sign in and open the tabs", async () => {
    mockAuth.login.mockResolvedValue("jwt-a");
    mockAuth.me.mockResolvedValue(alice);
    const app = open();
    await screen.findByText("Welcome back");
    type("Email or username", "alice@example.com");
    type("Password", "correct-password");
    await act(async () => { press("Sign in"); });
    await waitFor(() => expect(app.getPathname()).toBe("/home"));
    expect(store.token).toBe("jwt-a");
  });
});

// Registration (two steps, emailed code) has its own file: register.test.tsx

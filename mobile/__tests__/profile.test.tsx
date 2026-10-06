import { act, fireEvent, renderRouter, screen, waitFor, within } from "expo-router/testing-library";
import { Share } from "react-native";

import type { BudgetCategoryStatus } from "@/types/api";
import { thisMonth } from "@/utils/format";

// Real Profile / Notifications / More screens -> real authApi + services/finance -> services/api.
// Mocked: fetch, the token store, the document picker and expo-file-system's File.
const API = "https://api.example.test";
jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));
const store = { token: "jwt-alice" as string | null };
jest.mock("@/services/auth", () => {
  const actual = jest.requireActual("@/services/auth");
  return {
    ...actual,
    tokenStore: { get: async () => store.token, set: async (t: string) => { store.token = t; }, clear: async () => { store.token = null; } },
  };
});
const mockPick = jest.fn();
jest.mock("expo-document-picker", () => ({ getDocumentAsync: (...a: unknown[]) => mockPick(...a) }));
const mockDeleted: string[] = [];
jest.mock("expo-file-system", () => ({
  File: class MockFile { uri: string; constructor(uri: string) { this.uri = uri; } get exists() { return true; } delete() { mockDeleted.push(this.uri); } },
  Paths: { cache: { uri: "file:///data/app/cache/" } },
}));

const now = thisMonth();
let me: Record<string, unknown>;
let routes: Record<string, (body: any, url: string) => { status: number; body?: unknown; text?: string } | Promise<{ status: number; body?: unknown; text?: string }>>;
const fetchMock = jest.fn();
const sent = (method: string, path: string) => fetchMock.mock.calls.filter(([u, i]) => i.method === method && String(u).replace(API, "").split("?")[0] === path);
const lastBody = (method: string, path: string) => JSON.parse(sent(method, path).at(-1)![1].body);
const cat = (id: number, category: string, budget: number, spent: number, status: string): BudgetCategoryStatus => ({
  budget_id: id, category: category as BudgetCategoryStatus["category"], budget, spent, remaining: budget - spent, variance: spent - budget,
  utilization_percentage: (spent / budget) * 100, status: status as BudgetCategoryStatus["status"],
  predicted: null, forecast_variance: null, forecast_status: "no_forecast", forecast_model_version: null,
});
const budgetStatus = (categories: BudgetCategoryStatus[]) => ({
  year: now.year, month: now.month, period_status: "in_progress", as_of: "", thresholds: { warning: 75, near_limit: 90, exceeded: 100 },
  categories, totals: null,
});

beforeEach(() => {
  store.token = "jwt-alice";
  mockDeleted.length = 0;
  mockPick.mockReset();
  me = { id: 1, name: "Asha", email: "asha@example.com", role: "user", created_at: "2026-01-01T00:00:00", has_avatar: false };
  routes = {
    "GET /api/auth/me": () => ({ status: 200, body: me }),
    "PUT /api/auth/me": (b) => { me = { ...me, name: b.name }; return { status: 200, body: me }; },
    "POST /api/auth/email/start": () => ({ status: 200, body: { expires_in_seconds: 600, resend_in_seconds: 60 } }),
    "PUT /api/auth/email": (b) => { me = { ...me, email: b.new_email }; return { status: 200, body: me }; },
    "POST /api/auth/change-password": () => ({ status: 204 }),
    "POST /api/auth/delete-account": () => ({ status: 204 }),
    "PUT /api/auth/avatar": () => { me = { ...me, has_avatar: true }; return { status: 200, body: me }; },
    "DELETE /api/auth/avatar": () => { me = { ...me, has_avatar: false }; return { status: 204 }; },
    "GET /api/budgets/status": () => ({ status: 200, body: budgetStatus([cat(1, "Food", 5000, 4200, "warning"), cat(2, "Rent", 7000, 7600, "exceeded")]) }),
    "GET /api/analytics/overview": () => ({ status: 500, body: {} }),
    "GET /api/transactions/export": () => ({ status: 200, text: "date,description,amount,category,type,payment_method\r\n" }),
    "GET /api/budgets/export": () => ({ status: 200, text: "year,month,category,amount\r\n" }),
  };
  fetchMock.mockReset().mockImplementation(async (url: string, init: { method?: string; body?: unknown }) => {
    const method = init?.method ?? "GET";
    const path = String(url).replace(API, "").split("?")[0];
    const r = await (routes[`${method} ${path}`]?.(typeof init?.body === "string" ? JSON.parse(init.body) : init?.body, String(url))
      ?? { status: 404, body: { error: { code: "not_found", message: "Not found" } } });
    return {
      ok: r.status < 400, status: r.status, headers: new Headers(),
      json: async () => (r.body === undefined ? Promise.reject(new SyntaxError()) : structuredClone(r.body)),
      text: async () => r.text ?? "",
    };
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const open = (url: string) => renderRouter("./app", { initialUrl: url });
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const profileReady = () => screen.findByTestId("save-name", {}, { timeout: 5000 });   // the screen has loaded

describe("notifications", () => {
  test("More shows the number of categories over budget; the screen lists them with the server's amounts", async () => {
    const app = open("/more");
    expect(await screen.findByTestId("open-notifications-badge")).toHaveTextContent("1");
    fireEvent.press(screen.getByTestId("open-notifications"));
    await waitFor(() => expect(app.getPathname()).toBe("/notifications"));
    const n = within(await screen.findByTestId("notification-Rent"));
    expect(n.getByText("Rent budget exceeded")).toBeTruthy();
    expect(n.getByText(/Spent ₹7,600\.00 of ₹7,000\.00 \(109% used\), over by ₹600\.00\./)).toBeTruthy();
    expect(screen.queryByTestId("notification-Food")).toBeNull();      // within budget: not a notification
  });

  test("nothing over budget: no badge, and a clear message", async () => {
    routes["GET /api/budgets/status"] = () => ({ status: 200, body: budgetStatus([cat(1, "Food", 5000, 100, "normal")]) });
    open("/more");
    await screen.findByTestId("open-notifications");
    expect(screen.queryByTestId("open-notifications-badge")).toBeNull();
    fireEvent.press(screen.getByTestId("open-notifications"));
    expect(await screen.findByText("Every category is within its budget this month.")).toBeTruthy();
  });
});

describe("profile", () => {
  test("opened from More (photo placeholder shows the initial)", async () => {
    const app = open("/more");
    fireEvent.press(await screen.findByTestId("open-profile"));
    await waitFor(() => expect(app.getPathname()).toBe("/profile"));
    expect(await screen.findByTestId("avatar-initial")).toBeTruthy();
  });

  test("rename sends the new name and refreshes the user", async () => {
    open("/profile");
    await profileReady();
    const field = screen.getByLabelText("Name");
    fireEvent.changeText(field, "  Asha K  ");
    await act(async () => { fireEvent.press(screen.getByTestId("save-name")); });
    await waitFor(() => expect(lastBody("PUT", "/api/auth/me")).toEqual({ name: "Asha K" }));
    expect(await screen.findByText("Name updated.")).toBeTruthy();
  });

  test("change email: the password is asked in a popup first; a wrong one changes nothing", async () => {
    routes["POST /api/auth/email/start"] = () => ({ status: 403, body: { error: { code: "forbidden", message: "Password is incorrect" } } });
    open("/profile");
    await profileReady();
    type("New email", "new@example.com");
    fireEvent.press(screen.getByTestId("change-email"));
    expect(await screen.findByText("Confirm your password")).toBeTruthy();
    expect(sent("POST", "/api/auth/email/start")).toHaveLength(0);       // nothing is sent before the password
    fireEvent.changeText(within(screen.getByTestId("confirm-dialog")).getByLabelText("Password"), "wrong");
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-action")); });
    expect(await screen.findByText("Password is incorrect")).toBeTruthy();
    expect(screen.getByText("Confirm your password")).toBeTruthy();       // the popup stays open
    expect(lastBody("POST", "/api/auth/email/start")).toEqual({ new_email: "new@example.com", password: "wrong" });
    expect(sent("PUT", "/api/auth/email")).toHaveLength(0);
  });

  test("change email: the right password sends a code to the new address; the code completes it", async () => {
    open("/profile");
    await profileReady();
    type("New email", "new@example.com");
    fireEvent.press(screen.getByTestId("change-email"));
    fireEvent.changeText(within(await screen.findByTestId("confirm-dialog")).getByLabelText("Password"), "s3cret-pass");
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-action")); });
    expect(await screen.findByText("Verify your new email")).toBeTruthy();
    expect(sent("PUT", "/api/auth/email")).toHaveLength(0);              // not changed before the code
    fireEvent.changeText(screen.getByTestId("email-code"), "123456");
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-action")); });
    expect(lastBody("PUT", "/api/auth/email")).toEqual({ new_email: "new@example.com", password: "s3cret-pass", code: "123456" });
    expect(await screen.findByText("Email updated.")).toBeTruthy();
    expect(screen.getByText("new@example.com")).toBeTruthy();
  });

  test("change password: a mismatched confirmation sends nothing; a match sends current + new", async () => {
    open("/profile");
    await profileReady();
    type("Current password", "s3cret-pass");
    type("New password", "NewPassword456!");
    type("Confirm new password", "different");
    await act(async () => { fireEvent.press(screen.getByTestId("change-password")); });
    expect(await screen.findByText("The new password and the confirmation do not match.")).toBeTruthy();
    expect(sent("POST", "/api/auth/change-password")).toHaveLength(0);
    type("Confirm new password", "NewPassword456!");
    await act(async () => { fireEvent.press(screen.getByTestId("change-password")); });
    expect(await screen.findByText("Your password has been changed.")).toBeTruthy();
    expect(lastBody("POST", "/api/auth/change-password")).toEqual({ current_password: "s3cret-pass", new_password: "NewPassword456!" });
  });

  test("photo: picks an image, uploads it as multipart 'file', then refreshes the user and drops the temp copy", async () => {
    mockPick.mockResolvedValue({ canceled: false, assets: [{ name: "me.png", size: 2048, uri: "file:///data/app/cache/DocumentPicker/me.png", mimeType: "image/png" }] });
    open("/profile");
    await profileReady();
    await act(async () => { fireEvent.press(await screen.findByTestId("upload-photo")); });
    expect(await screen.findByText("Photo updated.")).toBeTruthy();
    expect(sent("PUT", "/api/auth/avatar")).toHaveLength(1);
    expect(mockPick.mock.calls[0][0].type).toEqual(["image/png", "image/jpeg", "image/webp"]);
    expect(mockDeleted).toContain("file:///data/app/cache/DocumentPicker/me.png");
    expect(await screen.findByTestId("avatar-photo")).toBeTruthy();
  });

  test("photo over 10 MB is refused before any upload", async () => {
    mockPick.mockResolvedValue({ canceled: false, assets: [{ name: "big.png", size: 11 * 1024 * 1024, uri: "file:///data/app/cache/DocumentPicker/big.png", mimeType: "image/png" }] });
    open("/profile");
    await profileReady();
    await act(async () => { fireEvent.press(await screen.findByTestId("upload-photo")); });
    expect(await screen.findByText("Something went wrong. Please try again.")).toBeTruthy();   // never shows internals
    expect(sent("PUT", "/api/auth/avatar")).toHaveLength(0);
    expect(mockDeleted).toContain("file:///data/app/cache/DocumentPicker/big.png");
  });

  test("your data: shares the CSV text through the system share sheet", async () => {
    const share = jest.spyOn(Share, "share").mockResolvedValue({ action: "sharedAction" } as never);
    open("/profile");
    await profileReady();
    await act(async () => { fireEvent.press(await screen.findByTestId("export-transactions")); });
    await waitFor(() => expect(share).toHaveBeenCalled());
    expect(share.mock.calls[0][0]).toMatchObject({ title: "transactions.csv", message: expect.stringContaining("date,description,amount") });
    share.mockRestore();
  });

  test("delete account: needs the password in a popup, then signs out to the login screen", async () => {
    const app = open("/profile");
    await profileReady();
    fireEvent.press(await screen.findByTestId("delete-account"));
    expect(await screen.findByText("Delete your account?")).toBeTruthy();
    expect(sent("POST", "/api/auth/delete-account")).toHaveLength(0);
    fireEvent.changeText(screen.getByTestId("delete-password"), "s3cret-pass");
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-action")); fireEvent.press(screen.getByTestId("confirm-action")); });
    await waitFor(() => expect(app.getPathname()).toBe("/login"));
    expect(sent("POST", "/api/auth/delete-account")).toHaveLength(1);       // a double tap sends one request
    expect(lastBody("POST", "/api/auth/delete-account")).toEqual({ password: "s3cret-pass" });
    expect(store.token).toBeNull();                                         // the session is gone
  });

  test("delete account with a wrong password: error in the popup, still signed in", async () => {
    routes["POST /api/auth/delete-account"] = () => ({ status: 403, body: { error: { code: "forbidden", message: "Password is incorrect" } } });
    const app = open("/profile");
    await profileReady();
    fireEvent.press(await screen.findByTestId("delete-account"));
    fireEvent.changeText(await screen.findByTestId("delete-password"), "nope");
    await act(async () => { fireEvent.press(screen.getByTestId("confirm-action")); });
    expect(await screen.findByText("Password is incorrect")).toBeTruthy();
    expect(app.getPathname()).toBe("/profile");
    expect(store.token).toBe("jwt-alice");
  });
});

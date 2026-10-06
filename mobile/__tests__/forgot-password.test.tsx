import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";

import { ApiError } from "@/services/api";

// The real forgot-password screen. Mocked: the auth endpoints and the token store.
const mockAuth = { forgotStart: jest.fn(), forgotVerify: jest.fn(), forgotReset: jest.fn(), login: jest.fn(), me: jest.fn() };
jest.mock("@/services/auth", () => ({
  tokenStore: { get: async () => null, set: async () => {}, clear: async () => {} },
  authApi: {
    forgotStart: (...a: unknown[]) => mockAuth.forgotStart(...a),
    forgotVerify: (...a: unknown[]) => mockAuth.forgotVerify(...a),
    forgotReset: (...a: unknown[]) => mockAuth.forgotReset(...a),
    login: (...a: unknown[]) => mockAuth.login(...a),
    me: (...a: unknown[]) => mockAuth.me(...a),
  },
}));
jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));

beforeEach(() => {
  Object.values(mockAuth).forEach((m) => m.mockReset());
  mockAuth.forgotStart.mockResolvedValue({ expires_in_seconds: 600, resend_in_seconds: 60 });
  mockAuth.forgotVerify.mockResolvedValue("reset-proof");
  mockAuth.forgotReset.mockResolvedValue(undefined);
});

const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const press = (id: string) => act(async () => { fireEvent.press(screen.getByTestId(id)); });

test("login links to forgot password; email -> code -> new password -> back to sign in", async () => {
  renderRouter("./app", { initialUrl: "/login" });
  await screen.findByTestId("forgot-password", {}, { timeout: 5000 });
  await press("forgot-password");
  await screen.findByTestId("send-reset-code", {}, { timeout: 5000 });
  type("Email", "asha@example.com");
  await press("send-reset-code");
  expect(mockAuth.forgotStart).toHaveBeenCalledWith("asha@example.com");
  expect(await screen.findByText(/Step 2 of 3/)).toBeTruthy();

  type("Verification code", "123456");
  await press("verify-reset-code");
  expect(mockAuth.forgotVerify).toHaveBeenCalledWith({ email: "asha@example.com", code: "123456" });
  expect(await screen.findByText(/Step 3 of 3/)).toBeTruthy();

  type("New password", "brand-new-pass");
  type("Confirm new password", "different-pass");
  await press("reset-password");
  expect(await screen.findByText("Passwords don't match.")).toBeTruthy();
  expect(mockAuth.forgotReset).not.toHaveBeenCalled();

  type("Confirm new password", "brand-new-pass");
  await press("reset-password");
  await waitFor(() => expect(mockAuth.forgotReset).toHaveBeenCalledWith(
    { email: "asha@example.com", verification_token: "reset-proof", new_password: "brand-new-pass" }));
  expect(await screen.findByText("Welcome back")).toBeTruthy();
});

test("an unregistered email shows the server message and stays on step 1", async () => {
  mockAuth.forgotStart.mockRejectedValue(new ApiError(404, "not_found", "No account is registered with this email"));
  renderRouter("./app", { initialUrl: "/forgot-password" });
  await screen.findByTestId("send-reset-code", {}, { timeout: 5000 });
  type("Email", "nobody@example.com");
  await press("send-reset-code");
  expect(await screen.findByText("No account is registered with this email")).toBeTruthy();
  expect(screen.getByText(/Step 1 of 3/)).toBeTruthy();
});

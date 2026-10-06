import { act, fireEvent, renderRouter, screen, waitFor } from "expo-router/testing-library";

import { ApiError } from "@/services/api";

// The real two-step registration screen. Mocked: the auth endpoints and the token store.
const store = { token: null as string | null };
const mockAuth = { registerStart: jest.fn(), registerVerify: jest.fn(), register: jest.fn(), login: jest.fn(), me: jest.fn() };
jest.mock("@/services/auth", () => ({
  tokenStore: {
    get: async () => store.token, set: async (t: string) => { store.token = t; }, clear: async () => { store.token = null; },
  },
  authApi: {
    registerStart: (...a: unknown[]) => mockAuth.registerStart(...a),
    registerVerify: (...a: unknown[]) => mockAuth.registerVerify(...a),
    register: (...a: unknown[]) => mockAuth.register(...a),
    login: (...a: unknown[]) => mockAuth.login(...a),
    me: (...a: unknown[]) => mockAuth.me(...a),
  },
}));
jest.mock("@/services/config", () => ({
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000, currency: "INR" },
}));

const user = { id: 1, name: "Asha Rao", first_name: "Asha", last_name: "Rao", username: "asha_rao", email: "asha@example.com",
  role: "user", created_at: "", has_avatar: false };

beforeEach(() => {
  store.token = null;
  Object.values(mockAuth).forEach((m) => m.mockReset());
  mockAuth.registerStart.mockResolvedValue({ expires_in_seconds: 600, resend_in_seconds: 60 });
  mockAuth.registerVerify.mockResolvedValue("proof-token");
  mockAuth.register.mockResolvedValue(user);
  mockAuth.login.mockResolvedValue("jwt-asha");
  mockAuth.me.mockResolvedValue(user);
});

const open = () => renderRouter("./app", { initialUrl: "/register" });
const type = (label: string, text: string) => fireEvent.changeText(screen.getByLabelText(label), text);
const ready = () => screen.findByTestId("send-code", {}, { timeout: 5000 });

async function stepOne() {
  open();
  await ready();
  type("First name", "Asha");
  type("Last name", "Rao");
  type("Email", "asha@example.com");
  await act(async () => { fireEvent.press(screen.getByTestId("send-code")); });
}

describe("registration, step 1: details and the emailed code", () => {
  test("starts at step 1 of 2 and the button needs all three details", async () => {
    open();
    await ready();
    expect(screen.getByText(/Step 1 of 2/)).toBeTruthy();
    expect(screen.getByTestId("send-code")).toBeDisabled();
    type("First name", "Asha");
    type("Last name", "Rao");
    expect(screen.getByTestId("send-code")).toBeDisabled();
  });

  test("an invalid email sends nothing", async () => {
    open();
    await ready();
    type("First name", "Asha"); type("Last name", "Rao"); type("Email", "not-an-email");
    await act(async () => { fireEvent.press(screen.getByTestId("send-code")); });
    expect(await screen.findByText("Enter a valid email address.")).toBeTruthy();
    expect(mockAuth.registerStart).not.toHaveBeenCalled();
  });

  test("sends the code request, then asks for the 6-digit code", async () => {
    await stepOne();
    expect(mockAuth.registerStart).toHaveBeenCalledWith({ first_name: "Asha", last_name: "Rao", email: "asha@example.com" });
    expect(await screen.findByText(/We emailed a 6-digit code to/)).toBeTruthy();
    expect(screen.getByTestId("resend-code")).toBeDisabled();                  // the resend wait is running
    expect(screen.getByText(/Resend code in \d+s/)).toBeTruthy();
    expect(screen.getByTestId("verify-code")).toBeDisabled();                  // until 6 digits are entered
  });

  test("an email that already has an account shows the server's message and stays on step 1", async () => {
    mockAuth.registerStart.mockRejectedValue(new ApiError(409, "conflict", "An account with this email already exists"));
    await stepOne();
    expect(await screen.findByText("An account with this email already exists")).toBeTruthy();
    expect(screen.getByTestId("send-code")).toBeTruthy();
  });

  test("a wrong code shows the server's message and stays on step 1", async () => {
    mockAuth.registerVerify.mockRejectedValue(new ApiError(422, "unprocessable", "Incorrect code. 4 attempts left."));
    await stepOne();
    fireEvent.changeText(await screen.findByLabelText("Verification code"), "123456");
    await act(async () => { fireEvent.press(screen.getByTestId("verify-code")); });
    expect(await screen.findByText("Incorrect code. 4 attempts left.")).toBeTruthy();
    expect(screen.getByText(/Step 1 of 2/)).toBeTruthy();
  });

  test("the code field keeps digits only", async () => {
    await stepOne();
    fireEvent.changeText(await screen.findByLabelText("Verification code"), "12ab34");
    expect(screen.getByLabelText("Verification code").props.value).toBe("1234");
  });
});

describe("registration, step 2: username and password", () => {
  async function toStepTwo() {
    await stepOne();
    fireEvent.changeText(await screen.findByLabelText("Verification code"), "123456");
    await act(async () => { fireEvent.press(screen.getByTestId("verify-code")); });
    await screen.findByTestId("create-account");
  }

  test("a verified email moves to step 2 of 2", async () => {
    await toStepTwo();
    expect(mockAuth.registerVerify).toHaveBeenCalledWith({ email: "asha@example.com", code: "123456" });
    expect(screen.getByText(/Step 2 of 2/)).toBeTruthy();
    expect(screen.getByText("asha@example.com")).toBeTruthy();
  });

  test("username and password rules are checked before anything is sent", async () => {
    await toStepTwo();
    type("Username", "a b"); type("Password", "short"); type("Confirm password", "other");
    await act(async () => { fireEvent.press(screen.getByTestId("create-account")); });
    expect(await screen.findByText("Use 3-30 letters, numbers, _ or .")).toBeTruthy();
    expect(screen.getByText("Password must be at least 8 characters.")).toBeTruthy();
    expect(mockAuth.register).not.toHaveBeenCalled();
  });

  test("creates the account with the verification proof, then signs in", async () => {
    await toStepTwo();
    type("Username", "asha_rao"); type("Password", "s3cret-pass"); type("Confirm password", "s3cret-pass");
    await act(async () => { fireEvent.press(screen.getByTestId("create-account")); });
    await waitFor(() => expect(mockAuth.register).toHaveBeenCalledTimes(1));
    expect(mockAuth.register).toHaveBeenCalledWith({
      first_name: "Asha", last_name: "Rao", email: "asha@example.com", username: "asha_rao", password: "s3cret-pass", verification_token: "proof-token",
    });
    await waitFor(() => expect(mockAuth.login).toHaveBeenCalledWith({ email: "asha@example.com", password: "s3cret-pass" }));
  });

  test("a taken username shows the server's message", async () => {
    mockAuth.register.mockRejectedValue(new ApiError(409, "conflict", "That username is already taken"));
    await toStepTwo();
    type("Username", "asha_rao"); type("Password", "s3cret-pass"); type("Confirm password", "s3cret-pass");
    await act(async () => { fireEvent.press(screen.getByTestId("create-account")); });
    expect(await screen.findByText("That username is already taken")).toBeTruthy();
    expect(mockAuth.login).not.toHaveBeenCalled();
  });

  test("Back returns to step 1", async () => {
    await toStepTwo();
    fireEvent.press(screen.getByText("Back"));
    expect(await screen.findByText(/Step 1 of 2/)).toBeTruthy();
  });
});

import { ApiError, configureApi, fieldErrors, request, userMessage } from "@/services/api";
import { parseApiUrl } from "@/services/config";

// config.ts reads EXPO_PUBLIC_API_URL at import time; pin it for these tests.
jest.mock("@/services/config", () => ({
  ...jest.requireActual("@/services/config"),
  config: { apiUrl: "https://api.example.test", error: null, isDev: true, requestTimeoutMs: 1000 },
}));

describe("parseApiUrl", () => {
  test("requires a value", () => expect(parseApiUrl(undefined, true).error).toMatch(/not set/));
  test("rejects non-URLs", () => expect(parseApiUrl("10.0.2.2:8000", true).error).toMatch(/must look like/));
  test("strips trailing slashes", () => expect(parseApiUrl("http://10.0.2.2:8000//", true)).toEqual({ apiUrl: "http://10.0.2.2:8000", error: null }));
  test("production requires https", () => {
    expect(parseApiUrl("http://api.example.com", false).error).toMatch(/https/);
    expect(parseApiUrl("https://api.example.com", false).error).toBeNull();
  });
});

describe("request", () => {
  const fetchMock = jest.fn();
  beforeEach(() => { globalThis.fetch = fetchMock; fetchMock.mockReset(); });
  const reply = (status: number, body: unknown) =>
    fetchMock.mockResolvedValueOnce({ ok: status < 400, status, json: async () => body });

  test("sends bearer token, JSON body and query to the configured base URL", async () => {
    configureApi({ getToken: () => "tok", onUnauthorized: jest.fn() });
    reply(200, { ok: 1 });
    await request("POST", "/api/x", { body: { a: 1 }, query: { month: 5, skip: undefined } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.example.test/api/x?month=5");
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(init.body).toBe('{"a":1}');
  });

  test("maps the backend error shape, keeping validation details per field", async () => {
    configureApi({ getToken: () => null, onUnauthorized: jest.fn() });
    reply(422, { error: { code: "validation_error", message: "Request validation failed",
                          details: [{ field: "email", message: "value is not a valid email address" }] } });
    const err = await request("POST", "/api/x").catch((e) => e);
    expect(err).toMatchObject({ status: 422, code: "validation_error" });
    expect(fieldErrors(err)).toEqual({ email: "value is not a valid email address" });
    expect(userMessage(err)).toBe("Please correct the highlighted fields.");
  });

  test("401 with a token signs the user out", async () => {
    const onUnauthorized = jest.fn();
    configureApi({ getToken: () => "expired", onUnauthorized });
    reply(401, { error: { code: "unauthorized", message: "Token expired", details: null } });
    await expect(request("GET", "/api/auth/me")).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledWith("expired"); // reports which token was rejected
  });

  test("401 without a token (e.g. wrong password at login) is not a session expiry", async () => {
    const onUnauthorized = jest.fn();
    configureApi({ getToken: () => null, onUnauthorized });
    reply(401, { error: { code: "unauthorized", message: "Invalid email or password", details: null } });
    await expect(request("POST", "/api/auth/login")).rejects.toMatchObject({ status: 401, message: "Invalid email or password" });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  test("a 200 that isn't JSON (proxy / captive portal) is rejected", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new SyntaxError("<html>"); } });
    await expect(request("GET", "/api/x")).rejects.toMatchObject({ code: "bad_response" });
  });

  test("network failure becomes a status-0 ApiError", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Network request failed"));
    await expect(request("GET", "/api/x")).rejects.toMatchObject({ status: 0, code: "network_error" });
  });
});

describe("userMessage never leaks server internals", () => {
  test.each([
    [new ApiError(401, "unauthorized", "Invalid email or password"), "Invalid email or password"],
    [new ApiError(409, "conflict", "An account with this email already exists"), "An account with this email already exists"],
    [new ApiError(429, "rate_limited", "Too many requests. Please wait and try again."), "Too many requests. Please wait and try again."],
    [new ApiError(0, "network_error", "Can't reach the server. Check your connection and try again."), "Can't reach the server. Check your connection and try again."],
    [new ApiError(500, "internal_error", "Traceback ... /srv/app/db.py sqlite3.OperationalError"), "The server is unavailable right now. Please try again shortly."],
    [new ApiError(503, "service_unavailable", "x"), "The server is unavailable right now. Please try again shortly."],
    [new ApiError(502, "http_error", "Request failed (502)"), "The server is unavailable right now. Please try again shortly."],
    [new ApiError(200, "bad_response", "x"), "The server sent an unexpected response. Please try again."],
    [new TypeError("undefined is not a function"), "Something went wrong. Please try again."],
  ])("%p", (err, text) => expect(userMessage(err)).toBe(text));
});

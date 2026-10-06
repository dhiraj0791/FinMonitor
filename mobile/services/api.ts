import { config } from "./config";

/** Mirrors the backend error shape {"error": {code, message, details}}. status 0 = never reached the server. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

// Set by AuthProvider: where to read the token, and what to do when the server rejects it.
let getToken: () => string | null = () => null;
let onUnauthorized: (rejectedToken: string) => void = () => {};
export function configureApi(opts: { getToken: () => string | null; onUnauthorized: (rejectedToken: string) => void }) {
  getToken = opts.getToken;
  onUnauthorized = opts.onUnauthorized;
}

type Query = Record<string, string | number | undefined>;

/**
 * Single entry point for every backend call. Feature modules (transactions, budgets, predictions,
 * analytics, CSV import, feedback, review) are added in later phases as thin wrappers over this,
 * the same way frontend/src/services/api.ts does.
 */
async function call<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string,
                        opts: { body?: unknown; query?: Query; timeoutMs?: number } = {}): Promise<{ data: T; total: number | null }> {
  if (config.error) throw new ApiError(0, "config_error", config.error);

  const qs = Object.entries(opts.query ?? {})
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
  const url = config.apiUrl + path + (qs ? `?${qs}` : "");

  const headers: Record<string, string> = { Accept: "application/json" };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  // FormData (CSV upload) sets its own multipart Content-Type with the boundary.
  const multipart = typeof FormData !== "undefined" && opts.body instanceof FormData;
  if (opts.body !== undefined && !multipart) headers["Content-Type"] = "application/json";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? config.requestTimeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      method, headers, signal: controller.signal,
      body: opts.body === undefined ? undefined : multipart ? (opts.body as FormData) : JSON.stringify(opts.body),
    });
  } catch {
    throw new ApiError(0, "network_error", "Can't reach the server. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 204) return { data: undefined as T, total: null };

  const data = await res.json().catch(() => undefined);
  if (!res.ok) {
    // Only the token this request carried is reported: a late 401 from a previous session
    // must not sign out whoever is signed in now.
    if (res.status === 401 && token) onUnauthorized(token);
    const err = data?.error;
    throw new ApiError(res.status, err?.code ?? "http_error", err?.message ?? `Request failed (${res.status})`, err?.details);
  }
  // A proxy/captive portal can answer 200 with HTML; never hand that to callers as data.
  if (data === undefined) throw new ApiError(res.status, "bad_response", "Unexpected response from the server.");
  const total = res.headers?.get?.("X-Total-Count") ?? null;
  return { data: data as T, total: total === null || !/^\d+$/.test(total) ? null : Number(total) };
}

export async function request<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string,
                                 opts: { body?: unknown; query?: Query; timeoutMs?: number } = {}): Promise<T> {
  return (await call<T>(method, path, opts)).data;
}

/** Like request, plus the server's X-Total-Count (all rows matching a list's filters), or null if absent. */
export const requestWithTotal = call;

/** The login header for a plain image/file fetch (e.g. the profile photo). Never log or render it. */
export function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** GET a text file (CSV export). Same token, timeout and 401 handling as request; no JSON parsing. */
export async function requestText(path: string, timeoutMs?: number): Promise<string> {
  if (config.error) throw new ApiError(0, "config_error", config.error);
  const token = getToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs ?? config.requestTimeoutMs);
  let res: Response;
  try {
    res = await fetch(config.apiUrl + path, { headers: authHeaders(), signal: controller.signal });
  } catch {
    throw new ApiError(0, "network_error", "Can't reach the server. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized(token);
    throw new ApiError(res.status, "http_error", `Request failed (${res.status})`);
  }
  return res.text();
}

/**
 * Text that is safe and useful to show a person. Backend AppError messages (401/403/404/409/422/429) are
 * written for users; 5xx and unknown failures get a generic message so no server detail ever reaches the UI.
 */
export function userMessage(e: unknown): string {
  if (!(e instanceof ApiError)) return "Something went wrong. Please try again.";
  if (e.status === 0) return e.message; // our own network/config text
  if (e.code === "bad_response") return "The server sent an unexpected response. Please try again.";
  if (e.status === 422 && fieldErrors(e)) return "Please correct the highlighted fields.";
  if (e.status >= 500) return "The server is unavailable right now. Please try again shortly.";
  if (e.code === "http_error") return "Request failed. Please try again.";
  return e.message;
}

/** 422 validation details as {field: message}, e.g. {email: "value is not a valid email address: ..."}. */
export function fieldErrors(e: unknown): Record<string, string> | null {
  if (!(e instanceof ApiError) || e.status !== 422 || !Array.isArray(e.details)) return null;
  const out: Record<string, string> = {};
  for (const d of e.details as { field?: string; message?: string }[]) {
    if (d.field && d.message && !out[d.field]) out[d.field] = d.message;
  }
  return Object.keys(out).length ? out : null;
}

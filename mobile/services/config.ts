/**
 * The only place the backend URL is read. Set EXPO_PUBLIC_API_URL in mobile/.env (see .env.example).
 * EXPO_PUBLIC_* values are inlined into the JS bundle at build time, so they are public:
 * never put secrets, tokens or server credentials here.
 */

const URL_RE = /^https?:\/\/([A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:]+\])(:\d{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/;

/** A valid ISO 4217 code, else INR: a typo must not crash every money format at startup. */
export function parseCurrency(raw: string | undefined): string {
  const code = (raw ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return "INR";
  try { new Intl.NumberFormat(undefined, { style: "currency", currency: code }); return code; } catch { return "INR"; }
}

export function parseApiUrl(raw: string | undefined, isDev: boolean, allowHttp = false): { apiUrl: string; error: string | null } {
  const url = (raw ?? "").trim().replace(/\/+$/, "");
  if (!url) return { apiUrl: "", error: "EXPO_PUBLIC_API_URL is not set. Copy .env.example to .env and set it." };
  // scheme://host[:port][/path] only: no credentials (they would ship inside the public bundle),
  // no wildcards, no query or fragment.
  if (!URL_RE.test(url)) return { apiUrl: "", error: "EXPO_PUBLIC_API_URL must look like https://host[:port][/path] (no credentials, query or fragment)." };
  // Bearer tokens must not travel in clear text outside local development.
  // allowHttp: only the end-to-end test build (EXPO_PUBLIC_E2E_ALLOW_HTTP=1), which talks to a local test server.
  if (!isDev && !allowHttp && !url.startsWith("https://")) return { apiUrl: "", error: "Production builds require an https:// API URL." };
  return { apiUrl: url, error: null };
}

export const config = {
  ...parseApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__, process.env.EXPO_PUBLIC_E2E_ALLOW_HTTP === "1"),
  isDev: __DEV__,
  requestTimeoutMs: 15_000,
  /** ISO 4217 display currency; same default and meaning as the web's VITE_CURRENCY. */
  currency: parseCurrency(process.env.EXPO_PUBLIC_CURRENCY),
};

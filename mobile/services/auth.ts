import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import type { AuthResponse, RegisterInput, User } from "@/types/api";
import { ApiError, authHeaders, request } from "./api";
import { config } from "./config";

const TOKEN_KEY = "finmonitor.access_token";

// ponytail: expo-secure-store has no web implementation. The web preview (layout checks, browser E2E)
// keeps the token in memory only, so it is never persisted to localStorage or disk; a reload signs out.
let webToken: string | null = null;

/**
 * The JWT lives in the OS keystore (Android Keystore / iOS Keychain) only. It is never written to
 * AsyncStorage, files or logs, and the password is never stored anywhere.
 */
export const tokenStore = Platform.OS === "web"
  ? {
      get: async () => webToken,
      set: async (token: string) => { webToken = token; },
      clear: async () => { webToken = null; },
    }
  : {
      get: () => SecureStore.getItemAsync(TOKEN_KEY),
      set: (token: string) => SecureStore.setItemAsync(TOKEN_KEY, token),
      clear: () => SecureStore.deleteItemAsync(TOKEN_KEY),
    };

// Existing endpoints, unchanged: backend/app/api/auth.py
export const authApi = {
  /** POST /api/auth/login -> {access_token, token_type: "bearer"}. 401 "Invalid email or password". */
  login: async (b: { email: string; password: string }) => {
    const res = await request<AuthResponse>("POST", "/api/auth/login", { body: b });
    if (typeof res?.access_token !== "string" || !res.access_token) {
      throw new ApiError(200, "bad_response", "Login response had no access token.");
    }
    return res.access_token;
  },
  /** Registration step 1: POST /api/auth/register/start emails a 6-digit code (409 if the email already has an
   *  account, 429 while the resend wait runs). */
  registerStart: async (b: { first_name: string; last_name: string; email: string }) => {
    const res = await request<{ expires_in_seconds: number; resend_in_seconds: number }>("POST", "/api/auth/register/start", { body: b });
    if (typeof res?.resend_in_seconds !== "number") throw new ApiError(200, "bad_response", "Unexpected response from the server.");
    return res;
  },
  /** POST /api/auth/register/verify -> the proof (token) that the email was verified; 422 for a wrong / expired code. */
  registerVerify: async (b: { email: string; code: string }) => {
    const res = await request<{ verification_token: string }>("POST", "/api/auth/register/verify", { body: b });
    if (typeof res?.verification_token !== "string" || !res.verification_token) {
      throw new ApiError(200, "bad_response", "Unexpected response from the server.");
    }
    return res.verification_token;
  },
  /** Forgot password step 1: POST /api/auth/forgot-password/start emails a code to an existing account (404 if none). */
  forgotStart: async (email: string) => {
    const res = await request<{ expires_in_seconds: number; resend_in_seconds: number }>("POST", "/api/auth/forgot-password/start", { body: { email } });
    if (typeof res?.resend_in_seconds !== "number") throw new ApiError(200, "bad_response", "Unexpected response from the server.");
    return res;
  },
  /** Step 2: POST /api/auth/forgot-password/verify -> the proof (token) that the code was right. */
  forgotVerify: async (b: { email: string; code: string }) => {
    const res = await request<{ verification_token: string }>("POST", "/api/auth/forgot-password/verify", { body: b });
    if (typeof res?.verification_token !== "string" || !res.verification_token) {
      throw new ApiError(200, "bad_response", "Unexpected response from the server.");
    }
    return res.verification_token;
  },
  /** Step 3: POST /api/auth/forgot-password/reset -> 204; sets the new password. */
  forgotReset: (b: { email: string; verification_token: string; new_password: string }) =>
    request<void>("POST", "/api/auth/forgot-password/reset", { body: b }),
  /** Registration step 2: POST /api/auth/register -> 201 User (no token). 409 if the email or username is taken. */
  register: (b: RegisterInput) => request<User>("POST", "/api/auth/register", { body: b }),
  /** GET /api/auth/me -> the token's user. The server derives identity from the JWT alone. */
  me: () => request<User>("GET", "/api/auth/me"),
  /** PUT /api/auth/me -> the updated User. */
  rename: (name: string) => request<User>("PUT", "/api/auth/me", { body: { name } }),
  /** POST /api/auth/email/start: checks the password (403 when wrong), 409 if the address is taken, emails a code to the NEW address. */
  changeEmailStart: (b: { new_email: string; password: string }) =>
    request<{ resend_in_seconds: number }>("POST", "/api/auth/email/start", { body: b }),
  changeEmail: (b: { new_email: string; password: string; code?: string }) => request<User>("PUT", "/api/auth/email", { body: b }),
  /** POST /api/auth/change-password (204). 403 when the current password is wrong, 409 when unchanged. */
  changePassword: (b: { current_password: string; new_password: string }) =>
    request<void>("POST", "/api/auth/change-password", { body: b }),
  /** POST /api/auth/delete-account (204): removes the account and everything it owns. 403 when the password is wrong. */
  deleteAccount: (password: string) => request<void>("POST", "/api/auth/delete-account", { body: { password } }),
  /** PUT /api/auth/avatar: a PNG / JPEG / WebP up to 10 MB, judged by its bytes on the server. */
  uploadAvatar: (photo: { uri: string; name: string; mimeType: string; file?: Blob }) => {
    const form = new FormData();
    if (photo.file) form.append("file", photo.file, photo.name);
    else form.append("file", { uri: photo.uri, name: photo.name, type: photo.mimeType } as unknown as Blob);
    return request<User>("PUT", "/api/auth/avatar", { body: form, timeoutMs: 60_000 });
  },
  removeAvatar: () => request<void>("DELETE", "/api/auth/avatar"),
  /** Image source for <Image>: the photo needs the login header; `version` busts the cache after a change. */
  avatarSource: (version: number) => ({ uri: `${config.apiUrl}/api/auth/avatar?v=${version}`, headers: authHeaders() }),
};

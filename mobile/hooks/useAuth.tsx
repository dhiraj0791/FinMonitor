import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";

import { clearResourceCache } from "@/hooks/useResource";
import { ApiError, configureApi, userMessage } from "@/services/api";
import { authApi, tokenStore } from "@/services/auth";
import type { RegisterInput, User } from "@/types/api";

/**
 * loading     - reading the stored token / validating it with GET /api/auth/me
 * signedOut   - only the (auth) routes are reachable
 * signedIn    - server-validated token + user; only the (tabs) routes are reachable
 * unreachable - a stored token exists but the server couldn't be reached to validate it; the gate offers retry
 */
export type AuthStatus = "loading" | "signedOut" | "signedIn" | "unreachable";

export const SESSION_EXPIRED = "Your session has expired. Please sign in again.";

interface AuthState {
  status: AuthStatus;
  user: User | null;
  /** The current JWT. Held for the API client; never render or log it. */
  token: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  /** One-off message for the login screen (e.g. session expired). */
  notice: string | null;
  /** Why the stored session couldn't be checked (status "unreachable"): network, server or configuration. */
  startupError: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  signOut: () => Promise<void>;
  retry: () => Promise<void>;
  clearNotice: () => void;
  /** Re-read the signed-in user after a name, email or photo change; `avatarVersion` changes each time. */
  refreshUser: () => Promise<void>;
  avatarVersion: number;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [startupError, setStartupError] = useState<string | null>(null);
  const [avatarVersion, setAvatarVersion] = useState(0);
  // Read synchronously by the API client; only set once the server has accepted the token.
  const tokenRef = useRef<string | null>(null);

  // JWTs are stateless and the backend has no logout/revoke endpoint: signing out = forgetting the token.
  const signOut = useCallback(async () => {
    tokenRef.current = null;
    clearResourceCache(); // cached analytics / predictions belong to the user who is leaving
    setToken(null);
    setUser(null);
    setStatus("signedOut");
    await tokenStore.clear().catch(() => {});
  }, []);

  /** Use a token only after the server confirms it (GET /me), then persist it. */
  const establish = useCallback(async (t: string) => {
    tokenRef.current = t;
    try {
      const me = await authApi.me();
      await tokenStore.set(t).catch(() => {
        throw new ApiError(0, "storage_error", "Couldn't save your session securely on this device.");
      });
      clearResourceCache(); // a new session never sees a previous session's cached data
      setToken(t);
      setUser(me);
      setNotice(null);
      setStatus("signedIn");
    } catch (e) {
      tokenRef.current = null;
      throw e;
    }
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    // The password goes to the server once and is not kept anywhere.
    await establish(await authApi.login({ email: email.trim(), password }));
  }, [establish]);

  // The backend's register returns the user, not a token, so a real login follows.
  const register = useCallback(async (input: RegisterInput) => {
    await authApi.register({
      ...input, first_name: input.first_name.trim(), last_name: input.last_name.trim(),
      email: input.email.trim(), username: input.username.trim(),
    });
    try {
      await signIn(input.email, input.password);
    } catch (e) {
      throw new ApiError(0, "registered_not_signed_in", `Your account was created, but signing in failed: ${userMessage(e)}`);
    }
  }, [signIn]);

  const restore = useCallback(async () => {
    setStatus("loading");
    const stored = await tokenStore.get().catch(() => null);
    if (!stored) return setStatus("signedOut");
    try {
      await establish(stored);
    } catch (e) {
      const offline = e instanceof ApiError && (e.status === 0 || e.status >= 500);
      if (offline) { setStartupError(userMessage(e)); return setStatus("unreachable"); } // keep the token: it may still be valid
      await tokenStore.clear().catch(() => {});
      if (e instanceof ApiError && e.status === 401) setNotice(SESSION_EXPIRED);
      setStatus("signedOut");
    }
  }, [establish]);

  useEffect(() => {
    configureApi({
      getToken: () => tokenRef.current,
      // Any 401 for the current token (expired, invalid, user deleted) ends the session exactly once.
      onUnauthorized: (rejected) => {
        if (rejected !== tokenRef.current) return;
        setNotice(SESSION_EXPIRED);
        void signOut();
      },
    });
    void restore();
  }, [restore, signOut]);

  // No refresh tokens exist, so re-check the session when the app returns to the foreground:
  // an expired token sends the user to login right away instead of on their next action.
  useEffect(() => {
    if (status !== "signedIn") return;
    const sub = AppState.addEventListener("change", (s) => {
      if (s !== "active") return;
      const sent = tokenRef.current;
      authApi.me()
        .then((me) => { if (tokenRef.current === sent) setUser(me); }) // never apply a previous session's user
        .catch(() => {}); // 401 is handled by onUnauthorized; offline is ignored
    });
    return () => sub.remove();
  }, [status]);

  const clearNotice = useCallback(() => setNotice(null), []);

  const refreshUser = useCallback(async () => {
    const sent = tokenRef.current;
    const me = await authApi.me();
    if (tokenRef.current !== sent) return; // never apply a previous session's user
    setUser(me);
    setAvatarVersion((v) => v + 1);
  }, []);

  const value = useMemo<AuthState>(() => ({
    status, user, token, notice, startupError,
    isLoading: status === "loading",
    isAuthenticated: status === "signedIn",
    signIn, register, signOut, retry: restore, clearNotice, refreshUser, avatarVersion,
  }), [status, user, token, notice, startupError, signIn, register, signOut, restore, clearNotice, refreshUser, avatarVersion]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

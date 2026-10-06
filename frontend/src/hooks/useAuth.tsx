import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, setUnauthorizedHandler, tokenStore, type RegisterInput } from "../services/api";
import type { User } from "../types";

interface AuthState {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (input: RegisterInput) => Promise<void>;
  logout: () => void;
  /** Re-read the signed-in user (after a name, email or photo change). `version` changes each time. */
  refresh: () => Promise<void>;
  version: number;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);

  // JWTs are stateless: logout = forget the token client-side.
  const logout = useCallback(() => {
    tokenStore.clear();
    setUser(null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(logout);
    if (!tokenStore.get()) return setLoading(false);
    api.auth.me().then(setUser).catch(logout).finally(() => setLoading(false));
  }, [logout]);

  const login = async (email: string, password: string) => {
    const { access_token } = await api.auth.login({ email, password });
    tokenStore.set(access_token);
    setUser(await api.auth.me());
  };

  const register = async (input: RegisterInput) => {
    await api.auth.register(input);
    await login(input.email, input.password);
  };

  const refresh = async () => {
    setUser(await api.auth.me());
    setVersion((v) => v + 1);
  };

  return <AuthContext.Provider value={{ user, loading, login, register, logout, refresh, version }}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

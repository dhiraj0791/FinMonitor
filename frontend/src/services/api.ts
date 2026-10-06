import type {
  Category,
  AnomalySummary, Budget, BudgetInput, BudgetMonth, BudgetStatus, Evidence, Overview, PredictorInfo, RecurringExpense, TrendPoint, Feedback, FeedbackAnalytics, FeedbackStatus, FeedbackType, ModelStatus, CategoryPoint, CategorySuggestion, EvaluationSummary, ForecastEvaluation, MonthlyPoint, Prediction, PredictionGenerateResponse,
  Summary, Transaction, TransactionFilters, TransactionInput, User, ImportFormat, ImportPreview, ImportResult,
} from "../types";

export interface RegisterInput {
  first_name: string; last_name: string; email: string; username: string; password: string; verification_token: string;
}

const BASE_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8000";
const TOKEN_KEY = "access_token";

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

/** Mirrors the backend error shape: {"error": {code, message, details}}. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

/** Called on any 401 so the app can drop the session and return to the login page. */
let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn; };

type Query = Record<string, string | number | undefined>;
export type AnalyticsFilters = { start_date?: string; end_date?: string; category?: string; transaction_type?: string };

/** GET a file (CSV export, profile photo) as a Blob; sends the login token like every other call. */
export async function download(path: string): Promise<Blob> {
  const token = tokenStore.get();
  let res: Response;
  try {
    res = await fetch(BASE_URL + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch {
    throw new ApiError(0, "network_error", "Cannot reach the server. Is the backend running?");
  }
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized();
    throw new ApiError(res.status, "error", res.status === 404 ? "Not found" : res.statusText);
  }
  return res.blob();
}

async function call<T>(method: string, path: string, body?: unknown, query?: Query): Promise<{ data: T; total: number | null }> {
  const url = new URL(BASE_URL + path);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));

  const headers: Record<string, string> = {};
  const token = tokenStore.get();
  if (token) headers.Authorization = `Bearer ${token}`;
  // FormData (CSV upload) is sent as multipart; the browser sets its Content-Type with the boundary.
  const multipart = body instanceof FormData;
  if (body !== undefined && !multipart) headers["Content-Type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(url, { method, headers, body: body === undefined ? undefined : multipart ? body : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, "network_error", "Cannot reach the server. Is the backend running?");
  }
  if (res.status === 204) return { data: undefined as T, total: null };

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized();
    const err = data?.error;
    const fieldMsgs = Array.isArray(err?.details)
      ? err.details.map((d: { field: string; message: string }) => `${d.field}: ${d.message}`).join("; ")
      : "";
    throw new ApiError(res.status, err?.code ?? "error", fieldMsgs || err?.message || res.statusText, err?.details);
  }
  const total = res.headers.get("X-Total-Count");
  return { data: data as T, total: total === null ? null : Number(total) };
}

async function request<T>(method: string, path: string, body?: unknown, query?: Query): Promise<T> {
  return (await call<T>(method, path, body, query)).data;
}

const uploadForm = (file: File, sha256?: string) => {
  const form = new FormData();
  form.append("file", file);
  if (sha256) form.append("file_sha256", sha256);
  return form;
};

/** CSV import for a resource: preview validates only; confirm re-sends the same file + the preview's hash. */
export const csvImporter = <T,>(base: string) => ({
  format: () => request<ImportFormat>("GET", `${base}/import/format`),
  preview: (file: File) => request<ImportPreview<T>>("POST", `${base}/import/preview`, uploadForm(file)),
  confirm: (file: File, sha256: string) => request<ImportResult>("POST", `${base}/import/confirm`, uploadForm(file, sha256)),
});
export type CsvImporter<T> = ReturnType<typeof csvImporter<T>>;

export const api = {
  feedback: {
    // Only what the browser uniquely knows; the server derives user, prediction and model version.
    create: (b: { transaction_id: number; final_category: Category; feedback_type: FeedbackType }) =>
      request<Feedback>("POST", "/api/classification-feedback", b),
    mine: () => request<Feedback[]>("GET", "/api/classification-feedback"),
  },
  review: {
    queue: (status: FeedbackStatus = "pending") =>
      request<Feedback[]>("GET", "/api/review/classification-feedback", undefined, { status }),
    decide: (id: number, decision: "approved" | "rejected", note?: string) =>
      request<Feedback>("POST", `/api/review/classification-feedback/${id}`, { decision, note: note || undefined }),
    analytics: () => request<FeedbackAnalytics>("GET", "/api/review/feedback-analytics"),
    models: () => request<ModelStatus>("GET", "/api/review/models"),
    evidence: () => request<Evidence>("GET", "/api/review/evidence"),
  },
  auth: {
    /** Step 1: emails a 6-digit code to the address. */
    registerStart: (b: { first_name: string; last_name: string; email: string }) =>
      request<{ expires_in_seconds: number; resend_in_seconds: number }>("POST", "/api/auth/register/start", b),
    /** Checks the code; the token it returns must accompany the final register call. */
    registerVerify: (b: { email: string; code: string }) =>
      request<{ verification_token: string }>("POST", "/api/auth/register/verify", b),
    /** Forgot password: emails a code to an existing account (404 if none), checks it, then sets the new password. */
    forgotStart: (email: string) =>
      request<{ expires_in_seconds: number; resend_in_seconds: number }>("POST", "/api/auth/forgot-password/start", { email }),
    forgotVerify: (b: { email: string; code: string }) =>
      request<{ verification_token: string }>("POST", "/api/auth/forgot-password/verify", b),
    forgotReset: (b: { email: string; verification_token: string; new_password: string }) =>
      request<void>("POST", "/api/auth/forgot-password/reset", b),
    register: (b: RegisterInput) => request<User>("POST", "/api/auth/register", b),
    login: (b: { email: string; password: string }) =>
      request<{ access_token: string }>("POST", "/api/auth/login", b),
    me: () => request<User>("GET", "/api/auth/me"),
    rename: (name: string) => request<User>("PUT", "/api/auth/me", { name }),
    /** Step 1: checks the password and emails a code to the NEW address. */
    changeEmailStart: (b: { new_email: string; password: string }) => request<{ resend_in_seconds: number }>("POST", "/api/auth/email/start", b),
    /** Step 2: the code from that email completes the change. */
    changeEmail: (b: { new_email: string; password: string; code?: string }) => request<User>("PUT", "/api/auth/email", b),
    deleteAccount: (password: string) => request<void>("POST", "/api/auth/delete-account", { password }),
    uploadAvatar: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return request<User>("PUT", "/api/auth/avatar", form);
    },
    removeAvatar: () => request<void>("DELETE", "/api/auth/avatar"),
    changePassword: (b: { current_password: string; new_password: string }) =>
      request<void>("POST", "/api/auth/change-password", b),
  },
  transactions: {
    list: (f: TransactionFilters = {}) => request<Transaction[]>("GET", "/api/transactions", undefined, { ...f }),
    /** One page, plus how many rows match in all (for the page numbers). */
    page: async (f: TransactionFilters = {}) => {
      const { data, total } = await call<Transaction[]>("GET", "/api/transactions", undefined, { ...f });
      return { items: data, total: total ?? data.length };
    },
    get: (id: number) => request<Transaction>("GET", `/api/transactions/${id}`),
    create: (b: TransactionInput) => request<Transaction>("POST", "/api/transactions", b),
    update: (id: number, b: TransactionInput) => request<Transaction>("PUT", `/api/transactions/${id}`, b),
    remove: (id: number) => request<void>("DELETE", `/api/transactions/${id}`),
    classify: (description: string) =>
      request<CategorySuggestion>("POST", "/api/transactions/classify", { description }),
    import: csvImporter<TransactionInput>("/api/transactions"),
  },
  budgets: {
    list: (q: { month?: number; year?: number } = {}) => request<Budget[]>("GET", "/api/budgets", undefined, q),
    get: (id: number) => request<Budget>("GET", `/api/budgets/${id}`),
    create: (b: BudgetInput) => request<Budget>("POST", "/api/budgets", b),
    update: (id: number, b: BudgetInput) => request<Budget>("PUT", `/api/budgets/${id}`, b),
    remove: (id: number) => request<void>("DELETE", `/api/budgets/${id}`),
    status: (q: { month?: number; year?: number; category?: string } = {}) =>
      request<BudgetStatus>("GET", "/api/budgets/status", undefined, q),
    import: csvImporter<BudgetInput>("/api/budgets"),
  },
  analytics: {
    summary: () => request<Summary>("GET", "/api/analytics/summary"),
    monthly: (q: AnalyticsFilters = {}) => request<MonthlyPoint[]>("GET", "/api/analytics/monthly", undefined, { ...q }),
    categories: (q: AnalyticsFilters = {}) => request<CategoryPoint[]>("GET", "/api/analytics/categories", undefined, { ...q }),
    overview: (q: { month?: number; year?: number } = {}) => request<Overview>("GET", "/api/analytics/overview", undefined, q),
    trends: (months = 12) => request<TrendPoint[]>("GET", "/api/analytics/trends", undefined, { months }),
    recurring: () => request<RecurringExpense[]>("GET", "/api/analytics/recurring"),
    anomalies: (q: { month?: number; year?: number } = {}) => request<AnomalySummary>("GET", "/api/analytics/anomalies", undefined, q),
    budgetHistory: (months = 6) => request<BudgetMonth[]>("GET", "/api/analytics/budget-history", undefined, { months }),
  },
  predictions: {
    list: (q: { month?: number; year?: number; category?: string } = {}) =>
      request<Prediction[]>("GET", "/api/predictions", undefined, q),
    generate: () => request<PredictionGenerateResponse>("POST", "/api/predictions/generate"),
    evaluation: (q: { month?: number; year?: number; category?: string; model_version?: string } = {}) =>
      request<ForecastEvaluation>("GET", "/api/predictions/evaluation", undefined, q),
    evaluationSummary: () => request<EvaluationSummary>("GET", "/api/predictions/evaluation/summary"),
    model: () => request<PredictorInfo>("GET", "/api/predictions/model"),
  },
};

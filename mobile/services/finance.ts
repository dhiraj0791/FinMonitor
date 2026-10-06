import type {
  AnomalySummary, Budget, BudgetInput, BudgetMonth, BudgetStatus, CategorySuggestion, Feedback, FeedbackInput,
  FeedbackStatus, ImportFormat, ImportKind, ImportPreview, ImportResult, Overview, Prediction, PredictionGenerateResponse,
  PredictionModelInfo, RecurringExpense, ReviewEvidence, ReviewedFeedback, ReviewInput, Transaction, TransactionFilters,
  TransactionInput, TrendPoint,
} from "@/types/api";
import { ApiError, request, requestText, requestWithTotal } from "./api";

// Finance endpoints, unchanged: backend/app/api/{analytics,budgets,transactions,feedback}.py.
// No user id is ever sent: the server scopes every query to the JWT's user. All numbers are the
// server's; the app only formats them.

/** A 200 whose JSON isn't the documented shape is treated like any other bad response. */
function expect<T>(data: unknown, ok: (d: any) => boolean): T {
  if (!ok(data)) throw new ApiError(200, "bad_response", "Unexpected response from the server.");
  return data as T;
}
const num = (v: unknown) => typeof v === "number";

type Period = { month?: number; year?: number };
const numOrNull = (v: unknown) => v === null || num(v);

// backend/app/api/analytics.py. Every figure (savings, rates, trends, recurring patterns, unusual
// spending, budget history) is computed by the server; the app only formats and orders it.
export const analyticsApi = {
  /** Income, expenses, savings, savings rate and category spending for one month (default: current). */
  overview: async (period: Period = {}) => expect<Overview>(await request("GET", "/api/analytics/overview", { query: period }), (d) =>
    num(d?.year) && num(d?.month) && num(d?.income) && num(d?.expenses) && num(d?.savings)
    && numOrNull(d.savings_rate_pct) && Array.isArray(d.category_changes) && num(d?.expenses_vs_previous_month?.change)),
  /** Month by month, oldest first, ending with the current month. months: 2-36. */
  trends: async (months: number) => expect<TrendPoint[]>(await request("GET", "/api/analytics/trends", { query: { months } }),
    (d) => Array.isArray(d) && d.every((p: any) => num(p?.year) && num(p?.month) && num(p?.expenses) && num(p?.income) && num(p?.savings))),
  /** Potential recurring expenses (the server's fixed rules over ~400 days). No parameters. */
  recurring: async () => expect<RecurringExpense[]>(await request("GET", "/api/analytics/recurring"),
    (d) => Array.isArray(d) && d.every((r: any) => typeof r?.description === "string" && num(r?.typical_amount) && num(r?.occurrences))),
  /** Unusual spending for one month vs the user's own history (not fraud detection). */
  anomalies: async (period: Period = {}) => expect<AnomalySummary>(await request("GET", "/api/analytics/anomalies", { query: period }),
    (d) => num(d?.year) && typeof d?.summary === "string" && Array.isArray(d?.categories)
      && d.categories.every((c: any) => typeof c?.category === "string" && num(c?.current) && typeof c?.status === "string")),
  /** Budget vs actual per month that has budgets, oldest first. months: 1-24. */
  budgetHistory: async (months: number) => expect<BudgetMonth[]>(await request("GET", "/api/analytics/budget-history", { query: { months } }),
    (d) => Array.isArray(d) && d.every((m: any) => num(m?.year) && num(m?.month) && num(m?.budget) && num(m?.actual) && num(m?.utilization_percentage))),
};

const isPrediction = (p: any) => num(p?.id) && typeof p?.category === "string" && num(p?.predicted_amount)
  && num(p?.prediction_month) && num(p?.prediction_year) && typeof p?.created_at === "string";

// backend/app/api/predictions.py. The forecast model (per-user Random Forest or the server's chosen
// baseline when history is short) runs only on the server; the app never computes a forecast.
export const predictionsApi = {
  /** GET /api/predictions: stored rows, newest run first (rows of one run share created_at). limit <= 500. */
  list: async (q: { month?: number; year?: number; category?: string; limit: number }) =>
    expect<Prediction[]>(await request("GET", "/api/predictions", { query: q }), (d) => Array.isArray(d) && d.every(isPrediction)),
  /** POST /api/predictions/generate. Rate-limited per user (6/min by default). */
  generate: async () => expect<PredictionGenerateResponse>(await request("POST", "/api/predictions/generate", { timeoutMs: 60_000 }),
    (d) => ["completed", "insufficient_history", "training"].includes(d?.status) && typeof d?.message === "string"
      && num(d?.prediction_month) && num(d?.prediction_year) && Array.isArray(d?.predictions) && d.predictions.every(isPrediction)
      && (d.status !== "completed" || num(d?.total_predicted_amount))),
  /** GET /api/predictions/model: what produces forecasts (server-chosen production model). */
  model: async () => expect<PredictionModelInfo>(await request("GET", "/api/predictions/model"),
    (d) => typeof d?.model_name === "string" && typeof d?.model_version === "string" && typeof d?.model_type === "string"
      && num(d?.min_history_months) && typeof d?.offline_evaluation?.data === "string"),
};

const isBudget = (b: any) => num(b?.id) && typeof b?.category === "string" && num(b?.month) && num(b?.year) && num(b?.budget_amount);
const budget = (d: unknown) => expect<Budget>(d, isBudget);

// backend/app/api/budgets.py.
export const budgetsApi = {
  /** GET /api/budgets/status: actual spending vs budget per budgeted category, with the server's
   *  utilization, remaining, variance and status. Defaults to the server's current month. */
  status: async (period: { month?: number; year?: number } = {}) => expect<BudgetStatus>(
    await request("GET", "/api/budgets/status", { query: period }),
    (d) => num(d?.year) && num(d?.month) && Array.isArray(d?.categories)
      && d.categories.every((c: any) => num(c?.budget_id) && num(c?.spent) && num(c?.budget) && num(c?.utilization_percentage))
      && (d.totals === null || num(d.totals?.budget))),
  get: async (id: number) => budget(await request("GET", `/api/budgets/${id}`)),
  /** POST (201). 409 when a budget for that category + month already exists; 422 for Salary. */
  create: async (b: BudgetInput) => budget(await request("POST", "/api/budgets", { body: b })),
  /** PUT = full replace with BudgetIn (same 409 / 422 rules). */
  update: async (id: number, b: BudgetInput) => budget(await request("PUT", `/api/budgets/${id}`, { body: b })),
  /** DELETE (204). 404 for a budget that is not the user's. */
  remove: (id: number) => request<void>("DELETE", `/api/budgets/${id}`),
};

const isTxn = (t: any) => num(t?.id) && num(t?.amount) && typeof t?.description === "string"
  && typeof t?.date === "string" && (t?.transaction_type === "income" || t?.transaction_type === "expense");
const txnList = (d: unknown) => expect<Transaction[]>(d, (x) => Array.isArray(x) && x.every(isTxn));
const txn = (d: unknown) => expect<Transaction>(d, isTxn);

// backend/app/api/transactions.py. Every route is scoped to the JWT's user on the server:
// another user's id answers 404 exactly like a missing one.
export const transactionsApi = {
  /** GET /api/transactions. Newest first (date desc, id desc); limit 1-500 keeps it bounded. */
  list: async (f: TransactionFilters) => txnList(await request("GET", "/api/transactions", { query: { ...f } })),
  /** One page plus how many rows match in all (X-Total-Count), for the page numbers. */
  page: async (f: TransactionFilters) => {
    const { data, total } = await requestWithTotal<Transaction[]>("GET", "/api/transactions", { query: { ...f } });
    const items = txnList(data);
    return { items, total: total ?? items.length };
  },
  recent: (limit: number) => transactionsApi.list({ limit }),
  get: async (id: number) => txn(await request("GET", `/api/transactions/${id}`)),
  /** POST (201). Body is TransactionIn; user_id is never sent. */
  create: async (b: TransactionInput) => txn(await request("POST", "/api/transactions", { body: b })),
  /** PUT = full replace with TransactionIn. */
  update: async (id: number, b: TransactionInput) => txn(await request("PUT", `/api/transactions/${id}`, { body: b })),
  /** DELETE (204). */
  remove: (id: number) => request<void>("DELETE", `/api/transactions/${id}`),
  /** POST /classify: the server's TF-IDF + Logistic Regression suggestion. Rate-limited per user. */
  classify: async (description: string) => expect<CategorySuggestion>(
    await request("POST", "/api/transactions/classify", { body: { description } }),
    (d) => typeof d?.category === "string" && num(d?.confidence) && typeof d?.requires_confirmation === "boolean"
      && Array.isArray(d?.alternatives)),
};

const STATUSES = ["pending", "approved", "rejected"];
const TYPES = ["accepted", "overridden", "manual"];
const strOrNull = (v: unknown) => v === null || typeof v === "string";
const isFeedback = (f: any) => num(f?.id) && num(f?.transaction_id) && typeof f?.description === "string"
  && typeof f?.final_category === "string" && strOrNull(f?.predicted_category) && (f?.confidence === null || num(f?.confidence))
  && TYPES.includes(f?.feedback_type) && STATUSES.includes(f?.status) && strOrNull(f?.model_version)
  && typeof f?.created_at === "string" && strOrNull(f?.reviewed_at) && strOrNull(f?.review_notes);
const feedbackList = <T,>(d: unknown) => expect<T[]>(d, (x) => Array.isArray(x) && x.every(isFeedback));

// backend/app/api/feedback.py. The client sends only transaction_id, final_category and feedback_type;
// user, original prediction, confidence and model version are derived on the server (extra fields are 422).
export const feedbackApi = {
  /** POST /api/classification-feedback (201). Stored as pending; 409 if already recorded, 422 if the type
   *  contradicts the server's own prediction, 404 for another user's transaction, 503 without a classifier. */
  record: (b: FeedbackInput) => request("POST", "/api/classification-feedback", { body: b }),
  /** GET /api/classification-feedback: the user's own feedback, newest first (limit 1-500). */
  mine: async (q: { status?: FeedbackStatus; limit: number }) =>
    feedbackList<Feedback>(await request("GET", "/api/classification-feedback", { query: q })),
};

// Reviewer-only routes. The server checks the role from the token's user on every call (403 otherwise);
// showing these screens is a convenience, never the authorization.
export const reviewApi = {
  /** GET /api/review/classification-feedback?status=pending|approved|rejected (default pending), oldest first. */
  queue: async (q: { status: FeedbackStatus; limit: number }) =>
    feedbackList<ReviewedFeedback>(await request("GET", "/api/review/classification-feedback", { query: q })),
  /** POST /api/review/classification-feedback/{id}: approve / reject a PENDING item. 403 for the submitter
   *  (self-review), 409 if another reviewer decided first, 404 unknown id. Audited on the server. */
  decide: async (id: number, b: ReviewInput) => expect<ReviewedFeedback>(
    await request("POST", `/api/review/classification-feedback/${id}`, { body: b }), isFeedback),
  /** GET /api/review/evidence: aggregate, read-only readiness counts (never activates anything). */
  evidence: async () => expect<ReviewEvidence>(await request("GET", "/api/review/evidence"),
    (d) => typeof d?.label === "string" && typeof d?.approved_feedback_progress === "string"
      && typeof d?.classification?.status === "string" && STATUSES.every((s) => num(d?.classification?.feedback_by_status?.[s]))
      && typeof d?.forecast?.status === "string" && typeof d?.models === "object" && d.models !== null),
};

/** A picked CSV: a native file uri (Android/iOS), or the browser File in the web preview. */
export interface PickedFile { name: string; size: number | null; uri: string; file?: Blob }

function uploadForm(f: PickedFile, sha256?: string) {
  const form = new FormData();
  if (f.file) form.append("file", f.file, f.name);
  // React Native uploads a file part from its uri. The type is fixed to text/csv: pickers report CSVs
  // inconsistently (e.g. text/comma-separated-values), and the server verifies the content anyway.
  else form.append("file", { uri: f.uri, name: f.name, type: "text/csv" } as unknown as Blob);
  if (sha256) form.append("file_sha256", sha256);
  return form;
}

const UPLOAD_TIMEOUT_MS = 60_000;

/**
 * backend/app/api/{transactions,budgets}.py import routes, shared by both kinds. The server parses
 * and validates every row (preview saves nothing); confirm re-sends the SAME file with the preview's
 * sha256, is re-validated, and is all-or-nothing. The app never interprets the CSV itself.
 */
export const importApi = {
  format: async (kind: ImportKind) => expect<ImportFormat>(await request("GET", `/api/${kind}/import/format`),
    (d) => Array.isArray(d?.columns) && num(d?.max_file_bytes) && num(d?.max_rows)),
  preview: async <T,>(kind: ImportKind, f: PickedFile) => expect<ImportPreview<T>>(
    await request("POST", `/api/${kind}/import/preview`, { body: uploadForm(f), timeoutMs: UPLOAD_TIMEOUT_MS }),
    (d) => typeof d?.file_sha256 === "string" && num(d?.total_rows) && num(d?.invalid_rows)
      && Array.isArray(d?.errors) && Array.isArray(d?.sample) && typeof d?.can_import === "boolean"),
  confirm: async (kind: ImportKind, f: PickedFile, sha256: string) => expect<ImportResult>(
    await request("POST", `/api/${kind}/import/confirm`, { body: uploadForm(f, sha256), timeoutMs: UPLOAD_TIMEOUT_MS }),
    (d) => num(d?.imported)),
};

/** The user's own data as CSV text (same columns the CSV import reads). backend/app/api/{transactions,budgets}.py */
export const exportApi = {
  transactions: () => requestText("/api/transactions/export", 60_000),
  budgets: () => requestText("/api/budgets/export", 60_000),
};

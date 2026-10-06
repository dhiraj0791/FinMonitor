// Mirrors backend/app/schemas (and frontend/src/types). Field names are the backend's; keep in sync.
// Money fields are Decimal on the server, serialized as JSON numbers. Dates are ISO strings.

export const CATEGORIES = [
  "Food", "Transportation", "Bills", "Shopping", "Entertainment", "Healthcare",
  "Rent", "Education", "Salary", "Investment", "Other",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const PAYMENT_METHODS = ["cash", "debit_card", "credit_card", "bank_transfer", "upi", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type TransactionType = "income" | "expense";

/** GET /api/auth/me, POST /api/auth/register (UserOut) */
export interface User {
  id: number;
  name: string;
  first_name: string | null;
  last_name: string | null;
  username: string | null;   // older accounts have none and sign in with their email
  email: string;
  role: "user" | "reviewer"; // display only; reviewer access is enforced on the server
  created_at: string;
  has_avatar: boolean;   // a profile photo exists (GET /api/auth/avatar)
}

/** POST /api/auth/register (step 2): the verification token comes from POST /api/auth/register/verify. */
export interface RegisterInput {
  first_name: string; last_name: string; email: string; username: string; password: string; verification_token: string;
}

/** POST /api/auth/login (Token). Register returns a User, not a token. */
export interface AuthResponse {
  access_token: string;
  token_type: "bearer";
}

/** TransactionOut. Note: the type field is `transaction_type`, not `type`. */
export interface Transaction {
  id: number;
  user_id: number;
  date: string; // YYYY-MM-DD
  description: string;
  amount: number; // always positive; direction comes from transaction_type
  transaction_type: TransactionType;
  category: Category;
  payment_method: PaymentMethod | null;
  created_at: string;
  updated_at: string;
}
/** TransactionIn: body for POST and PUT. user_id is never sent. */
export type TransactionInput = Pick<
  Transaction, "date" | "description" | "amount" | "transaction_type" | "category" | "payment_method"
>;

/** BudgetOut. One budget per category/month/year; Salary is rejected by the server. */
export interface Budget {
  id: number;
  user_id: number;
  category: Category;
  month: number; // 1-12
  year: number;
  budget_amount: number;
  created_at: string;
  updated_at: string;
}
export type BudgetInput = Pick<Budget, "category" | "month" | "year" | "budget_amount">;

/** PredictionOut. category "Total" holds the total-expense forecast of a run. */
export interface Prediction {
  id: number;
  category: string;
  prediction_month: number;
  prediction_year: number;
  predicted_amount: number;
  model_name: string;
  model_version: string;
  created_at: string;
}

/** GET /api/analytics/summary (SummaryOut) */
export interface AnalyticsSummary {
  total_income: number;
  total_expenses: number;
  total_savings: number;
  current_month_budget: number;
  top_spending_category: string | null;
}

/** Every backend error: {"error": {code, message, details}}. details is a field list for 422s. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details: { field: string; message: string }[] | unknown;
  };
}

// --- Dashboard (Phase 3) --------------------------------------------------------------------
// Mirrors backend/app/schemas/insights.py (OverviewOut) and schemas/monitoring.py (BudgetStatusOut).

/** complete = month over; in_progress = current month (values are "so far"); future = not started. */
export type PeriodState = "complete" | "in_progress" | "future";

/** change = current - previous; change_pct is null when previous is 0. */
export interface Change { previous: number; current: number; change: number; change_pct: number | null }

/** GET /api/analytics/overview?month&year (both default to the server's current month). */
export interface Overview {
  year: number;
  month: number;
  period_status: PeriodState;
  income: number;
  expenses: number;
  savings: number;
  savings_rate_pct: number | null; // null when the month has no income
  expense_transactions: number;
  average_transaction_amount: number | null;
  days_counted: number | null;
  average_daily_spending: number | null;
  /** Top 3 by actual spending (excludes future-dated entries), with share of that spending. */
  top_categories: { category: string; amount: number; share_pct: number }[];
  expenses_vs_previous_month: Change;
  monthly_average_expenses: number | null;
  /** Every category with actual spending this or last month (same definition as budget monitoring). */
  category_changes: ({ category: string } & Change)[];
  savings_summary: { current: number; previous: number; average: number | null; total: number; trend_vs_average: number | null };
}

/** Server-side thresholds decide this; the web shows "exceeded" vs everything else as "Within budget". */
export type BudgetState = "normal" | "warning" | "near_limit" | "exceeded";
export type ForecastVsBudget = "forecast_above_budget" | "forecast_within_budget" | "no_forecast";

export interface BudgetCategoryStatus {
  budget_id: number;
  category: Category;
  budget: number;
  spent: number; // actual spending so far, never a forecast
  remaining: number;
  variance: number;
  utilization_percentage: number;
  status: BudgetState;
  predicted: number | null;
  forecast_variance: number | null;
  forecast_status: ForecastVsBudget;
  forecast_model_version: string | null;
}

/** GET /api/budgets/status?month&year (default: the server's current month). */
export interface BudgetStatus {
  month: number;
  year: number;
  period_status: PeriodState;
  as_of: string;
  thresholds: { warning: number; near_limit: number; exceeded: number };
  categories: BudgetCategoryStatus[];
  /** Across budgeted categories only; null when the month has no budgets. */
  totals: {
    budget: number; spent: number; remaining: number; variance: number; utilization_percentage: number;
    status: BudgetState; predicted: number | null; forecast_variance: number | null; forecast_status: ForecastVsBudget;
  } | null;
}

// --- Transactions & classification (Phase 4) --------------------------------------------------

/** GET /api/transactions query (TransactionFilters). There is no server-side text search or
 *  payment-method filter; limit is 1-500 (default 100), results are date desc, id desc. */
export interface TransactionFilters {
  start_date?: string; // YYYY-MM-DD, inclusive
  end_date?: string;   // YYYY-MM-DD, inclusive
  category?: Category;
  transaction_type?: TransactionType;
  limit?: number;
  offset?: number;
}

/** POST /api/transactions/classify (ClassificationOut). TF-IDF + Logistic Regression on the server. */
export interface CategorySuggestion {
  category: Category;
  confidence: number;             // model probability of `category`, 0-1 (not accuracy)
  requires_confirmation: boolean; // confidence < confidence_threshold (server setting)
  confidence_threshold: number;
  alternatives: { category: Category; probability: number }[]; // top 3, best first (includes `category`)
  model_name: string;
  model_version: string;
}

/** POST /api/classification-feedback body (FeedbackIn, extra fields forbidden). The server derives
 *  the user, description, original prediction, confidence and model version itself. */
export type FeedbackType = "accepted" | "overridden" | "manual";
export interface FeedbackInput { transaction_id: number; final_category: Category; feedback_type: FeedbackType }

// --- Budgets & CSV import (Phase 5) -----------------------------------------------------------

/** Categories a budget may use: every Category except Salary (BudgetIn rejects it; the budget CSV too). */
export const BUDGET_CATEGORIES = CATEGORIES.filter((c) => c !== "Salary");

/** GET /{transactions|budgets}/import/format (ImportFormatOut). Generated from TransactionIn / BudgetIn.
 *  Note the transaction CSV column is `type` (mapped to transaction_type) and the budget column `amount`
 *  (mapped to budget_amount). */
export interface ImportFormat {
  columns: { name: string; required: boolean; description: string }[];
  allowed_values: Record<string, string[]>;
  max_file_bytes: number;
  max_rows: number;
  template_csv: string;
}

/** POST /{...}/import/preview (ImportPreviewOut). Nothing is saved. */
export interface ImportPreview<T> {
  filename: string;
  file_sha256: string;    // sent back on confirm: the server refuses a different file
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  errors: { row: number; field: string; message: string }[]; // row = spreadsheet row (header is 1); max 100 listed
  errors_truncated: boolean;
  sample: T[];            // first valid rows (up to 10), as they would be saved
  already_imported: { imported_at: string; row_count: number } | null; // transactions only
  can_import: boolean;
}

/** POST /{...}/import/confirm (ImportResultOut, 201). All rows saved or none. */
export interface ImportResult { import_id: number | null; imported: number; filename: string }

export type ImportKind = "transactions" | "budgets";

// --- Predictions & analytics (Phase 6) --------------------------------------------------------

/** The forecast total row's category (schemas: PredictionOut, ForecastCategory). */
export const TOTAL_CATEGORY = "Total";

/** POST /api/predictions/generate (PredictionGenerateResponse). Forecasts the server's CURRENT month
 *  from the user's complete past months; rows are stored only when status is "completed". */
export interface PredictionGenerateResponse {
  status: "completed" | "insufficient_history" | "training";
  message: string;                    // server text, shown as-is
  prediction_month: number;
  prediction_year: number;
  predictions: Prediction[];          // per category, largest first (never the Total row)
  total_predicted_amount: number | null;
  model_name: string | null;
  model_version: string | null;
  model_type: string | null;          // e.g. "random_forest", "moving_average_3" (chosen by the server)
  total_method: string | null;        // "sum_of_categories" or "direct:<model type>"
  history_months: number;             // logged months before the target month
  min_history_months: number;
}

/** GET /api/predictions/model. Untyped on the server (returns a dict); the shape below is read from
 *  services/prediction_service.model_info. The production model is chosen by the server only. */
export interface PredictionModelInfo {
  model_name: string;
  model_version: string;
  display_name: string;               // "Budget Predictor <version>"
  model_type: string;
  total_method: string;
  trained_at: string | null;
  min_history_months: number;
  inputs: string;
  offline_evaluation: {
    data: string;                     // "synthetic" | "training data"
    method: string;
    category_mae: number | null;
    total_mae: number | null;
    note: string;                     // "NOT your real forecast accuracy"
  };
}

/** GET /api/analytics/trends?months=2..36 (TrendPoint), oldest first, ending with the current month. */
export interface TrendPoint {
  year: number; month: number;
  logged: boolean;                    // any transaction that month
  complete: boolean;
  income: number; expenses: number; savings: number;
  savings_rate_pct: number | null;
  expenses_change: number | null; expenses_change_pct: number | null;
  monthly_average_expenses: number | null; // same on every point: average over all logged months
}

/** GET /api/analytics/recurring (RecurringOut): fixed rules over ~400 days; a pattern, not an obligation. */
export interface RecurringExpense {
  description: string; category: string; typical_amount: number; occurrences: number;
  first_date: string; last_date: string; typical_interval_days: number; skipped_months: number;
  next_expected: string; label: string; // "Potential recurring expense"
}

/** GET /api/analytics/anomalies?month&year (AnomalySummaryOut). Compared with the user's own history; not fraud detection. */
export interface AnomalySummary {
  year: number; month: number; period_status: PeriodState;
  flagged_count: number; summary: string; method: string;
  categories: {
    category: string; current: number; history_months: number;
    typical_mean: number | null; typical_std: number | null; threshold: number | null; z_score: number | null;
    status: "unusually_high" | "within_usual_range" | "insufficient_history";
  }[];
}

/** GET /api/analytics/budget-history?months=1..24 (BudgetMonthOut), oldest first; months without budgets
 *  are skipped. There is no overall status field: variance = actual - budget, plus how many categories exceeded. */
export interface BudgetMonth {
  year: number; month: number; period_status: PeriodState;
  budget: number; actual: number; variance: number; utilization_percentage: number;
  categories_budgeted: number; categories_exceeded: number;
}

// --- Classification feedback & review (Phase 7) -----------------------------------------------

export type FeedbackStatus = "pending" | "approved" | "rejected";

/** GET /api/classification-feedback (FeedbackOut): the signed-in user's own feedback, newest first.
 *  Everything except final_category / feedback_type is derived by the server (prediction, confidence,
 *  model version are re-computed from the saved transaction; long digit runs in the description are masked). */
export interface Feedback {
  id: number;
  transaction_id: number;
  description: string;                 // stored redacted ("####" for 4+ digit numbers)
  predicted_category: string | null;   // null when no classifier was available at record time
  final_category: string;
  confidence: number | null;           // 0-1, the model's probability for predicted_category
  feedback_type: FeedbackType;
  model_name: string | null;
  model_version: string | null;
  status: FeedbackStatus;
  created_at: string;
  reviewed_at: string | null;
  review_notes: string | null;
}

/** GET/POST /api/review/classification-feedback (ReviewedFeedbackOut): reviewer-only. */
export interface ReviewedFeedback extends Feedback { reviewed_by: number | null }

/** POST /api/review/classification-feedback/{id} body (ReviewIn, extra fields forbidden). The reviewer's
 *  identity comes from the JWT, never from the body. */
export interface ReviewInput { decision: "approved" | "rejected"; note?: string }

/** GET /api/review/evidence: an AGGREGATE readiness view (all users, read-only), not per-item evidence.
 *  Untyped on the server (a dict from services/evidence_service.readiness); only the fields the app
 *  reads are typed here. Metrics blocks that appear at "sufficient evidence" are not displayed. */
export interface ReviewEvidence {
  label: string;
  approved_feedback_progress: string;  // e.g. "3 / 50"
  decision_rule: string;
  classification: {
    status: string;                    // "insufficient evidence" | "early evidence" | "sufficient evidence for comparison"
    benchmark_rows: number;
    thresholds: { early: number; sufficient: number };
    feedback_by_status: Record<FeedbackStatus, number>;  // server counts across all users
    selection_bias_note: string;
    message?: string;
    override_rate: number | null;
    override_rate_note: string;
  };
  forecast: { status: string; stored_forecast_records: number; completed_months: number; message?: string };
  models: Record<string, { production: string | null; loaded: string | null; candidates: string[] }>;
}

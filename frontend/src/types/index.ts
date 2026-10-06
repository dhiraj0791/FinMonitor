// Mirrors backend/app/schemas. Keep in sync when the API changes.

export const CATEGORIES = [
  "Food", "Transportation", "Bills", "Shopping", "Entertainment", "Healthcare",
  "Rent", "Education", "Salary", "Investment", "Other",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const PAYMENT_METHODS = ["cash", "debit_card", "credit_card", "bank_transfer", "upi", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export type TransactionType = "income" | "expense";

export interface User {
  id: number;
  name: string;
  first_name: string | null;
  last_name: string | null;
  username: string | null;
  email: string;
  role: "user" | "reviewer"; // display only; every reviewer action is authorised on the server
  created_at: string;
  has_avatar: boolean;
}

export interface Transaction {
  id: number;
  user_id: number;
  date: string;
  description: string;
  amount: number;
  transaction_type: TransactionType;
  category: Category;
  payment_method: PaymentMethod | null;
  created_at: string;
  updated_at: string;
}
export type TransactionInput = Pick<
  Transaction,
  "date" | "description" | "amount" | "transaction_type" | "category" | "payment_method"
>;
export interface TransactionFilters {
  start_date?: string;
  end_date?: string;
  category?: Category;
  transaction_type?: TransactionType;
  limit?: number;   // page size
  offset?: number;  // rows to skip
}

/** Suggestion from POST /api/transactions/classify. confidence is a model probability, NOT accuracy. */
export interface CategorySuggestion {
  category: Category;
  confidence: number;
  requires_confirmation: boolean;
  confidence_threshold: number;
  alternatives: { category: Category; probability: number }[];
  model_name: string;
  model_version: string;
}

export interface Budget {
  id: number;
  category: Category;
  month: number;
  year: number;
  budget_amount: number;
}
export type BudgetInput = Omit<Budget, "id">;

export interface Summary {
  total_income: number;
  total_expenses: number;
  total_savings: number;
  current_month_budget: number;
  top_spending_category: string | null;
}
export interface MonthlyPoint {
  year: number;
  month: number;
  income: number;
  expenses: number;
}
export interface CategoryPoint {
  category: string;
  total: number;
}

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
export interface PredictionGenerateResponse {
  status: "completed" | "insufficient_history" | "training";
  message: string;
  prediction_month: number;
  prediction_year: number;
  predictions: Prediction[];
  total_predicted_amount: number | null;
  model_name: string | null;
  model_version: string | null;
  model_type: string | null;
  total_method: string | null;
  history_months: number;
  min_history_months: number;
}

/** Category name used by the backend for the total-expense forecast row. */
export const TOTAL_CATEGORY = "Total";

// --- Phase 4: forecast vs actual, budget monitoring ---------------------------------------
// Sign convention: error = actual - predicted (positive = spent more than forecast).

export interface ForecastComparison {
  prediction_id: number;
  category: string;
  prediction_month: number;
  prediction_year: number;
  predicted_amount: number;
  status: "evaluated" | "pending" | "no_data";
  actual_amount: number | null;
  error: number | null;
  absolute_error: number | null;
  percentage_error: number | null;
  model_name: string;
  model_version: string;
  created_at: string;
}
export interface ForecastEvaluation {
  as_of: string;
  last_complete_month: string;
  results: ForecastComparison[];
}
export interface ErrorMetrics {
  n: number;
  mae: number;
  rmse: number;
  mean_error: number;
  mape: number | null;
  mape_n: number;
}
export interface EvaluationSummary {
  source: string;
  as_of: string;
  note: string;
  forecasts_considered: number;
  category_level: ErrorMetrics | null;
  total_level: ErrorMetrics | null;
  by_category: (ErrorMetrics & { key: string })[];
  by_month: (ErrorMetrics & { key: string })[];
  model_versions: string[];
}

export type BudgetState = "normal" | "warning" | "near_limit" | "exceeded";
export type ForecastVsBudget = "forecast_above_budget" | "forecast_within_budget" | "no_forecast";
export interface BudgetCategoryStatus {
  budget_id: number;
  category: Category;
  budget: number;
  spent: number;
  remaining: number;
  utilization_percentage: number;
  status: BudgetState;
  predicted: number | null;
  forecast_status: ForecastVsBudget;
  forecast_model_version: string | null;
  variance: number;                 // spent - budget (positive = over budget)
  forecast_variance: number | null; // predicted - budget
}
export interface BudgetStatus {
  month: number;
  year: number;
  period_status: "complete" | "in_progress" | "future";
  as_of: string;
  thresholds: { warning: number; near_limit: number; exceeded: number };
  categories: BudgetCategoryStatus[];
  totals: {
    budget: number; spent: number; remaining: number; utilization_percentage: number;
    status: BudgetState; predicted: number | null; forecast_status: ForecastVsBudget;
    variance: number; forecast_variance: number | null;
  } | null;
}

// --- Phase 5: classification feedback & review --------------------------------------------
export type FeedbackType = "accepted" | "overridden" | "manual";
export type FeedbackStatus = "pending" | "approved" | "rejected";
export interface Feedback {
  id: number;
  transaction_id: number;
  description: string;
  predicted_category: string | null;
  final_category: string;
  confidence: number | null;
  feedback_type: FeedbackType;
  model_name: string | null;
  model_version: string | null;
  status: FeedbackStatus;
  created_at: string;
  reviewed_at: string | null;
  review_notes: string | null;
  reviewed_by?: number | null;
}
export interface FeedbackAnalytics {
  total_feedback: number;
  with_suggestion: number;
  accepted: number;
  overridden: number;
  manual: number;
  override_rate: number | null;
  average_confidence_accepted: number | null;
  average_confidence_overridden: number | null;
  overrides_by_predicted_category: Record<string, number>;
  overrides_by_model_version: Record<string, { accepted: number; overridden: number; override_rate: number | null }>;
  by_status: Record<string, number>;
  confidence_bins: { bin: string; accepted: number; overridden: number; override_rate: number | null }[];
  calibration: { n: number; sufficient: boolean; message?: string; brier_score?: number };
}
export interface ModelVersionInfo {
  version: string;
  role: "production" | "candidate";
  trained_at: string | null;
  evaluation: string;
  [metric: string]: unknown;
}
export interface ModelStatus {
  models: Record<string, { setting: string; production_version: string; loaded_version: string | null; versions: ModelVersionInfo[] }>;
  activation: string;
}

// --- Phase 6: advanced analytics & evidence ------------------------------------------------
export type PeriodState = "complete" | "in_progress" | "future";
export interface Change { previous: number; current: number; change: number; change_pct: number | null }
export interface Overview {
  year: number; month: number; period_status: PeriodState;
  income: number; expenses: number; savings: number; savings_rate_pct: number | null;
  expense_transactions: number; average_transaction_amount: number | null;
  days_counted: number | null; average_daily_spending: number | null;
  top_categories: { category: string; amount: number; share_pct: number }[];
  expenses_vs_previous_month: Change;
  monthly_average_expenses: number | null;
  category_changes: ({ category: string } & Change)[];
  savings_summary: { current: number; previous: number; average: number | null; total: number; trend_vs_average: number | null };
}
export interface TrendPoint {
  year: number; month: number; logged: boolean; complete: boolean;
  income: number; expenses: number; savings: number; savings_rate_pct: number | null;
  expenses_change: number | null; expenses_change_pct: number | null;
  monthly_average_expenses: number | null;
}
export interface RecurringExpense {
  description: string; category: string; typical_amount: number; occurrences: number;
  first_date: string; last_date: string; typical_interval_days: number; skipped_months: number;
  next_expected: string; label: string;
}
export interface AnomalySummary {
  year: number; month: number; period_status: PeriodState; flagged_count: number; summary: string; method: string;
  categories: { category: string; current: number; history_months: number; typical_mean: number | null;
    typical_std: number | null; threshold: number | null; z_score: number | null;
    status: "unusually_high" | "within_usual_range" | "insufficient_history" }[];
}
export interface BudgetMonth {
  year: number; month: number; period_status: PeriodState; budget: number; actual: number; variance: number;
  utilization_percentage: number; categories_budgeted: number; categories_exceeded: number;
}
export interface PredictorInfo {
  model_name: string; model_version: string; display_name: string; model_type: string | null;
  total_method: string | null; trained_at: string | null; min_history_months: number; inputs: string;
  offline_evaluation: { data: string; method: string; category_mae: number | null; total_mae: number | null; note: string };
}
export interface RealMetric { n: number; mae: number; rmse: number; bias: number; mape: number | null; meaningful: boolean; [k: string]: unknown }
// eslint-free loose typing for the internal evidence view (read-only)
export interface Evidence {
  label: string; approved_feedback_progress: string; decision_rule: string;
  models: Record<string, { production: string; loaded: string | null; candidates: string[] }>;
  classification: {
    status: string; benchmark_rows: number; thresholds: { early: number; sufficient: number };
    feedback_by_status: Record<string, number>;
    benchmark_composition: { approved_feedback: number; approved_without_prediction: number; by_feedback_type: Record<string, number>;
      duplicates_removed?: number; conflicts_removed?: number };
    selection_bias_note: string; message?: string;
    stored_prediction_metrics: { accuracy: number; precision_macro: number; recall_macro: number; f1_macro: number; f1_weighted: number } | null;
    confidence_buckets: { bin: string; accepted: number; overridden: number; override_rate: number | null }[];
    override_rate: number | null; override_rate_note: string;
    calibration: { n: number; sufficient: boolean; message?: string; brier_score?: number };
  };
  forecast: {
    status: string; stored_forecast_records: number; completed_months: number; evaluated_records: number;
    evaluated_category_forecasts: number; thresholds: { completed_months: number; early: number; sufficient: number };
    message?: string; source: string;
    category_overall?: RealMetric[]; total_overall?: RealMetric[]; by_category?: RealMetric[];
    by_month?: RealMetric[]; by_model_version?: RealMetric[];
  };
}

// CSV import: one shape for transactions and budgets. The format (columns, limits, template) always
// comes from the backend (GET /import/format), so the UI never holds its own copy of the CSV schema.
export interface ImportColumn { name: string; required: boolean; description: string }
export interface ImportFormat {
  columns: ImportColumn[];
  allowed_values: Record<string, string[]>;
  max_file_bytes: number;
  max_rows: number;
  template_csv: string;
}
export interface ImportRowError { row: number; field: string; message: string }
export interface ImportPreview<T> {
  filename: string;
  file_sha256: string;
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  errors: ImportRowError[];
  errors_truncated: boolean;
  sample: T[];
  already_imported: { imported_at: string; row_count: number } | null;
  can_import: boolean;
}
export interface ImportResult { import_id: number | null; imported: number; filename: string }

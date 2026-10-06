"""Forecast-vs-actual evaluation and budget monitoring responses.

Sign convention everywhere: error = actual - predicted
    positive -> actual spending was HIGHER than forecast (under-forecast)
    negative -> actual spending was LOWER than forecast  (over-forecast)
"""

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel

from app.schemas.common import Money

EvaluationStatus = Literal["evaluated", "pending", "no_data"]
BudgetState = Literal["normal", "warning", "near_limit", "exceeded"]
ForecastVsBudget = Literal["forecast_above_budget", "forecast_within_budget", "no_forecast"]
PeriodState = Literal["complete", "in_progress", "future"]


class ForecastComparison(BaseModel):
    prediction_id: int
    category: str                       # an expense category, or "Total"
    prediction_month: int
    prediction_year: int
    predicted_amount: Money
    # status: evaluated = month complete and logged; pending = month not over yet;
    #         no_data = month complete but the user logged no transactions at all (unknown, not ₹0)
    status: EvaluationStatus
    actual_amount: Money | None = None
    error: Money | None = None          # actual - predicted
    absolute_error: Money | None = None
    percentage_error: float | None = None  # |error| / actual * 100; null when actual is 0
    model_name: str                     # as stored when the forecast was made, never rewritten
    model_version: str
    created_at: datetime


class ForecastEvaluationOut(BaseModel):
    as_of: date                         # actuals include transactions up to this date
    last_complete_month: str            # "YYYY-MM"
    results: list[ForecastComparison]


class ErrorMetrics(BaseModel):
    n: int
    mae: float
    rmse: float
    mean_error: float                   # average signed error (actual - predicted): bias
    mape: float | None                  # over forecasts whose actual > 0; null if none
    mape_n: int


class GroupMetrics(ErrorMetrics):
    key: str                            # a category, or "YYYY-MM"


class EvaluationSummaryOut(BaseModel):
    source: Literal["stored_forecasts_vs_actual_spending"] = "stored_forecasts_vs_actual_spending"
    as_of: date
    note: str
    forecasts_considered: int           # latest forecast per (month, category, model version)
    category_level: ErrorMetrics | None
    total_level: ErrorMetrics | None
    by_category: list[GroupMetrics] = []   # category-level forecasts per category
    by_month: list[GroupMetrics] = []      # total forecasts per month (trend over time)
    model_versions: list[str]


class BudgetCategoryStatus(BaseModel):
    budget_id: int
    category: str
    budget: Money
    spent: Money                        # actual spending so far (never a forecast)
    remaining: Money                    # budget - spent; negative when over budget
    variance: Money                     # spent - budget; positive = over budget (= -remaining)
    utilization_percentage: float
    status: BudgetState                 # actual vs budget
    predicted: Money | None = None      # latest stored forecast for this month, if any
    forecast_variance: Money | None = None  # predicted - budget; positive = forecast above budget
    forecast_status: ForecastVsBudget   # forecast vs budget, separate from `status`
    forecast_model_version: str | None = None


class BudgetTotals(BaseModel):
    """Across budgeted categories only, so spending and budget cover the same categories."""

    budget: Money
    spent: Money
    remaining: Money
    variance: Money
    utilization_percentage: float
    status: BudgetState
    predicted: Money | None = None      # sum of forecasts for budgeted categories (all must exist)
    forecast_variance: Money | None = None
    forecast_status: ForecastVsBudget


class BudgetThresholds(BaseModel):
    warning: float
    near_limit: float
    exceeded: float


class BudgetStatusOut(BaseModel):
    month: int
    year: int
    period_status: PeriodState
    as_of: date
    thresholds: BudgetThresholds
    categories: list[BudgetCategoryStatus]
    totals: BudgetTotals | None         # null when the month has no budgets

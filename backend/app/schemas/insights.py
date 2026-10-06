"""Advanced financial analytics responses (Phase 6). All values come from the user's own data.

Sign conventions:  change = current - previous  (positive = increased)
                   variance = actual - budget    (positive = over budget)
"""

import datetime as dt
from typing import Literal

from pydantic import BaseModel

from app.schemas.common import Money

PeriodState = Literal["complete", "in_progress", "future"]


class Change(BaseModel):
    previous: Money
    current: Money
    change: Money
    change_pct: float | None  # null when the previous value is 0 (no meaningful %)


class CategoryShare(BaseModel):
    category: str
    amount: Money
    share_pct: float


class CategoryChange(BaseModel):
    category: str
    previous: Money
    current: Money
    change: Money
    change_pct: float | None


class SavingsSummary(BaseModel):
    current: Money
    previous: Money
    average: Money | None            # average monthly savings over all logged months up to this one; null if none
    total: Money                     # total savings over all logged months up to this one
    trend_vs_average: Money | None   # current - average


class OverviewOut(BaseModel):
    year: int
    month: int
    period_status: PeriodState
    income: Money
    expenses: Money
    savings: Money
    savings_rate_pct: float | None   # (income - expenses) / income * 100; null when income is 0
    expense_transactions: int
    average_transaction_amount: Money | None
    days_counted: int | None
    average_daily_spending: Money | None
    top_categories: list[CategoryShare]
    expenses_vs_previous_month: Change
    monthly_average_expenses: Money | None    # average expenses per logged month, over all months up to this one
    category_changes: list[CategoryChange]
    savings_summary: SavingsSummary


class TrendPoint(BaseModel):
    year: int
    month: int
    logged: bool          # any transaction that month; unlogged months are excluded from averages
    complete: bool
    income: Money
    expenses: Money
    savings: Money
    savings_rate_pct: float | None
    expenses_change: Money | None
    expenses_change_pct: float | None
    monthly_average_expenses: Money | None    # same value on every point: the average over all logged months


class RecurringOut(BaseModel):
    description: str
    category: str
    typical_amount: Money
    occurrences: int
    first_date: dt.date
    last_date: dt.date
    typical_interval_days: int
    skipped_months: int
    next_expected: dt.date
    label: str


class AnomalyOut(BaseModel):
    category: str
    current: Money
    history_months: int
    typical_mean: Money | None
    typical_std: Money | None
    threshold: Money | None
    z_score: float | None
    status: Literal["unusually_high", "within_usual_range", "insufficient_history"]


class AnomalySummaryOut(BaseModel):
    year: int
    month: int
    period_status: PeriodState
    flagged_count: int
    summary: str
    method: str
    categories: list[AnomalyOut]


class BudgetMonthOut(BaseModel):
    year: int
    month: int
    period_status: PeriodState
    budget: Money
    actual: Money
    variance: Money               # actual - budget
    utilization_percentage: float
    categories_budgeted: int
    categories_exceeded: int

"""Budget monitoring: actual spending vs budget, and (separately) forecast vs budget.

Deterministic rules only. Nothing here changes a budget or retrains a model.
"""

from datetime import date
from decimal import Decimal

from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.models.enums import Category
from app.models import Budget, Prediction
from app.repositories import budget_repository, prediction_repository, transaction_repository
from app.repositories.transaction_repository import MonthlyActuals
from app.schemas.monitoring import (
    BudgetCategoryStatus, BudgetState, BudgetStatusOut, BudgetThresholds, BudgetTotals, ForecastVsBudget,
)
from app.utils.periods import month_bounds, month_status


def budget_state(utilization: Decimal, s: Settings) -> BudgetState:
    """< warning: normal | < near_limit: warning | < exceeded: near_limit | >= exceeded: exceeded."""
    if utilization >= Decimal(str(s.BUDGET_EXCEEDED_PCT)):
        return "exceeded"
    if utilization >= Decimal(str(s.BUDGET_NEAR_LIMIT_PCT)):
        return "near_limit"
    if utilization >= Decimal(str(s.BUDGET_WARNING_PCT)):
        return "warning"
    return "normal"


def forecast_state(predicted: Decimal | None, budget: Decimal) -> ForecastVsBudget:
    if predicted is None:
        return "no_forecast"
    return "forecast_above_budget" if predicted > budget else "forecast_within_budget"


def _utilization(spent: Decimal, budget: Decimal) -> Decimal:
    return spent / budget * 100  # budget > 0 is enforced by schema and a DB check constraint


def status(db: Session, user_id: int, month: int, year: int, category: str | None = None,
           today: date | None = None) -> BudgetStatusOut:
    today = today or date.today()
    budgets = [b for b in budget_repository.list_for_user(db, user_id, month, year)
               if category is None or b.category == category]
    # One aggregate query for the month; future-dated transactions are excluded (as_of=today).
    start, end = month_bounds(year, month)
    actuals = transaction_repository.monthly_actuals(db, user_id, start, end, as_of=today)
    run = prediction_repository.latest_run(db, user_id, month, year)
    return build_status(month, year, budgets, actuals, run, today)


def build_status(month: int, year: int, budgets: list[Budget], actuals: MonthlyActuals, run: list[Prediction],
                 today: date) -> BudgetStatusOut:
    """Pure calculation for one month from already-loaded data (no queries). Used by `status`
    and by budget history, which loads a whole window of months at once."""
    settings = get_settings()
    budgets = [b for b in budgets if b.category != Category.SALARY]
    run_by_category = {p.category: p for p in run}

    rows = []
    for b in sorted(budgets, key=lambda b: b.category):
        spent = actuals.spending.get((year, month, b.category), Decimal("0"))
        util = _utilization(spent, b.budget_amount)
        forecast = run_by_category.get(b.category)
        rows.append(BudgetCategoryStatus(
            budget_id=b.id, category=b.category, budget=b.budget_amount, spent=spent,
            remaining=b.budget_amount - spent, variance=spent - b.budget_amount,
            utilization_percentage=round(float(util), 2), status=budget_state(util, settings),
            predicted=forecast.predicted_amount if forecast else None,
            forecast_variance=(forecast.predicted_amount - b.budget_amount) if forecast else None,
            forecast_status=forecast_state(forecast.predicted_amount if forecast else None, b.budget_amount),
            forecast_model_version=forecast.model_version if forecast else None,
        ))

    totals = None
    if rows:
        budget = sum((r.budget for r in rows), Decimal("0"))
        spent = sum((r.spent for r in rows), Decimal("0"))
        util = _utilization(spent, budget)
        # Only comparable when every budgeted category has a forecast in the same run.
        predicted = (sum((r.predicted for r in rows), Decimal("0"))  # type: ignore[misc]
                     if all(r.predicted is not None for r in rows) else None)
        totals = BudgetTotals(budget=budget, spent=spent, remaining=budget - spent, variance=spent - budget,
                              utilization_percentage=round(float(util), 2), status=budget_state(util, settings),
                              predicted=predicted, forecast_status=forecast_state(predicted, budget),
                              forecast_variance=(predicted - budget) if predicted is not None else None)

    return BudgetStatusOut(
        month=month, year=year, period_status=month_status(year, month, today), as_of=today,
        thresholds=BudgetThresholds(warning=settings.BUDGET_WARNING_PCT, near_limit=settings.BUDGET_NEAR_LIMIT_PCT,
                                    exceeded=settings.BUDGET_EXCEEDED_PCT),
        categories=rows, totals=totals,
    )


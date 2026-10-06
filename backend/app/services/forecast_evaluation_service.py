"""Forecast vs actual: stored Phase 3 forecasts scored against the user's real transactions.

Derived on every request from two sources of truth (predictions + transactions); nothing is
stored, so results can't go stale when a transaction is edited later. This is the APP's real
forecast accuracy for this user. It is never mixed with the offline Phase 3 backtest metrics,
which come from synthetic data.
"""

import math
from datetime import date
from decimal import Decimal

from sqlalchemy.orm import Session

from app.ml.preprocessing.feature_engineering import TOTAL
from app.models import Prediction
from app.repositories import prediction_repository, transaction_repository
from app.repositories.transaction_repository import MonthlyActuals
from app.schemas.monitoring import (
    ErrorMetrics, EvaluationSummaryOut, ForecastComparison, ForecastEvaluationOut, GroupMetrics,
)
from app.utils.periods import month_bounds, month_status, shift_month


def _actuals_for(db: Session, user_id: int, preds: list[Prediction], today: date) -> MonthlyActuals:
    """One aggregate query covering every completed month that the forecasts refer to."""
    months = sorted({(p.prediction_year, p.prediction_month) for p in preds
                     if month_status(p.prediction_year, p.prediction_month, today) == "complete"})
    if not months:
        return MonthlyActuals()
    return transaction_repository.monthly_actuals(
        db, user_id, month_bounds(*months[0])[0], month_bounds(*months[-1])[1], as_of=today)


def compare(p: Prediction, actuals: MonthlyActuals, today: date) -> ForecastComparison:
    """Match one forecast to actual spending for the same user (guaranteed by the caller's
    user-scoped queries), category, month and year."""
    base = dict(prediction_id=p.id, category=p.category, prediction_month=p.prediction_month,
                prediction_year=p.prediction_year, predicted_amount=p.predicted_amount,
                model_name=p.model_name, model_version=p.model_version, created_at=p.created_at)
    key = (p.prediction_year, p.prediction_month)
    if month_status(*key, today) != "complete":
        return ForecastComparison(status="pending", **base)      # never score an unfinished month
    if key not in actuals.logged_months:
        return ForecastComparison(status="no_data", **base)      # nothing logged: unknown, not ₹0

    # Total = sum of expense categories for the month. Never the stored "Total" forecast row,
    # and category rows and the Total row are never added together.
    actual = actuals.total(*key) if p.category == TOTAL else actuals.spending.get((*key, p.category), Decimal("0"))
    error = actual - p.predicted_amount
    return ForecastComparison(
        status="evaluated", actual_amount=actual, error=error, absolute_error=abs(error),
        percentage_error=round(float(abs(error) / actual * 100), 2) if actual > 0 else None,
        **base,
    )


def evaluate(
    db: Session, user_id: int, month: int | None = None, year: int | None = None, category: str | None = None,
    model_version: str | None = None, today: date | None = None, limit: int | None = None, offset: int = 0,
) -> ForecastEvaluationOut:
    today = today or date.today()
    preds = prediction_repository.list_for_user(db, user_id, month, year, category, model_version, limit, offset)
    actuals = _actuals_for(db, user_id, preds, today)
    last_y, last_m = shift_month(today.year, today.month, -1)
    return ForecastEvaluationOut(as_of=today, last_complete_month=f"{last_y}-{last_m:02d}",
                                 results=[compare(p, actuals, today) for p in preds])


def error_metrics(rows: list[ForecastComparison]) -> ErrorMetrics | None:
    if not rows:
        return None
    errors = [float(r.error) for r in rows]  # type: ignore[arg-type]
    pct = [r.percentage_error for r in rows if r.percentage_error is not None]
    return ErrorMetrics(
        n=len(errors),
        mae=round(sum(abs(e) for e in errors) / len(errors), 2),
        rmse=round(math.sqrt(sum(e * e for e in errors) / len(errors)), 2),
        mean_error=round(sum(errors) / len(errors), 2),
        mape=round(sum(pct) / len(pct), 2) if pct else None,
        mape_n=len(pct),
    )


def _grouped(rows: list[ForecastComparison], key) -> list[GroupMetrics]:  # type: ignore[no-untyped-def]
    groups: dict[str, list[ForecastComparison]] = {}
    for r in rows:
        groups.setdefault(key(r), []).append(r)
    return [GroupMetrics(key=k, **error_metrics(v).model_dump()) for k, v in sorted(groups.items())]  # type: ignore[union-attr]


def summary(db: Session, user_id: int, model_version: str | None = None, today: date | None = None) -> EvaluationSummaryOut:
    """Historical accuracy over completed, logged months. Clicking "generate" several times for one
    month must not weight that month more, so only the LATEST forecast per
    (month, category, model version) counts. Category rows and Total rows are scored separately."""
    ev = evaluate(db, user_id, model_version=model_version, today=today)
    latest: dict[tuple, ForecastComparison] = {}
    for r in ev.results:  # newest first
        if r.status == "evaluated":
            latest.setdefault((r.prediction_year, r.prediction_month, r.category, r.model_version), r)
    rows = list(latest.values())
    return EvaluationSummaryOut(
        as_of=ev.as_of,
        note=("Your stored forecasts compared with your actual spending in completed months. "
              "Separate from the model's offline test results on synthetic data."),
        forecasts_considered=len(rows),
        category_level=error_metrics([r for r in rows if r.category != TOTAL]),
        total_level=error_metrics([r for r in rows if r.category == TOTAL]),
        by_category=_grouped([r for r in rows if r.category != TOTAL], lambda r: r.category),
        by_month=_grouped([r for r in rows if r.category == TOTAL],
                          lambda r: f"{r.prediction_year}-{r.prediction_month:02d}"),
        model_versions=sorted({r.model_version for r in rows}),
    )

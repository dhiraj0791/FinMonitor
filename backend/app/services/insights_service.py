"""Advanced financial analytics for ONE user (their own data only; no cross-user comparison).

Reuses the existing aggregates:
  * income / expenses per month   -> transaction_repository.monthly_totals (by transaction type)
  * spending per category & month -> transaction_repository.monthly_actuals (expenses excl. Salary,
                                     same definition as forecasts and budgets)
  * budgets                       -> budget_monitoring_service.status
A month with no transactions at all is "not logged" (unknown) and is left out of averages,
matching the missing-month rule used by the forecasting model.
"""

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.insights import anomalies, recurring
from app.repositories import budget_repository, prediction_repository
from app.repositories import transaction_repository as txn_repo
from app.schemas.insights import (
    AnomalyOut, AnomalySummaryOut, BudgetMonthOut, CategoryChange, CategoryShare, Change, OverviewOut,
    RecurringOut, SavingsSummary, TrendPoint,
)
from app.services import budget_monitoring_service
from app.utils.periods import month_bounds, month_status, shift_month

ZERO = Decimal("0")
CENT = Decimal("0.01")


def pct_change(previous: Decimal, current: Decimal) -> float | None:
    """(current - previous) / previous * 100, or None when previous is 0 (undefined)."""
    return round(float((current - previous) / previous * 100), 2) if previous else None


def savings_rate(income: Decimal, expenses: Decimal) -> float | None:
    return round(float((income - expenses) / income * 100), 2) if income > 0 else None


def _avg(values: list[Decimal]) -> Decimal | None:
    return (sum(values, ZERO) / len(values)).quantize(CENT) if values else None


def _months_back(year: int, month: int, n: int) -> list[tuple[int, int]]:
    """The n months before (year, month), most recent first."""
    return [shift_month(year, month, -k) for k in range(1, n + 1)]


def _totals(db: Session, user_id: int, first: tuple[int, int], last: tuple[int, int]) -> dict[tuple[int, int], tuple[Decimal, Decimal]]:
    start, _ = month_bounds(*first)
    _, end = month_bounds(*last)
    rows = txn_repo.monthly_totals(db, user_id, start, end - timedelta(days=1))
    return {(y, m): (inc, exp) for y, m, inc, exp in rows}


def overview(db: Session, user_id: int, year: int, month: int, today: date | None = None) -> OverviewOut:
    today = today or date.today()
    start, end = month_bounds(year, month)
    status = month_status(year, month, today)
    earliest = shift_month(year, month, -6)
    totals = _totals(db, user_id, earliest, (year, month))
    income, expenses = totals.get((year, month), (ZERO, ZERO))
    prev_ym = shift_month(year, month, -1)
    prev_income, prev_expenses = totals.get(prev_ym, (ZERO, ZERO))

    stats = txn_repo.type_stats(db, user_id, start, end)
    n_exp = stats.get("expense", (0, ZERO))[0]
    if status == "future":
        days = None
    else:
        days = ((min(today, end - timedelta(days=1)) - start).days + 1) if status == "in_progress" else (end - start).days

    actuals = txn_repo.monthly_actuals(db, user_id, month_bounds(*prev_ym)[0], end, as_of=today)
    cur_cat = {c: v for (y, m, c), v in actuals.spending.items() if (y, m) == (year, month)}
    prev_cat = {c: v for (y, m, c), v in actuals.spending.items() if (y, m) == prev_ym}
    cat_total = sum(cur_cat.values(), ZERO)
    top = sorted(cur_cat.items(), key=lambda kv: kv[1], reverse=True)[:3]

    savings = income - expenses
    # Savings over EVERY logged month up to the selected one (not only the last few).
    all_totals = list(_totals(db, user_id, (2000, 1), (year, month)).values())
    all_sav = [i - e for i, e in all_totals]
    avg_sav = _avg(all_sav)

    return OverviewOut(
        year=year, month=month, period_status=status, income=income, expenses=expenses, savings=savings,
        savings_rate_pct=savings_rate(income, expenses), expense_transactions=n_exp,
        average_transaction_amount=(expenses / n_exp).quantize(CENT) if n_exp else None,
        days_counted=days, average_daily_spending=(expenses / days).quantize(CENT) if days else None,
        top_categories=[CategoryShare(category=c, amount=v, share_pct=round(float(v / cat_total * 100), 2)) for c, v in top],
        expenses_vs_previous_month=Change(previous=prev_expenses, current=expenses, change=expenses - prev_expenses,
                                          change_pct=pct_change(prev_expenses, expenses)),
        monthly_average_expenses=_avg([e for _, e in all_totals]),   # every logged month up to this one
        category_changes=[
            CategoryChange(category=c, previous=prev_cat.get(c, ZERO), current=cur_cat.get(c, ZERO),
                           change=cur_cat.get(c, ZERO) - prev_cat.get(c, ZERO),
                           change_pct=pct_change(prev_cat.get(c, ZERO), cur_cat.get(c, ZERO)))
            for c in sorted(set(cur_cat) | set(prev_cat))
        ],
        savings_summary=SavingsSummary(current=savings, previous=prev_income - prev_expenses, average=avg_sav,
                                       total=sum(all_sav, ZERO),
                                       trend_vs_average=(savings - avg_sav) if avg_sav is not None else None),
    )


def trends(db: Session, user_id: int, months: int = 12, today: date | None = None) -> list[TrendPoint]:
    """Month by month, oldest first, ending with the current month."""
    today = today or date.today()
    last = (today.year, today.month)
    window = list(reversed([last, *_months_back(*last, months - 1)]))
    totals = _totals(db, user_id, window[0], last)
    # The monthly average covers EVERY logged month up to now, not just the months shown.
    monthly_avg = _avg([e for _, e in _totals(db, user_id, (2000, 1), last).values()])
    points, prev = [], None
    for i, ym in enumerate(window):
        logged = ym in totals
        inc, exp = totals.get(ym, (ZERO, ZERO))
        points.append(TrendPoint(
            year=ym[0], month=ym[1], logged=logged, complete=month_status(*ym, today) == "complete",
            income=inc, expenses=exp, savings=inc - exp, savings_rate_pct=savings_rate(inc, exp),
            expenses_change=(exp - prev) if logged and prev is not None else None,
            expenses_change_pct=pct_change(prev, exp) if logged and prev is not None else None,
            monthly_average_expenses=monthly_avg,
        ))
        prev = exp if logged else None
    return points


def recurring_expenses(db: Session, user_id: int, today: date | None = None) -> list[RecurringOut]:
    today = today or date.today()
    rows = txn_repo.expenses_between(db, user_id, today - timedelta(days=400), today)
    found = recurring.detect([recurring.Expense(d, desc, a, c) for d, desc, a, c in rows])
    return [RecurringOut(**r.__dict__) for r in found]


def unusual_spending(db: Session, user_id: int, year: int, month: int, today: date | None = None) -> AnomalySummaryOut:
    today = today or date.today()
    s = get_settings()
    history_yms = _months_back(year, month, s.ANOMALY_HISTORY_MONTHS)
    first = history_yms[-1]
    actuals = txn_repo.monthly_actuals(db, user_id, month_bounds(*first)[0], month_bounds(year, month)[1], as_of=today)
    logged_history = [ym for ym in history_yms if ym in actuals.logged_months]
    current = {c: v for (y, m, c), v in actuals.spending.items() if (y, m) == (year, month)}

    results = [
        anomalies.assess(cat, value, [actuals.spending.get((*ym, cat), ZERO) for ym in logged_history],
                         s.ANOMALY_STD_MULTIPLIER, s.ANOMALY_MIN_RELATIVE_INCREASE, s.ANOMALY_MIN_HISTORY_MONTHS)
        for cat, value in sorted(current.items())
    ]
    flagged = [r for r in results if r.status == "unusually_high"]
    summary = (f"{len(flagged)} categor{'y shows' if len(flagged) == 1 else 'ies show'} unusually high spending "
               f"this month compared with your recent history." if flagged
               else "No category shows unusually high spending compared with your recent history.")
    return AnomalySummaryOut(
        year=year, month=month, period_status=month_status(year, month, today), flagged_count=len(flagged), summary=summary,
        method=(f"Flagged when the month's spending exceeds both mean + {s.ANOMALY_STD_MULTIPLIER:g}×std and "
                f"{(1 + s.ANOMALY_MIN_RELATIVE_INCREASE) * 100:.0f}% of the mean of up to {s.ANOMALY_HISTORY_MONTHS} "
                f"previous logged months (needs {s.ANOMALY_MIN_HISTORY_MONTHS}+)."),
        categories=[AnomalyOut(**r.__dict__) for r in results],
    )


def budget_history(db: Session, user_id: int, months: int = 6, today: date | None = None) -> list[BudgetMonthOut]:
    """Budgeted vs actual per month (months without budgets are skipped), oldest first."""
    today = today or date.today()
    last = (today.year, today.month)
    window = list(reversed([last, *_months_back(*last, months - 1)]))
    # Three queries for the whole window (budgets, actual spending, latest forecast runs) instead of
    # four per month; each month is then evaluated by the same build_status used by /budgets/status.
    budgets = budget_repository.list_in_window(db, user_id, window[0], last)
    actuals = txn_repo.monthly_actuals(db, user_id, month_bounds(*window[0])[0], month_bounds(*last)[1], as_of=today)
    runs = prediction_repository.latest_runs_in_window(db, user_id, window[0], last)
    out = []
    for ym in window:
        month_budgets = [b for b in budgets if (b.year, b.month) == ym]
        if not month_budgets:
            continue
        st = budget_monitoring_service.build_status(ym[1], ym[0], month_budgets, actuals, runs.get(ym, []), today)
        if st.totals is None:
            continue
        out.append(BudgetMonthOut(
            year=ym[0], month=ym[1], period_status=st.period_status, budget=st.totals.budget, actual=st.totals.spent,
            variance=st.totals.spent - st.totals.budget, utilization_percentage=st.totals.utilization_percentage,
            categories_budgeted=len(st.categories), categories_exceeded=sum(1 for c in st.categories if c.status == "exceeded"),
        ))
    return out

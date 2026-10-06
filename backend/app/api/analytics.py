from datetime import date

from fastapi import APIRouter, Query

from app.api.deps import DB, CurrentUser
from app.models.enums import Category, TransactionType
from app.schemas.analytics import CategoryPoint, MonthlyPoint, SummaryOut
from app.schemas.insights import AnomalySummaryOut, BudgetMonthOut, OverviewOut, RecurringOut, TrendPoint
from app.services import analytics_service as svc
from app.services import insights_service as insights

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


@router.get("/summary", response_model=SummaryOut)
def summary(db: DB, user: CurrentUser, start_date: date | None = None, end_date: date | None = None):
    return svc.summary(db, user.id, start_date, end_date)


@router.get("/monthly", response_model=list[MonthlyPoint])
def monthly(db: DB, user: CurrentUser, start_date: date | None = None, end_date: date | None = None,
            category: Category | None = None, transaction_type: TransactionType | None = None):
    return svc.monthly(db, user.id, start_date, end_date, category, transaction_type)


@router.get("/categories", response_model=list[CategoryPoint])
def categories(db: DB, user: CurrentUser, start_date: date | None = None, end_date: date | None = None,
               category: Category | None = None, transaction_type: TransactionType = TransactionType.EXPENSE):
    """Totals per category for one transaction type (default: expenses)."""
    return svc.categories(db, user.id, start_date, end_date, category, transaction_type)


# --- Phase 6: advanced analytics (the logged-in user's own data only) -----------------------

Month = Query(None, ge=1, le=12, description="Defaults to the current month")
Year = Query(None, ge=2000, le=2100, description="Defaults to the current year")


def _period(month: int | None, year: int | None) -> tuple[int, int]:
    today = date.today()
    return year or today.year, month or today.month


@router.get("/overview", response_model=OverviewOut)
def overview(db: DB, user: CurrentUser, month: int | None = Month, year: int | None = Year):
    """Income, expenses, savings (rate), averages, top categories and changes vs last month."""
    return insights.overview(db, user.id, *_period(month, year))


@router.get("/trends", response_model=list[TrendPoint])
def trends(db: DB, user: CurrentUser, months: int = Query(12, ge=2, le=36)):
    return insights.trends(db, user.id, months)


@router.get("/recurring", response_model=list[RecurringOut])
def recurring(db: DB, user: CurrentUser):
    """Potential recurring expenses detected by fixed rules (not confirmed obligations)."""
    return insights.recurring_expenses(db, user.id)


@router.get("/anomalies", response_model=AnomalySummaryOut)
def anomalies(db: DB, user: CurrentUser, month: int | None = Month, year: int | None = Year):
    """Categories with unusually high spending vs the user's own recent history (not fraud detection)."""
    return insights.unusual_spending(db, user.id, *_period(month, year))


@router.get("/budget-history", response_model=list[BudgetMonthOut])
def budget_history(db: DB, user: CurrentUser, months: int = Query(6, ge=1, le=24)):
    return insights.budget_history(db, user.id, months)

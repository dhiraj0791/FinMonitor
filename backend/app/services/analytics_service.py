"""Descriptive analytics over a user's own transactions (plain aggregation, no ML)."""

from datetime import date

from sqlalchemy.orm import Session

from app.models.enums import TransactionType
from app.repositories import budget_repository, transaction_repository as txn_repo
from app.schemas.analytics import CategoryPoint, MonthlyPoint, SummaryOut


def summary(db: Session, user_id: int, start: date | None, end: date | None) -> SummaryOut:
    totals = txn_repo.totals_by_type(db, user_id, start, end)
    income = totals.get(TransactionType.INCOME, 0)
    expenses = totals.get(TransactionType.EXPENSE, 0)
    categories = txn_repo.expense_totals_by_category(db, user_id, start, end)
    today = date.today()
    budgets = budget_repository.list_for_user(db, user_id, today.month, today.year)
    return SummaryOut(
        total_income=income,
        total_expenses=expenses,
        total_savings=income - expenses,
        current_month_budget=sum((b.budget_amount for b in budgets), 0),
        top_spending_category=categories[0][0] if categories else None,
    )


def monthly(db: Session, user_id: int, start: date | None, end: date | None, category: str | None = None,
            transaction_type: str | None = None) -> list[MonthlyPoint]:
    return [
        MonthlyPoint(year=y, month=m, income=inc, expenses=exp)
        for y, m, inc, exp in txn_repo.monthly_totals(db, user_id, start, end, category, transaction_type)
    ]


def categories(db: Session, user_id: int, start: date | None, end: date | None, category: str | None = None,
               transaction_type: str = "expense") -> list[CategoryPoint]:
    return [
        CategoryPoint(category=c, total=t)
        for c, t in txn_repo.expense_totals_by_category(db, user_id, start, end, category, transaction_type)
    ]

"""Transaction persistence. Every function takes user_id and filters on it: callers cannot
read or modify another user's rows through this module."""

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

from sqlalchemy import ColumnElement, case, extract, func, select
from sqlalchemy.orm import Session

from app.models import Transaction
from app.models.enums import Category, TransactionType
from app.schemas.transaction import TransactionFilters


def get(db: Session, user_id: int, transaction_id: int) -> Transaction | None:
    return db.scalar(
        select(Transaction).where(Transaction.id == transaction_id, Transaction.user_id == user_id)
    )


def _filtered(user_id: int, f: TransactionFilters):
    q = select(Transaction).where(Transaction.user_id == user_id)
    if f.start_date:
        q = q.where(Transaction.date >= f.start_date)
    if f.end_date:
        q = q.where(Transaction.date <= f.end_date)
    if f.category:
        q = q.where(Transaction.category == f.category)
    if f.transaction_type:
        q = q.where(Transaction.transaction_type == f.transaction_type)
    return q


def list_for_user(db: Session, user_id: int, f: TransactionFilters) -> list[Transaction]:
    q = _filtered(user_id, f).order_by(Transaction.date.desc(), Transaction.id.desc()).limit(f.limit).offset(f.offset)
    return list(db.scalars(q))


def count_for_user(db: Session, user_id: int, f: TransactionFilters) -> int:
    """How many rows match the filters, ignoring limit/offset (for page counts)."""
    return db.scalar(select(func.count()).select_from(_filtered(user_id, f).subquery())) or 0


def save(db: Session, txn: Transaction) -> Transaction:
    db.add(txn)
    db.commit()
    db.refresh(txn)
    return txn


def delete(db: Session, txn: Transaction) -> None:
    db.delete(txn)
    db.commit()


# --- Aggregations (used by analytics) ---------------------------------------------------------

def _money(value: object) -> Decimal:
    # SQLite returns SUM() as float; go through str so 10.1 stays 10.10, not 10.0999...
    return Decimal(str(value or 0)).quantize(Decimal("0.01"))


def _scoped(user_id: int, start: date | None, end: date | None, category: str | None = None,
            transaction_type: str | None = None) -> list[ColumnElement[bool]]:
    conds = [Transaction.user_id == user_id]
    if category:
        conds.append(Transaction.category == category)
    if transaction_type:
        conds.append(Transaction.transaction_type == TransactionType(transaction_type))
    if start:
        conds.append(Transaction.date >= start)
    if end:
        conds.append(Transaction.date <= end)
    return conds


def totals_by_type(db: Session, user_id: int, start: date | None, end: date | None) -> dict[TransactionType, Decimal]:
    rows = db.execute(
        select(Transaction.transaction_type, func.sum(Transaction.amount))
        .where(*_scoped(user_id, start, end))
        .group_by(Transaction.transaction_type)
    )
    return {t: _money(total) for t, total in rows}


def monthly_totals(
    db: Session, user_id: int, start: date | None, end: date | None, category: str | None = None,
    transaction_type: str | None = None,
) -> list[tuple[int, int, Decimal, Decimal]]:
    """(year, month, income, expenses), oldest month first."""
    year = extract("year", Transaction.date)
    month = extract("month", Transaction.date)
    is_income = Transaction.transaction_type == TransactionType.INCOME
    rows = db.execute(
        select(
            year,
            month,
            func.sum(case((is_income, Transaction.amount), else_=0)),
            func.sum(case((is_income, 0), else_=Transaction.amount)),
        )
        .where(*_scoped(user_id, start, end, category, transaction_type))
        .group_by(year, month)
        .order_by(year, month)
    )
    return [(int(y), int(m), _money(inc), _money(exp)) for y, m, inc, exp in rows]


def expense_totals_by_category(
    db: Session, user_id: int, start: date | None, end: date | None, category: str | None = None,
    transaction_type: str = "expense",
) -> list[tuple[str, Decimal]]:
    """(category, total) for one transaction type (default expenses), largest first."""
    total = func.sum(Transaction.amount)
    rows = db.execute(
        select(Transaction.category, total)
        .where(*_scoped(user_id, start, end, category, transaction_type))
        .group_by(Transaction.category)
        .order_by(total.desc())
    )
    return [(c, _money(t)) for c, t in rows]


def history_before(db: Session, user_id: int, before: date) -> list[tuple[date, Decimal, str, str]]:
    """(date, amount, type, category) of one user's transactions dated before `before`.
    Income is included because it marks a month as logged (see feature_engineering)."""
    rows = db.execute(
        select(Transaction.date, Transaction.amount, Transaction.transaction_type, Transaction.category)
        .where(Transaction.user_id == user_id, Transaction.date < before)
    )
    return [(d, a, t.value, c) for d, a, t, c in rows]


@dataclass
class MonthlyActuals:
    """spending[(year, month, category)] = actual expense; logged_months = months with ANY transaction."""

    spending: dict[tuple[int, int, str], Decimal] = field(default_factory=dict)
    logged_months: set[tuple[int, int]] = field(default_factory=set)

    def total(self, year: int, month: int) -> Decimal:
        return sum((v for (y, m, _), v in self.spending.items() if (y, m) == (year, month)), Decimal("0"))


def monthly_actuals(db: Session, user_id: int, start: date, end: date, as_of: date) -> MonthlyActuals:
    """THE definition of actual spending (forecast evaluation + budget monitoring), in one query:
    sum of one user's EXPENSE transactions per (year, month, category) for start <= date < end,
    excluding the Salary category and anything dated after `as_of` (future-dated entries).
    Same rules as Phase 3's monthly_category_series, so forecasts are scored on what they modelled."""
    year, month = extract("year", Transaction.date), extract("month", Transaction.date)
    rows = db.execute(
        select(year, month, Transaction.category, Transaction.transaction_type, func.sum(Transaction.amount))
        .where(Transaction.user_id == user_id, Transaction.date >= start, Transaction.date < end,
               Transaction.date <= as_of)
        .group_by(year, month, Transaction.category, Transaction.transaction_type)
    )
    out = MonthlyActuals()
    for y, m, category, ttype, total in rows:
        key = (int(y), int(m))
        out.logged_months.add(key)
        if ttype == TransactionType.EXPENSE and category != Category.SALARY:
            out.spending[(*key, category)] = out.spending.get((*key, category), Decimal("0")) + _money(total)
    return out


def type_stats(db: Session, user_id: int, start: date, end: date) -> dict[str, tuple[int, Decimal]]:
    """{transaction_type: (count, total)} for start <= date < end."""
    rows = db.execute(
        select(Transaction.transaction_type, func.count(), func.sum(Transaction.amount))
        .where(Transaction.user_id == user_id, Transaction.date >= start, Transaction.date < end)
        .group_by(Transaction.transaction_type)
    )
    return {t.value: (int(n), _money(total)) for t, n, total in rows}


def expenses_between(db: Session, user_id: int, start: date, end: date) -> list[tuple[date, str, Decimal, str]]:
    """(date, description, amount, category) of one user's expenses for start <= date <= end."""
    rows = db.execute(
        select(Transaction.date, Transaction.description, Transaction.amount, Transaction.category)
        .where(Transaction.user_id == user_id, Transaction.transaction_type == TransactionType.EXPENSE,
               Transaction.date >= start, Transaction.date <= end)
        .order_by(Transaction.date)
    )
    return [(d, desc, _money(a), c) for d, desc, a, c in rows]


def monthly_history_before(db: Session, user_id: int, before: date) -> list[tuple[int, int, str, str, float, int]]:
    """(year, month, type, category, sum, count) of one user's transactions dated before `before`,
    summed per month/type/category in SQL. Replaces loading every transaction for forecasting
    (Phase 8: ~50k rows -> a few hundred). Income rows are included: they mark a month as logged."""
    year, month = extract("year", Transaction.date), extract("month", Transaction.date)
    rows = db.execute(
        select(year, month, Transaction.transaction_type, Transaction.category,
               func.sum(Transaction.amount), func.count())
        .where(Transaction.user_id == user_id, Transaction.date < before)
        .group_by(year, month, Transaction.transaction_type, Transaction.category)
    )
    return [(int(y), int(m), t.value, c, float(total), int(n)) for y, m, t, c, total, n in rows]

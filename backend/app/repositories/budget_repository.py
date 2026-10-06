"""Budget persistence, always scoped to user_id."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Budget


def get(db: Session, user_id: int, budget_id: int) -> Budget | None:
    return db.scalar(select(Budget).where(Budget.id == budget_id, Budget.user_id == user_id))


def list_for_user(db: Session, user_id: int, month: int | None, year: int | None, limit: int = 500,
                  offset: int = 0) -> list[Budget]:
    q = select(Budget).where(Budget.user_id == user_id)
    if month:
        q = q.where(Budget.month == month)
    if year:
        q = q.where(Budget.year == year)
    return list(db.scalars(q.order_by(Budget.year.desc(), Budget.month.desc(), Budget.category).limit(limit).offset(offset)))


def save(db: Session, budget: Budget) -> Budget:
    db.add(budget)
    db.commit()
    db.refresh(budget)
    return budget


def delete(db: Session, budget: Budget) -> None:
    db.delete(budget)
    db.commit()


def list_in_window(db: Session, user_id: int, first: tuple[int, int], last: tuple[int, int]) -> list[Budget]:
    """One user's budgets for months first..last inclusive ((year, month) tuples), in one query."""
    index = Budget.year * 12 + Budget.month
    return list(db.scalars(select(Budget).where(
        Budget.user_id == user_id, index >= first[0] * 12 + first[1], index <= last[0] * 12 + last[1])))

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ConflictError, NotFoundError
from app.models import Budget
from app.repositories import budget_repository as repo
from app.schemas.budget import BudgetIn

_DUPLICATE = "A budget for this category and month already exists"


def _save(db: Session, budget: Budget) -> Budget:
    # The DB unique constraint (user, category, month, year) is the source of truth; this also
    # covers two concurrent requests racing past an application-level check.
    try:
        return repo.save(db, budget)
    except IntegrityError:
        db.rollback()
        raise ConflictError(_DUPLICATE) from None


def build(user_id: int, data: BudgetIn) -> Budget:
    """The one way a validated BudgetIn becomes a row (manual entry and CSV import)."""
    return Budget(user_id=user_id, **data.model_dump())


def create(db: Session, user_id: int, data: BudgetIn) -> Budget:
    return _save(db, build(user_id, data))


def list_(db: Session, user_id: int, month: int | None, year: int | None, limit: int = 500,
          offset: int = 0) -> list[Budget]:
    return repo.list_for_user(db, user_id, month, year, limit, offset)


def get(db: Session, user_id: int, budget_id: int) -> Budget:
    budget = repo.get(db, user_id, budget_id)
    if not budget:
        raise NotFoundError("Budget not found")
    return budget


def update(db: Session, user_id: int, budget_id: int, data: BudgetIn) -> Budget:
    budget = get(db, user_id, budget_id)
    for field, value in data.model_dump().items():
        setattr(budget, field, value)
    return _save(db, budget)


def delete(db: Session, user_id: int, budget_id: int) -> None:
    repo.delete(db, get(db, user_id, budget_id))

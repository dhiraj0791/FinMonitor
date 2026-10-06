from sqlalchemy.orm import Session

from app.core.errors import NotFoundError
from app.models import Transaction
from app.repositories import transaction_repository as repo
from app.schemas.transaction import TransactionFilters, TransactionIn
from app.services import user_model_service


def build(user_id: int, data: TransactionIn) -> Transaction:
    """The one way a validated TransactionIn becomes a row (manual entry and CSV import)."""
    return Transaction(user_id=user_id, **data.model_dump())


def create(db: Session, user_id: int, data: TransactionIn) -> Transaction:
    txn = repo.save(db, build(user_id, data))
    user_model_service.schedule_training(user_id)
    return txn


def list_(db: Session, user_id: int, filters: TransactionFilters) -> list[Transaction]:
    return repo.list_for_user(db, user_id, filters)


def count(db: Session, user_id: int, filters: TransactionFilters) -> int:
    return repo.count_for_user(db, user_id, filters)


def get(db: Session, user_id: int, transaction_id: int) -> Transaction:
    # Another user's transaction is reported as "not found" so its existence isn't leaked.
    txn = repo.get(db, user_id, transaction_id)
    if not txn:
        raise NotFoundError("Transaction not found")
    return txn


def update(db: Session, user_id: int, transaction_id: int, data: TransactionIn) -> Transaction:
    txn = get(db, user_id, transaction_id)
    for field, value in data.model_dump().items():
        setattr(txn, field, value)
    txn = repo.save(db, txn)
    user_model_service.schedule_training(user_id)
    return txn


def delete(db: Session, user_id: int, transaction_id: int) -> None:
    repo.delete(db, get(db, user_id, transaction_id))
    user_model_service.schedule_training(user_id)

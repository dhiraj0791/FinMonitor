from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models import ClassificationFeedback


def get(db: Session, feedback_id: int) -> ClassificationFeedback | None:
    return db.get(ClassificationFeedback, feedback_id)


def for_transaction(db: Session, transaction_id: int) -> ClassificationFeedback | None:
    return db.scalar(select(ClassificationFeedback).where(ClassificationFeedback.transaction_id == transaction_id))


def list_for_user(db: Session, user_id: int, status: str | None = None, limit: int = 100,
                  offset: int = 0) -> list[ClassificationFeedback]:
    q = select(ClassificationFeedback).where(ClassificationFeedback.user_id == user_id)
    if status:
        q = q.where(ClassificationFeedback.status == status)
    return list(db.scalars(q.order_by(ClassificationFeedback.created_at.desc(), ClassificationFeedback.id.desc())
                           .limit(limit).offset(offset)))


def list_all(db: Session, status: str | None = None, limit: int = 100, offset: int = 0) -> list[ClassificationFeedback]:
    """Reviewer queue across users (oldest first, so the queue is worked in order)."""
    q = select(ClassificationFeedback)
    if status:
        q = q.where(ClassificationFeedback.status == status)
    return list(db.scalars(q.order_by(ClassificationFeedback.created_at, ClassificationFeedback.id).limit(limit).offset(offset)))


def all_rows(db: Session) -> list[ClassificationFeedback]:
    return list(db.scalars(select(ClassificationFeedback)))


def decide_if_pending(db: Session, feedback_id: int, status: str, reviewer_id: int, note: str | None,
                      reviewed_at) -> bool:  # type: ignore[no-untyped-def]
    """Atomic compare-and-set: only a still-pending row is updated, so two reviewers deciding at
    the same moment can't both succeed. Returns False when someone else got there first.
    Does not commit (the caller commits together with the audit event)."""
    result = db.execute(
        update(ClassificationFeedback)
        .where(ClassificationFeedback.id == feedback_id, ClassificationFeedback.status == "pending")
        .values(status=status, reviewed_by=reviewer_id, review_notes=note, reviewed_at=reviewed_at)
    )
    return result.rowcount == 1


def save(db: Session, fb: ClassificationFeedback) -> ClassificationFeedback:
    db.add(fb)
    db.commit()
    db.refresh(fb)
    return fb

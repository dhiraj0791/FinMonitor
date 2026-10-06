from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import AuditEvent


def add(db: Session, actor: str, action: str, target: str, result: str, details: str | None = None,
        commit: bool = True) -> AuditEvent:
    event = AuditEvent(actor=actor, action=action, target=target, result=result, details=details)
    db.add(event)
    if commit:
        db.commit()
    return event


def recent(db: Session, limit: int = 50) -> list[AuditEvent]:
    return list(db.scalars(select(AuditEvent).order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc()).limit(limit)))

from datetime import datetime

from sqlalchemy import DateTime, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base, utcnow


class AuditEvent(Base):
    """Append-only trail of security-sensitive actions: who did what to which target, when, and
    the outcome. Deliberately holds NO financial payloads (no descriptions, amounts or tokens)."""

    __tablename__ = "audit_events"
    __table_args__ = (Index("ix_audit_events_created", "created_at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    actor: Mapped[str] = mapped_column(String(100))    # "user:<id>" (API) or "os:<account>" (server CLI)
    action: Mapped[str] = mapped_column(String(50))    # e.g. feedback.review, user.role_change, model.activate
    target: Mapped[str] = mapped_column(String(100))   # e.g. "feedback:12", "user:5", "expense_classifier"
    result: Mapped[str] = mapped_column(String(20))    # approved / rejected / denied / success / failed
    details: Mapped[str | None] = mapped_column(String(300))  # short, non-sensitive (e.g. "1.0.0 -> 1.1.0")

from datetime import datetime

from sqlalchemy import DateTime, Float, ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base, utcnow
from app.models.enums import FeedbackStatus


class ClassificationFeedback(Base):
    """A user's decision on a classifier suggestion. UNTRUSTED until a reviewer approves it.

    `description` is a copy of the transaction text as it was classified, with standalone 4+
    digit numbers masked (account/card/reference numbers). The copy is deliberate: the training
    example must not change if the transaction is edited later. The masking matches what
    normalize_description already discards, so the model input is identical.
    Nothing else from the transaction (amount, date, payment method) is copied.
    """

    __tablename__ = "classification_feedback"
    __table_args__ = (Index("ix_feedback_status_created", "status", "created_at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # One feedback per transaction. Deleting the transaction deletes its (unexported) feedback.
    transaction_id: Mapped[int] = mapped_column(ForeignKey("transactions.id", ondelete="CASCADE"), unique=True)
    description: Mapped[str] = mapped_column(String(255))
    predicted_category: Mapped[str | None] = mapped_column(String(50))   # null: no model was available
    final_category: Mapped[str] = mapped_column(String(50))
    confidence: Mapped[float | None] = mapped_column(Float)
    feedback_type: Mapped[str] = mapped_column(String(20))
    model_name: Mapped[str | None] = mapped_column(String(100))
    model_version: Mapped[str | None] = mapped_column(String(50))
    status: Mapped[str] = mapped_column(String(20), default=FeedbackStatus.PENDING, server_default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reviewed_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    review_notes: Mapped[str | None] = mapped_column(String(500))

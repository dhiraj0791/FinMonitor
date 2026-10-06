from datetime import datetime
from decimal import Decimal

from sqlalchemy import DateTime, ForeignKey, Index, Numeric, SmallInteger, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base, utcnow


class Prediction(Base):
    """Stored output of the budget predictor. Rows are append-only: each run keeps
    model_name/model_version so results from different models can be compared."""

    __tablename__ = "predictions"
    __table_args__ = (
        Index("ix_predictions_user_period", "user_id", "prediction_year", "prediction_month"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    category: Mapped[str] = mapped_column(String(50))
    prediction_month: Mapped[int] = mapped_column(SmallInteger)
    prediction_year: Mapped[int] = mapped_column(SmallInteger)
    predicted_amount: Mapped[Decimal] = mapped_column(Numeric(12, 2))
    model_name: Mapped[str] = mapped_column(String(100))
    model_version: Mapped[str] = mapped_column(String(50))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    user = relationship("User", back_populates="predictions")

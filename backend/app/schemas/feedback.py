from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import Category, FeedbackType


class FeedbackIn(BaseModel):
    """The browser sends only what it uniquely knows. user_id, description, the original
    prediction, confidence and model version are all derived on the server."""

    model_config = ConfigDict(extra="forbid")  # e.g. a smuggled user_id or role is rejected

    transaction_id: int = Field(gt=0)
    final_category: Category
    feedback_type: FeedbackType


class FeedbackOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    transaction_id: int
    description: str
    predicted_category: str | None
    final_category: str
    confidence: float | None
    feedback_type: str
    model_name: str | None
    model_version: str | None
    status: str
    created_at: datetime
    reviewed_at: datetime | None
    review_notes: str | None


class ReviewIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    decision: Literal["approved", "rejected"]
    note: str | None = Field(None, max_length=500)


class ReviewedFeedbackOut(FeedbackOut):
    reviewed_by: int | None


class ConfidenceBin(BaseModel):
    bin: str
    accepted: int
    overridden: int
    override_rate: float | None


class FeedbackAnalyticsOut(BaseModel):
    """User-feedback statistics. The override rate is NOT the model's error rate: users can
    override correct suggestions and accept wrong ones."""

    total_feedback: int
    with_suggestion: int                 # accepted + overridden
    accepted: int
    overridden: int
    manual: int
    override_rate: float | None          # overridden / (accepted + overridden)
    average_confidence_accepted: float | None
    average_confidence_overridden: float | None
    overrides_by_predicted_category: dict[str, int]
    overrides_by_model_version: dict[str, dict[str, float | int | None]]
    by_status: dict[str, int]
    confidence_bins: list[ConfidenceBin]
    calibration: dict                    # on APPROVED feedback only; see ml/classification/calibration.py

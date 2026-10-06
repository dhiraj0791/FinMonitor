from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.schemas.common import Money


class PredictionOut(BaseModel):
    """One stored forecast row. category "Total" holds the total-expense forecast of a run;
    rows from the same run share created_at."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    category: str
    prediction_month: int
    prediction_year: int
    predicted_amount: Money
    model_name: str
    model_version: str
    created_at: datetime


class PredictionGenerateResponse(BaseModel):
    """`completed`: forecasts were generated and stored.
    `insufficient_history`: the user lacks enough logged months; nothing is predicted or stored,
    and no placeholder numbers are returned.
    `training`: enough history, but the user's model is still being trained in the background."""

    status: Literal["completed", "insufficient_history", "training"]
    message: str
    prediction_month: int
    prediction_year: int
    predictions: list[PredictionOut]           # per category, largest first
    total_predicted_amount: Money | None = None
    model_name: str | None = None
    model_version: str | None = None
    model_type: str | None = None              # e.g. "random_forest", "moving_average_3"
    total_method: str | None = None            # "sum_of_categories" or "direct:<model type>"
    history_months: int                        # logged months available before the target month
    min_history_months: int

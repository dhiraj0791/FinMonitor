from pydantic import BaseModel, Field

from app.schemas.common import NonEmptyStr


class ClassifyRequest(BaseModel):
    description: NonEmptyStr = Field(max_length=255)


class CategoryProbability(BaseModel):
    category: str
    probability: float


class ClassificationOut(BaseModel):
    category: str
    confidence: float = Field(description="Model probability of `category` (0-1). Not accuracy.")
    requires_confirmation: bool = Field(description="True when confidence < confidence_threshold")
    confidence_threshold: float
    alternatives: list[CategoryProbability] = Field(description="Top categories by probability, best first")
    model_name: str
    model_version: str

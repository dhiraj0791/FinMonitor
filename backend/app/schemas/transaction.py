import datetime as dt
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import Category, PaymentMethod, TransactionType
from app.schemas.common import Money, NonEmptyStr, PositiveMoney


class TransactionIn(BaseModel):
    """Body for create (POST) and full replace (PUT). user_id is never accepted from the client."""

    date: dt.date
    description: NonEmptyStr = Field(max_length=255)
    amount: PositiveMoney
    transaction_type: TransactionType
    category: Category
    payment_method: PaymentMethod | None = None


class TransactionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    date: dt.date
    description: str
    amount: Money
    transaction_type: TransactionType
    category: str
    payment_method: str | None
    created_at: datetime
    updated_at: datetime


class TransactionFilters(BaseModel):
    start_date: dt.date | None = None
    end_date: dt.date | None = None
    category: Category | None = None
    transaction_type: TransactionType | None = None
    limit: int = Field(100, ge=1, le=500)
    offset: int = Field(0, ge=0)

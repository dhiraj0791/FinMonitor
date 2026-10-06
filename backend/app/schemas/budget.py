from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.enums import Category
from app.schemas.common import Money, PositiveMoney


class BudgetIn(BaseModel):
    category: Category
    month: int = Field(ge=1, le=12)
    year: int = Field(ge=2000, le=2100)
    budget_amount: PositiveMoney

    @field_validator("category")
    @classmethod
    def _spending_category(cls, v: Category) -> Category:
        # Budgets are spending limits; Salary is income and can't be monitored as spending.
        if v is Category.SALARY:
            raise ValueError("Salary is income; budgets are for expense categories")
        return v


class BudgetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    category: str
    month: int
    year: int
    budget_amount: Money
    created_at: datetime
    updated_at: datetime

from pydantic import BaseModel

from app.schemas.common import Money


class SummaryOut(BaseModel):
    total_income: Money
    total_expenses: Money
    total_savings: Money
    current_month_budget: Money
    top_spending_category: str | None


class MonthlyPoint(BaseModel):
    year: int
    month: int
    income: Money
    expenses: Money


class CategoryPoint(BaseModel):
    category: str
    total: Money

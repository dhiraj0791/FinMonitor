from enum import StrEnum


class TransactionType(StrEnum):
    INCOME = "income"
    EXPENSE = "expense"


class Category(StrEnum):
    """Known categories. Stored as plain strings in the DB, so adding a member needs no migration.
    The Phase 2 classifier predicts one of these labels."""

    FOOD = "Food"
    TRANSPORTATION = "Transportation"
    BILLS = "Bills"
    SHOPPING = "Shopping"
    ENTERTAINMENT = "Entertainment"
    HEALTHCARE = "Healthcare"
    RENT = "Rent"
    EDUCATION = "Education"
    SALARY = "Salary"
    INVESTMENT = "Investment"
    OTHER = "Other"


class PaymentMethod(StrEnum):
    CASH = "cash"
    DEBIT_CARD = "debit_card"
    CREDIT_CARD = "credit_card"
    BANK_TRANSFER = "bank_transfer"
    UPI = "upi"
    OTHER = "other"


class UserRole(StrEnum):
    USER = "user"
    REVIEWER = "reviewer"   # may review classification feedback and view model status


class FeedbackType(StrEnum):
    ACCEPTED = "accepted"      # user kept the suggested category
    OVERRIDDEN = "overridden"  # user saw a suggestion and chose a different category
    MANUAL = "manual"          # user chose the category without asking for a suggestion


class FeedbackStatus(StrEnum):
    PENDING = "pending"
    APPROVED = "approved"      # only approved feedback may be exported for training
    REJECTED = "rejected"      # kept for audit, never exported

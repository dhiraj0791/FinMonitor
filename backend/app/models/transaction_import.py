from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base, utcnow


class TransactionImport(Base):
    """One successful CSV import: operational metadata only (no file contents, descriptions or
    amounts; the imported rows are ordinary rows in `transactions`). The unique (user, file hash)
    pair is what rejects re-importing the exact same file."""

    __tablename__ = "transaction_imports"
    __table_args__ = (UniqueConstraint("user_id", "file_sha256", name="uq_transaction_imports_user_file"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    filename: Mapped[str] = mapped_column(String(255))           # display name only; never used as a path
    file_sha256: Mapped[str] = mapped_column(String(64))
    row_count: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(20), default="imported")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)

"""Response shapes shared by the transaction and budget CSV importers."""

from datetime import datetime
from typing import Generic, TypeVar

from pydantic import BaseModel

RowT = TypeVar("RowT", bound=BaseModel)


class ImportColumn(BaseModel):
    name: str
    required: bool
    description: str


class ImportFormatOut(BaseModel):
    """The CSV format, generated from the manual-entry schema (TransactionIn / BudgetIn)."""
    columns: list[ImportColumn]
    allowed_values: dict[str, list[str]]   # e.g. category -> the valid categories
    max_file_bytes: int
    max_rows: int
    template_csv: str


class ImportRowError(BaseModel):
    row: int            # spreadsheet row number: the header is row 1
    field: str          # a column name, "row" (whole row) or "file"
    message: str


class PreviousImport(BaseModel):
    imported_at: datetime
    row_count: int


class ImportPreviewOut(BaseModel, Generic[RowT]):
    filename: str
    file_sha256: str
    total_rows: int
    valid_rows: int
    invalid_rows: int
    errors: list[ImportRowError]
    errors_truncated: bool          # more errors exist than are listed
    sample: list[RowT]              # first valid rows, as they would be saved
    already_imported: PreviousImport | None = None   # transactions: this exact file was imported before
    can_import: bool


class ImportResultOut(BaseModel):
    import_id: int | None           # transaction imports keep a metadata record; budget imports don't need one
    imported: int
    filename: str

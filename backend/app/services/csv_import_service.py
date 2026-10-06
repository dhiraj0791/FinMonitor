"""CSV import of transactions and budgets (Phase 9). One pipeline for both:

    upload -> size/type checks -> UTF-8 decode -> csv module parse -> exact header check
    -> every row validated by the SAME schema as manual entry (TransactionIn / BudgetIn)
    -> preview (nothing saved)
    -> confirm: the file is uploaded again and re-parsed + re-validated on the server
    -> every row inserted in ONE database transaction (all or nothing).

Nothing from the browser is trusted between preview and confirm: the confirm request carries only
the file itself and the SHA-256 the preview returned (so the user imports exactly what they saw).
Files are processed in memory and discarded. Row values and raw CSV are never logged.
"""

import calendar
import csv
import hashlib
import io
import logging
import re
from dataclasses import dataclass, field
from pathlib import PurePosixPath

from pydantic import BaseModel, ValidationError
from sqlalchemy import select, tuple_
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import AppError, ConflictError, ServiceUnavailableError, UnprocessableError
from app.models import Budget, TransactionImport
from app.models.enums import Category, PaymentMethod, TransactionType
from app.repositories import audit_repository
from app.schemas.budget import BudgetIn
from app.schemas.transaction import TransactionIn
from app.schemas.transaction_import import (
    ImportColumn, ImportFormatOut, ImportPreviewOut, ImportRowError, PreviousImport,
)
from app.services import budget_service, transaction_service, user_model_service

log = logging.getLogger(__name__)

SERVER_FIELDS = {"id", "user_id", "created_at", "updated_at"}     # never accepted from a file
AMOUNT_RE = (re.compile(r"-?\d+(\.\d+)?"), "Use a plain number such as 649.00")
# Browsers label CSV files inconsistently (Excel on Windows: application/vnd.ms-excel); the content
# is verified anyway (UTF-8 text, no NUL bytes, parseable CSV with the exact header).
CONTENT_TYPES = {"text/csv", "application/csv", "text/plain", "application/vnd.ms-excel", "application/octet-stream", ""}
MAX_LISTED_ERRORS = 100
SAMPLE_ROWS = 10
AMOUNT_HELP = "Positive number with at most 2 decimals, no currency symbol or thousands separator (max 9999999999.99)"
EXPENSE_CATEGORIES = [c.value for c in Category if c is not Category.SALARY]


@dataclass(frozen=True)
class CsvSchema:
    """A CSV format: each CSV column maps to exactly one field of the manual-entry schema, whose
    validation is applied unchanged. Everything else is keyed by the CSV column name."""
    model: type[BaseModel]
    fields: dict[str, str]                              # CSV column -> model field, in template order
    help: dict[str, str]
    examples: list[list[str]]
    formats: dict[str, tuple[re.Pattern, str]]          # CSV column -> (full-match pattern, message)
    allowed_values: dict[str, list[str]]

    def __post_init__(self) -> None:
        # The CSV covers the schema exactly: a field added to the schema can't be silently missing here.
        assert sorted(self.fields.values()) == sorted(self.model.model_fields), self.model.__name__

    @property
    def columns(self) -> list[str]:
        return list(self.fields)

    @property
    def required(self) -> list[str]:
        return [c for c, f in self.fields.items() if self.model.model_fields[f].is_required()]


TRANSACTIONS = CsvSchema(
    model=TransactionIn,
    fields={"date": "date", "description": "description", "amount": "amount", "category": "category",
            "type": "transaction_type", "payment_method": "payment_method"},
    help={
        "date": "Transaction date, YYYY-MM-DD (e.g. 2026-09-01)",
        "description": "Plain text, 1-255 characters",
        "amount": AMOUNT_HELP,
        "category": "One of: " + ", ".join(c.value for c in Category),
        "type": "income or expense",
        "payment_method": "Optional column (values may be empty). One of: " + ", ".join(p.value for p in PaymentMethod),
    },
    examples=[
        ["2026-09-01", "Salary September", "50000.00", "Salary", "income", "bank_transfer"],
        ["2026-09-03", "Amazon, Hyderabad", "1299.00", "Shopping", "expense", "upi"],
        ["2026-09-05", "Netflix subscription", "649.00", "Entertainment", "expense", ""],
    ],
    formats={"date": (re.compile(r"\d{4}-\d{2}-\d{2}"), "Use the date format YYYY-MM-DD"), "amount": AMOUNT_RE},
    allowed_values={"category": [c.value for c in Category], "type": [t.value for t in TransactionType],
                    "payment_method": [p.value for p in PaymentMethod]},
)

BUDGETS = CsvSchema(
    model=BudgetIn,
    fields={"year": "year", "month": "month", "category": "category", "amount": "budget_amount"},
    help={
        "year": "Four-digit year, 2000-2100",
        "month": "Month number 1-12",
        "category": "One of: " + ", ".join(EXPENSE_CATEGORIES) + " (budgets are for spending, so not Salary)",
        "amount": AMOUNT_HELP,
    },
    examples=[["2026", "7", "Food", "4500.00"], ["2026", "7", "Transportation", "3500.00"], ["2026", "7", "Rent", "7000.00"]],
    formats={"year": (re.compile(r"\d{4}"), "Use a four-digit year such as 2026"),
             "month": (re.compile(r"\d{1,2}"), "Use a month number from 1 to 12"), "amount": AMOUNT_RE},
    allowed_values={"category": EXPENSE_CATEGORIES},
)


class PayloadTooLargeError(AppError):
    status_code = 413
    code = "payload_too_large"


class UnsupportedFileError(AppError):
    status_code = 415
    code = "unsupported_file"


@dataclass
class Parsed:
    sha256: str
    total: int = 0
    rows: list[BaseModel] = field(default_factory=list)         # rows that passed the schema
    row_numbers: list[int] = field(default_factory=list)        # their spreadsheet row numbers
    errors: list[ImportRowError] = field(default_factory=list)
    invalid: set[int] = field(default_factory=set)
    error_count: int = 0

    def error(self, row: int, column: str, message: str) -> None:
        self.invalid.add(row)
        self.error_count += 1
        if len(self.errors) < MAX_LISTED_ERRORS:
            self.errors.append(ImportRowError(row=row, field=column, message=message))

    @property
    def valid(self) -> list[BaseModel]:
        return [r for r, n in zip(self.rows, self.row_numbers) if n not in self.invalid]


def max_file_bytes() -> int:
    return get_settings().CSV_MAX_FILE_SIZE_MB * 1024 * 1024


def safe_filename(name: str | None) -> str:
    """Display name only (never used as a path): last path component, printable, <= 255 chars."""
    base = PurePosixPath((name or "").replace("\\", "/")).name
    return "".join(ch for ch in base if ch.isprintable())[:255] or "upload.csv"


def check_upload(filename: str, content_type: str | None, size: int) -> None:
    if size > max_file_bytes():
        raise PayloadTooLargeError(f"The file is larger than {get_settings().CSV_MAX_FILE_SIZE_MB} MB")
    if not filename.lower().endswith(".csv"):
        raise UnsupportedFileError("Only .csv files can be imported")
    if (content_type or "").split(";")[0].strip().lower() not in CONTENT_TYPES:
        raise UnsupportedFileError("Only CSV files can be imported")


def _short(value: str) -> str:
    return value if len(value) <= 40 else value[:37] + "..."


def parse(content: bytes, schema: CsvSchema) -> Parsed:
    """Parse and validate the whole file. File-level problems raise 422; row problems are collected."""
    result = Parsed(sha256=hashlib.sha256(content).hexdigest())
    if b"\x00" in content:
        raise UnprocessableError("This is not a text CSV file")
    try:
        text = content.decode("utf-8-sig")          # UTF-8, with or without a BOM (Excel adds one)
    except UnicodeDecodeError:
        raise UnprocessableError("The file must be UTF-8 encoded (save it as 'CSV UTF-8')") from None

    columns, required = schema.columns, schema.required
    expected = ",".join(columns)
    optional = [c for c in columns if c not in required]
    max_rows = get_settings().CSV_MAX_ROWS
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    try:
        header = next(reader, None)
        if not header or not any(h.strip() for h in header):
            raise UnprocessableError(f"The file is empty: the first row must be the header {expected}")
        problems = []
        dupes = sorted({h for h in header if header.count(h) > 1})
        if dupes:
            problems.append("duplicate column(s): " + ", ".join(dupes))
        for h in header:
            if h in SERVER_FIELDS:
                problems.append(f"'{_short(h)}' cannot be imported (it is set by the server)")
            elif h not in columns:
                csv_name = next((c for c, f in schema.fields.items() if f == h), None)   # e.g. budget_amount
                problems.append(f"unknown column '{_short(h)}'" + (f" (use '{csv_name}')" if csv_name else ""))
        missing = [c for c in required if c not in header]
        if missing:
            problems.append("missing required column(s): " + ", ".join(missing))
        if problems:
            note = f" ({', '.join(optional)} optional)" if optional else ""
            raise UnprocessableError(f"Header row: {'; '.join(problems)}. Expected columns: {expected}{note}.")

        for row_no, cells in enumerate(reader, start=2):        # spreadsheet numbering: header = row 1
            if not any(c.strip() for c in cells):
                continue                                       # blank line
            result.total += 1
            if result.total > max_rows:
                raise UnprocessableError(f"The file has more than {max_rows} data rows. Split it into smaller files.")
            if len(cells) != len(header):
                result.error(row_no, "row", f"Expected {len(header)} values, found {len(cells)}")
                continue
            data, before = {}, result.error_count
            for name, raw in zip(header, cells):
                value = raw.strip()
                fmt = schema.formats.get(name)
                if not value:
                    if name in required:
                        result.error(row_no, name, "A value is required")
                    else:
                        data[schema.fields[name]] = None
                elif fmt and not fmt[0].fullmatch(value):
                    result.error(row_no, name, f'{fmt[1]} (got "{_short(value)}")')
                else:
                    data[schema.fields[name]] = value
            if result.error_count != before:
                continue
            try:
                result.rows.append(schema.model.model_validate(data))
                result.row_numbers.append(row_no)
            except ValidationError as e:
                column_of = {f: c for c, f in schema.fields.items()}
                for err in e.errors():
                    model_field = str(err["loc"][0]) if err["loc"] else ""
                    msg = err["msg"].removeprefix("Value error, ")
                    result.error(row_no, column_of.get(model_field, "row"),
                                 f'{msg} (got "{_short(str(data.get(model_field, "")))}")')
    except csv.Error as e:
        raise UnprocessableError(f"Row {reader.line_num}: the file is not valid CSV ({e}). "
                                 "Put text that contains commas or quotes inside double quotes.") from None
    return result


def format_info(schema: CsvSchema) -> ImportFormatOut:
    out = io.StringIO()
    csv.writer(out, lineterminator="\n").writerows([schema.columns, *schema.examples])
    return ImportFormatOut(
        columns=[ImportColumn(name=c, required=c in schema.required, description=schema.help[c]) for c in schema.columns],
        allowed_values=schema.allowed_values, max_file_bytes=max_file_bytes(), max_rows=get_settings().CSV_MAX_ROWS,
        template_csv=out.getvalue(),
    )


def _preview(filename: str, parsed: Parsed, previous: TransactionImport | None = None) -> ImportPreviewOut:
    invalid = len(parsed.invalid)
    return ImportPreviewOut(
        filename=filename, file_sha256=parsed.sha256, total_rows=parsed.total, valid_rows=parsed.total - invalid,
        invalid_rows=invalid, errors=sorted(parsed.errors, key=lambda e: e.row),
        errors_truncated=parsed.error_count > len(parsed.errors), sample=parsed.valid[:SAMPLE_ROWS],
        already_imported=PreviousImport(imported_at=previous.created_at, row_count=previous.row_count) if previous else None,
        can_import=parsed.total > 0 and invalid == 0 and previous is None,
    )


def _check_for_confirm(db: Session, actor: str, action: str, parsed: Parsed, expected_sha256: str) -> None:
    if parsed.sha256 != expected_sha256:
        raise ConflictError("This file is different from the one you previewed. Preview it again before importing.")
    if parsed.invalid:
        audit_repository.add(db, actor, action, "import", "rejected", f"{len(parsed.invalid)} invalid of {parsed.total} rows")
        raise UnprocessableError(f"Import blocked: {len(parsed.invalid)} of {parsed.total} rows are invalid. "
                                 "Nothing was imported. Fix the rows and upload the file again.")
    if not parsed.rows:
        raise UnprocessableError("The file has no data rows")


def _failed(db: Session, actor: str, action: str, e: SQLAlchemyError):
    """After a rollback: log only the error type (its text can contain row values), audit, raise 503."""
    log.error("CSV import rolled back after a database error (%s)", type(e).__name__)
    try:
        audit_repository.add(db, actor, action, "import", "failed", "database error, rolled back")
    except SQLAlchemyError:
        db.rollback()
    raise ServiceUnavailableError("The import could not be saved, so nothing was imported. Please try again.")


# --- Transactions ---------------------------------------------------------------------------------------

def _previous_import(db: Session, user_id: int, sha256: str) -> TransactionImport | None:
    return db.scalar(select(TransactionImport).where(TransactionImport.user_id == user_id,
                                                     TransactionImport.file_sha256 == sha256))


def preview_transactions(db: Session, user_id: int, filename: str, content: bytes) -> ImportPreviewOut:
    parsed = parse(content, TRANSACTIONS)
    return _preview(filename, parsed, _previous_import(db, user_id, parsed.sha256))


def confirm_transactions(db: Session, user_id: int, filename: str, content: bytes, expected_sha256: str) -> TransactionImport:
    actor, action = f"user:{user_id}", "transaction.import"
    parsed = parse(content, TRANSACTIONS)
    _check_for_confirm(db, actor, action, parsed, expected_sha256)
    prev = _previous_import(db, user_id, parsed.sha256)
    if prev:
        audit_repository.add(db, actor, action, f"import:{prev.id}", "rejected", "duplicate file")
        raise ConflictError(f"This exact file was already imported on {prev.created_at:%Y-%m-%d} "
                            f"({prev.row_count} rows). Nothing was imported.")
    try:
        record = TransactionImport(user_id=user_id, filename=filename, file_sha256=parsed.sha256,
                                   row_count=len(parsed.rows), status="imported")
        db.add(record)
        db.add_all([transaction_service.build(user_id, row) for row in parsed.rows])
        db.flush()
        audit_repository.add(db, actor, action, f"import:{record.id}", "success", f"{len(parsed.rows)} rows", commit=False)
        db.commit()                                    # one transaction: every row or none
        user_model_service.schedule_training(user_id)  # retrain the user's prediction model on the new data
        return record
    except IntegrityError as e:
        db.rollback()
        if _previous_import(db, user_id, parsed.sha256):   # the same file was imported concurrently
            raise ConflictError("This exact file was already imported. Nothing was imported.") from None
        return _failed(db, actor, action, e)
    except SQLAlchemyError as e:
        db.rollback()
        return _failed(db, actor, action, e)


# --- Budgets --------------------------------------------------------------------------------------------

def _budget_conflicts(db: Session, user_id: int, parsed: Parsed) -> None:
    """The existing rule (one budget per user, category and month; the DB unique constraint) applied
    before inserting: repeats inside the file and budgets that already exist become row errors.
    Existing budgets are never overwritten."""
    keys = {(r.category.value, r.month, r.year) for r in parsed.rows}
    existing = set()
    if keys:
        existing = set(db.execute(select(Budget.category, Budget.month, Budget.year).where(
            Budget.user_id == user_id, tuple_(Budget.category, Budget.month, Budget.year).in_(keys))).all())
    first_row: dict[tuple, int] = {}
    for row_no, r in zip(parsed.row_numbers, parsed.rows):
        key = (r.category.value, r.month, r.year)
        label = f"{key[0]} / {calendar.month_name[r.month]} {r.year}"
        if key in first_row:
            parsed.error(row_no, "category", f"{label} appears again (first on row {first_row[key]}); "
                                             "only one budget per category and month is allowed")
        elif key in existing:
            parsed.error(row_no, "category", f"A budget already exists for {label}. Edit it on the Budgets page instead")
        else:
            first_row[key] = row_no


def preview_budgets(db: Session, user_id: int, filename: str, content: bytes) -> ImportPreviewOut:
    parsed = parse(content, BUDGETS)
    _budget_conflicts(db, user_id, parsed)
    return _preview(filename, parsed)


def confirm_budgets(db: Session, user_id: int, content: bytes, expected_sha256: str) -> int:
    actor, action = f"user:{user_id}", "budget.import"
    parsed = parse(content, BUDGETS)
    _budget_conflicts(db, user_id, parsed)
    _check_for_confirm(db, actor, action, parsed, expected_sha256)
    try:
        db.add_all([budget_service.build(user_id, row) for row in parsed.rows])
        db.flush()
        audit_repository.add(db, actor, action, "import", "success", f"{len(parsed.rows)} rows", commit=False)
        db.commit()                                    # one transaction: every budget or none
        return len(parsed.rows)
    except IntegrityError as e:
        db.rollback()
        recheck = parse(content, BUDGETS)
        _budget_conflicts(db, user_id, recheck)
        if recheck.invalid:                            # a budget was created meanwhile (race)
            raise ConflictError("A budget in this file was created in the meantime. Nothing was imported; "
                                "preview the file again.") from None
        return _failed(db, actor, action, e)
    except SQLAlchemyError as e:
        db.rollback()
        return _failed(db, actor, action, e)

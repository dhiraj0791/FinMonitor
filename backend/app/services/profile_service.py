"""Account self-service: rename, change email, profile photo, export my data, delete my account."""

import csv
import io
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, UnprocessableError
from app.services.csv_import_service import PayloadTooLargeError
from app.core.security import verify_password
from app.models import Budget, Transaction, User
from app.repositories import audit_repository, user_repository
from app.services import email_verification_service, user_model_service


def _v(value: object) -> object:
    """An enum's value, or the value itself."""
    return getattr(value, "value", value)


# --- Account details ------------------------------------------------------------------------------------

def rename(db: Session, user: User, name: str) -> User:
    user.name = name
    db.commit()
    return user


def _check_password(db: Session, user: User, password: str, action: str) -> None:
    if not verify_password(password, user.password_hash):
        audit_repository.add(db, f"user:{user.id}", action, f"user:{user.id}", "rejected", "wrong password")
        raise ForbiddenError("Password is incorrect")   # 403, not 401: a wrong password must not end the login session


def start_email_change(db: Session, user: User, new_email: str, password: str):
    _check_password(db, user, password, "email.change")
    return email_verification_service.start_change(db, user, new_email)


def change_email(db: Session, user: User, new_email: str, password: str, code: str | None = None) -> User:
    _check_password(db, user, password, "email.change")
    email = new_email.lower()
    if get_settings().EMAIL_VERIFICATION_REQUIRED:   # the code emailed to the NEW address proves the owner
        if not code:
            raise UnprocessableError("Enter the code sent to the new email address.")
        email_verification_service.check_change(db, user.id, email, code)
    other = user_repository.get_by_email(db, email)
    if other and other.id != user.id:
        raise ConflictError("An account with this email already exists")
    user.email = email
    audit_repository.add(db, f"user:{user.id}", "email.change", f"user:{user.id}", "success", commit=False)
    db.commit()
    return user


def delete_account(db: Session, user: User, password: str) -> None:
    """Removes the user and everything they own (rows cascade), their photo and their prediction model."""
    _check_password(db, user, password, "account.delete")
    user_id = user.id
    db.delete(user)
    audit_repository.add(db, f"user:{user_id}", "account.delete", f"user:{user_id}", "success", commit=False)
    db.commit()
    remove_avatar(user_id)
    user_model_service.model_path(user_id).unlink(missing_ok=True)


# --- Profile photo ---------------------------------------------------------------------------------------

_SIGNATURES = ((b"\x89PNG\r\n\x1a\n", "png", "image/png"), (b"\xff\xd8\xff", "jpg", "image/jpeg"))


def _kind(data: bytes) -> tuple[str, str] | None:
    """The image type from the file's own first bytes; the uploaded name and content type are never trusted."""
    for magic, ext, mime in _SIGNATURES:
        if data.startswith(magic):
            return ext, mime
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp", "image/webp"
    return None


def avatar_dir() -> Path:
    return Path(get_settings().UPLOADS_DIR) / "avatars"


def _avatar_files(user_id: int) -> list[Path]:
    return [p for p in avatar_dir().glob(f"{user_id}.*") if p.suffix[1:] in {"png", "jpg", "webp"}]


def has_avatar(user_id: int) -> bool:
    return bool(_avatar_files(user_id))


def save_avatar(user_id: int, data: bytes) -> None:
    if len(data) > get_settings().AVATAR_MAX_BYTES:
        raise PayloadTooLargeError(f"The photo is larger than {get_settings().AVATAR_MAX_BYTES // 1024} KB")
    kind = _kind(data)
    if kind is None:
        raise UnprocessableError("Upload a PNG, JPEG or WebP image")
    remove_avatar(user_id)
    avatar_dir().mkdir(parents=True, exist_ok=True)
    (avatar_dir() / f"{user_id}.{kind[0]}").write_bytes(data)


def read_avatar(user_id: int) -> tuple[bytes, str]:
    files = _avatar_files(user_id)
    if not files:
        raise NotFoundError("No profile photo")
    data = files[0].read_bytes()
    kind = _kind(data)
    return data, kind[1] if kind else "application/octet-stream"


def remove_avatar(user_id: int) -> None:
    for p in _avatar_files(user_id):
        p.unlink(missing_ok=True)


# --- Export ------------------------------------------------------------------------------------------------

def _cell(value: object) -> str:
    """Stop spreadsheets from running a text cell as a formula (CSV injection)."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


def _csv(header: list[str], rows: list[list[object]]) -> str:
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow(header)
    writer.writerows([[_cell(c) for c in r] for r in rows])
    return out.getvalue()


def export_transactions(db: Session, user_id: int) -> str:
    """All of this user's transactions, in the same columns the CSV import reads."""
    txns = db.scalars(select(Transaction).where(Transaction.user_id == user_id).order_by(Transaction.date, Transaction.id))
    return _csv(["date", "description", "amount", "category", "type", "payment_method"],
                [[t.date.isoformat(), t.description, f"{t.amount:.2f}", _v(t.category), _v(t.transaction_type),
                  _v(t.payment_method) or ""] for t in txns])


def export_budgets(db: Session, user_id: int) -> str:
    budgets = db.scalars(select(Budget).where(Budget.user_id == user_id).order_by(Budget.year, Budget.month, Budget.category))
    return _csv(["year", "month", "category", "amount"],
                [[b.year, b.month, _v(b.category), f"{b.budget_amount:.2f}"] for b in budgets])

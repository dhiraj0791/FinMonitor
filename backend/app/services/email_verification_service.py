"""Registration step 1: send a 6-digit code to the email; then verify it to get a short-lived token.

Safeguards: the code is random (secrets), stored only as a salted hash, valid OTP_TTL_MINUTES, single use,
refused after OTP_MAX_ATTEMPTS wrong tries, and a new code can be requested only after OTP_RESEND_SECONDS.
The final registration then needs the token, so an address that was never verified cannot create an account.
"""

import hashlib
import hmac
import secrets
from datetime import timedelta

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import utcnow
from app.core.errors import ConflictError, NotFoundError, UnprocessableError
from app.core.rate_limit import RateLimitedError
from app.core.security import create_email_token
from app.models import EmailVerification
from app.repositories import user_repository
from app.schemas.user import CodeSentOut
from app.services import email_service


RESET_PREFIX = "reset:"   # reset codes share the table; the prefix keeps them apart from registration codes


def _hash(salt: str, code: str) -> str:
    return hashlib.sha256(f"{salt}:{code}".encode()).hexdigest()


def _aware(dt):
    """SQLite hands datetimes back without a timezone; everything stored here is UTC."""
    return dt if dt.tzinfo else dt.replace(tzinfo=utcnow().tzinfo)


def _latest(db: Session, email: str) -> EmailVerification | None:
    return db.scalar(select(EmailVerification).where(EmailVerification.email == email)
                     .order_by(EmailVerification.id.desc()).limit(1))


def start(db: Session, first_name: str, email: str) -> CodeSentOut:
    email = email.lower()
    if user_repository.get_by_email(db, email):
        raise ConflictError("An account with this email already exists")
    return _issue(db, email, email, first_name, "signup")


def start_reset(db: Session, email: str) -> CodeSentOut:
    """Forgot password step 1: the code goes only to an address that already has an account (404 otherwise)."""
    email = email.lower()
    user = user_repository.get_by_email(db, email)
    if user is None:
        raise NotFoundError("No account is registered with this email")
    return _issue(db, RESET_PREFIX + email, email, user.first_name or user.name.split(" ")[0], "reset")


def _issue(db: Session, key: str, email: str, first_name: str, kind: str) -> CodeSentOut:
    s = get_settings()
    now = utcnow()
    prev = _latest(db, key)
    if prev is not None:
        wait = s.OTP_RESEND_SECONDS - (now - _aware(prev.created_at)).total_seconds()
        if wait > 0:
            raise RateLimitedError(int(wait) + 1)           # 429: "wait before asking for another code"
    code = f"{secrets.randbelow(1_000_000):06d}"
    salt = secrets.token_hex(8)
    db.execute(delete(EmailVerification).where(EmailVerification.email == key))
    db.add(EmailVerification(email=key, salt=salt, code_hash=_hash(salt, code), attempts=0,
                             expires_at=now + timedelta(minutes=s.OTP_TTL_MINUTES)))
    db.commit()
    email_service.send_verification_code(email, first_name, code, kind)   # after the commit: a mail failure leaves a row the user can retry after the cooldown
    return CodeSentOut(expires_in_seconds=s.OTP_TTL_MINUTES * 60, resend_in_seconds=s.OTP_RESEND_SECONDS)


def change_key(user_id: int, new_email: str) -> str:
    return f"change:{user_id}:{new_email.lower()}"   # bound to the user AND the new address


def start_change(db: Session, user, new_email: str) -> CodeSentOut:
    """Profile email change: the code goes to the NEW address, which must be free."""
    email = new_email.lower()
    other = user_repository.get_by_email(db, email)
    if other is not None:
        raise ConflictError("An account with this email already exists")
    return _issue(db, change_key(user.id, email), email, user.first_name or user.name.split(" ")[0], "change")


def check_change(db: Session, user_id: int, new_email: str, code: str) -> None:
    _check(db, change_key(user_id, new_email), code)


def verify(db: Session, email: str, code: str) -> str:
    return create_email_token(_check(db, email.lower(), code))


def verify_reset(db: Session, email: str, code: str) -> str:
    # ponytail: same token type with a "reset:" subject; it never equals a real email, so registration rejects it
    return create_email_token(_check(db, RESET_PREFIX + email.lower(), code))


def _check(db: Session, key: str, code: str) -> str:
    s = get_settings()
    row = _latest(db, key)
    invalid = UnprocessableError("That code is not valid. Request a new one.")
    if row is None or _aware(row.expires_at) <= utcnow() or row.attempts >= s.OTP_MAX_ATTEMPTS:
        raise invalid
    if not hmac.compare_digest(_hash(row.salt, code), row.code_hash):
        row.attempts += 1
        db.commit()
        left = s.OTP_MAX_ATTEMPTS - row.attempts
        raise UnprocessableError("Incorrect code." + (f" {left} attempt{'s' if left != 1 else ''} left." if left > 0 else " Request a new one."))
    db.delete(row)                                           # single use
    db.commit()
    return key

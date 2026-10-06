"""Password hashing (stdlib scrypt) and JWT access tokens.

Passwords: salted scrypt with parameters from settings. Default N=2^14 (16384), r=8, p=5, one of
the configurations listed in the OWASP Password Storage Cheat Sheet (config.SCRYPT_REFERENCE_CONFIGS);
production refuses anything weaker than all of them. Each hash stores its own N, r and p, so older
hashes still verify and are upgraded at the next successful login (`needs_rehash`).

Tokens: HS256 only (the algorithm is pinned, so "alg: none" or RS/HS confusion can't be used).
Every token must carry sub, iat, exp and type="access"; anything missing, expired, malformed or
signed with another key is rejected the same way.
"""

import hashlib
import hmac
import secrets
from datetime import timedelta

import jwt

from app.core.config import get_settings
from app.core.database import utcnow

_ALGORITHM = "HS256"
_TOKEN_TYPE = "access"


def _params() -> tuple[int, int, int]:
    s = get_settings()
    return s.PASSWORD_SCRYPT_N, s.PASSWORD_SCRYPT_R, s.PASSWORD_SCRYPT_P


def _scrypt(password: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    # maxmem must cover 128*r*n bytes; keep a generous cap so a malformed stored hash can't DoS.
    return hashlib.scrypt(password.encode(), salt=salt, n=n, r=r, p=p, maxmem=256 * 1024 * 1024)


def hash_password(password: str) -> str:
    n, r, p = _params()
    salt = secrets.token_bytes(16)
    return f"scrypt${n}${r}${p}${salt.hex()}${_scrypt(password, salt, n, r, p).hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, n, r, p, salt_hex, digest_hex = stored.split("$")
        if scheme != "scrypt":
            return False
        digest = _scrypt(password, bytes.fromhex(salt_hex), int(n), int(r), int(p))
    except ValueError:
        return False
    return hmac.compare_digest(digest.hex(), digest_hex)


def needs_rehash(stored: str) -> bool:
    try:
        _, n, r, p, *_ = stored.split("$")
        return (int(n), int(r), int(p)) != _params()
    except ValueError:
        return True


def dummy_verify(password: str) -> None:
    """Spend the same hashing time as a real check when the account doesn't exist, so response
    timing doesn't reveal which emails are registered."""
    n, r, p = _params()
    _scrypt(password, b"\0" * 16, n, r, p)


def create_access_token(user_id: int) -> str:
    settings = get_settings()
    now = utcnow()
    claims = {"sub": str(user_id), "type": _TOKEN_TYPE, "iat": now,
              "exp": now + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)}
    return jwt.encode(claims, settings.SECRET_KEY, algorithm=_ALGORITHM)


def decode_access_token(token: str) -> int | None:
    """Returns the user id, or None for ANY invalid token (bad signature, expired, missing claims,
    wrong type, malformed). The caller turns None into a generic 401."""
    try:
        payload = jwt.decode(token, get_settings().SECRET_KEY, algorithms=[_ALGORITHM],
                             options={"require": ["sub", "exp", "iat", "type"]})
        if payload["type"] != _TOKEN_TYPE:
            return None
        return int(payload["sub"])
    except (jwt.PyJWTError, KeyError, ValueError, TypeError):
        return None


_EMAIL_TOKEN_TYPE = "email_verified"
_EMAIL_TOKEN_MINUTES = 30


def create_email_token(email: str) -> str:
    """Proof that `email` received and entered its code; accepted only by registration."""
    now = utcnow()
    claims = {"sub": email, "type": _EMAIL_TOKEN_TYPE, "iat": now, "exp": now + timedelta(minutes=_EMAIL_TOKEN_MINUTES)}
    return jwt.encode(claims, get_settings().SECRET_KEY, algorithm=_ALGORITHM)


def decode_email_token(token: str) -> str | None:
    """The verified email, or None for anything invalid, expired or of another token type (login tokens too)."""
    try:
        payload = jwt.decode(token, get_settings().SECRET_KEY, algorithms=[_ALGORITHM],
                             options={"require": ["sub", "exp", "iat", "type"]})
        return str(payload["sub"]) if payload["type"] == _EMAIL_TOKEN_TYPE else None
    except (jwt.PyJWTError, KeyError, ValueError, TypeError):
        return None

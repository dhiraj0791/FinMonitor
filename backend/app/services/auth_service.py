from sqlalchemy.orm import Session

from sqlalchemy.exc import IntegrityError

from app.core.config import get_settings
from app.core.errors import AuthError, ConflictError, ForbiddenError, UnprocessableError
from app.core.security import (
    create_access_token, decode_access_token, decode_email_token, dummy_verify, hash_password, needs_rehash, verify_password,
)
from app.models import User
from app.repositories import audit_repository, user_repository
from app.services.email_verification_service import RESET_PREFIX
from app.schemas.user import ChangePassword, LoginRequest, ResetPassword, UserCreate


def register(db: Session, data: UserCreate) -> User:
    email = data.email.lower()
    if get_settings().EMAIL_VERIFICATION_REQUIRED and decode_email_token(data.verification_token or "") != email:
        raise UnprocessableError("Verify your email address first.")
    if user_repository.get_by_email(db, email):
        raise ConflictError("An account with this email already exists")
    username = data.username.lower()
    if user_repository.get_by_username(db, username):
        raise ConflictError("That username is already taken")
    user = User(name=f"{data.first_name} {data.last_name}", first_name=data.first_name, last_name=data.last_name,
                username=username, email=email, password_hash=hash_password(data.password))
    try:
        return user_repository.add(db, user)
    except IntegrityError:   # the same email or username was taken between the checks and the insert
        db.rollback()
        raise ConflictError("That email or username is already taken") from None


def login(db: Session, data: LoginRequest) -> str:
    user = user_repository.get_by_login(db, data.email)
    # Same message AND the same hashing work for an unknown email and a wrong password, so
    # neither the response nor its timing reveals which accounts exist.
    if user is None:
        dummy_verify(data.password)
        raise AuthError("Invalid email or password")
    if not verify_password(data.password, user.password_hash):
        raise AuthError("Invalid email or password")
    if needs_rehash(user.password_hash):  # transparently upgrade old hashing parameters
        user.password_hash = hash_password(data.password)
        db.commit()
    return create_access_token(user.id)


def change_password(db: Session, user: User, data: ChangePassword) -> None:
    actor = f"user:{user.id}"
    if not verify_password(data.current_password, user.password_hash):
        audit_repository.add(db, actor, "password.change", f"user:{user.id}", "rejected", "wrong current password")
        raise ForbiddenError("Current password is incorrect")   # 403, not 401: clients treat 401 as "session expired"
    if data.new_password == data.current_password:
        raise ConflictError("The new password must be different from the current one")
    user.password_hash = hash_password(data.new_password)
    audit_repository.add(db, actor, "password.change", f"user:{user.id}", "success", commit=False)
    db.commit()


def reset_password(db: Session, data: ResetPassword) -> None:
    email = data.email.lower()
    user = user_repository.get_by_email(db, email)
    if user is None or decode_email_token(data.verification_token) != RESET_PREFIX + email:
        raise UnprocessableError("Verify your email address first.")
    user.password_hash = hash_password(data.new_password)
    audit_repository.add(db, f"user:{user.id}", "password.reset", f"user:{user.id}", "success", commit=False)
    db.commit()


def user_from_token(db: Session, token: str) -> User:
    user_id = decode_access_token(token)
    user = user_repository.get_by_id(db, user_id) if user_id is not None else None
    if not user:
        raise AuthError("Invalid or expired token")
    return user

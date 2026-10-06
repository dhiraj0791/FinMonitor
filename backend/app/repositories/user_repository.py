from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import User


def get_by_id(db: Session, user_id: int) -> User | None:
    return db.get(User, user_id)


def get_by_email(db: Session, email: str) -> User | None:
    return db.scalar(select(User).where(User.email == email))


def get_by_username(db: Session, username: str) -> User | None:
    return db.scalar(select(User).where(User.username == username.lower()))


def get_by_login(db: Session, identifier: str) -> User | None:
    """The account whose email OR username (case-insensitive) is `identifier`."""
    ident = identifier.strip().lower()
    return get_by_email(db, ident) if "@" in ident else get_by_username(db, ident)


def add(db: Session, user: User) -> User:
    db.add(user)
    db.commit()
    db.refresh(user)
    return user

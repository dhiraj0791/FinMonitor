from typing import Annotated

from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import AuthError, ForbiddenError
from app.models import User
from app.models.enums import UserRole
from app.services import auth_service

_bearer = HTTPBearer(auto_error=False)

DB = Annotated[Session, Depends(get_db)]


def get_current_user(
    db: DB, creds: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)]
) -> User:
    """The only source of user identity for authorization: the verified access token."""
    if not creds:
        raise AuthError("Not authenticated")
    return auth_service.user_from_token(db, creds.credentials)


CurrentUser = Annotated[User, Depends(get_current_user)]


def get_reviewer(user: CurrentUser) -> User:
    """Reviewer-only endpoints. The role comes from the database row of the token's user,
    never from the request."""
    if user.role != UserRole.REVIEWER:
        raise ForbiddenError("Reviewer access required")
    return user


Reviewer = Annotated[User, Depends(get_reviewer)]

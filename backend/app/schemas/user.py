from datetime import datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field

from app.schemas.common import NonEmptyStr


USERNAME_PATTERN = r"^[A-Za-z0-9_.]{3,30}$"


class RegisterStart(BaseModel):
    """Step 1 of registration: who the person is and where to send the verification code."""

    first_name: NonEmptyStr = Field(max_length=50)
    last_name: NonEmptyStr = Field(max_length=50)
    email: EmailStr


class RegisterVerify(BaseModel):
    email: EmailStr
    code: str = Field(pattern=r"^\d{6}$")


class VerificationOut(BaseModel):
    verification_token: str   # proves the email was verified; sent back with the final registration


class CodeSentOut(BaseModel):
    expires_in_seconds: int
    resend_in_seconds: int


class UserCreate(BaseModel):
    """Step 2: username and password, plus the token from the verified email."""

    first_name: NonEmptyStr = Field(max_length=50)
    last_name: NonEmptyStr = Field(max_length=50)
    email: EmailStr
    username: str = Field(pattern=USERNAME_PATTERN)
    password: str = Field(min_length=8, max_length=128)
    verification_token: str | None = Field(None, max_length=2000)   # required unless EMAIL_VERIFICATION_REQUIRED=false


class LoginRequest(BaseModel):
    email: str = Field(min_length=1, max_length=255)   # the email address OR the username
    # Bounded like registration: an unbounded password would make one request hash megabytes.
    password: str = Field(min_length=1, max_length=128)


class ChangePassword(BaseModel):
    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=8, max_length=128)


class RenameRequest(BaseModel):
    name: NonEmptyStr = Field(max_length=100)


class ChangeEmail(BaseModel):
    new_email: EmailStr
    password: str = Field(min_length=1, max_length=128)
    code: str | None = Field(None, pattern=r"^\d{6}$")   # from POST /email/start; required unless EMAIL_VERIFICATION_REQUIRED=false


class EmailChangeStart(BaseModel):
    new_email: EmailStr
    password: str = Field(min_length=1, max_length=128)


class PasswordConfirm(BaseModel):
    password: str = Field(min_length=1, max_length=128)


class UserOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    first_name: str | None = None
    last_name: str | None = None
    username: str | None = None
    email: str
    role: str  # "user" or "reviewer"; informational for the UI, enforced on the server
    created_at: datetime
    has_avatar: bool = False   # a profile photo exists (fetch it from GET /api/auth/avatar)


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"


class ForgotStart(BaseModel):
    email: EmailStr


class ResetPassword(BaseModel):
    email: EmailStr
    verification_token: str = Field(max_length=2000)
    new_password: str = Field(min_length=8, max_length=128)

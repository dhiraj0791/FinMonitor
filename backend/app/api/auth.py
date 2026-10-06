from fastapi import APIRouter, Request, Response, status
from starlette.datastructures import UploadFile

from app.api.deps import DB, CurrentUser
from app.core.config import get_settings
from app.core.errors import UnprocessableError
from app.core.rate_limit import client_ip, enforce
from app.schemas.user import (
    ChangeEmail, ChangePassword, CodeSentOut, EmailChangeStart, ForgotStart, LoginRequest, PasswordConfirm, RegisterStart, RegisterVerify, RenameRequest, ResetPassword,
    Token, UserCreate, UserOut, VerificationOut,
)
from app.services import auth_service, email_verification_service, profile_service

router = APIRouter(prefix="/api/auth", tags=["auth"])


@router.post("/register/start", response_model=CodeSentOut)
def register_start(data: RegisterStart, db: DB, request: Request):
    """Registration step 1: emails a 6-digit code to the address (409 if it already has an account)."""
    enforce("otp-start-ip", client_ip(request), "RATE_LIMIT_AUTH_PER_MINUTE")
    return email_verification_service.start(db, data.first_name, data.email)


@router.post("/register/verify", response_model=VerificationOut)
def register_verify(data: RegisterVerify, db: DB, request: Request):
    """Checks the code; the returned token must accompany the final POST /register."""
    enforce("otp-verify-ip", client_ip(request), "RATE_LIMIT_AUTH_PER_MINUTE")
    return VerificationOut(verification_token=email_verification_service.verify(db, data.email, data.code))


@router.post("/forgot-password/start", response_model=CodeSentOut)
def forgot_start(data: ForgotStart, db: DB, request: Request):
    """Forgot password step 1: emails a code to an address that has an account (404 if it has none)."""
    enforce("otp-start-ip", client_ip(request), "RATE_LIMIT_AUTH_PER_MINUTE")
    return email_verification_service.start_reset(db, data.email)


@router.post("/forgot-password/verify", response_model=VerificationOut)
def forgot_verify(data: RegisterVerify, db: DB, request: Request):
    enforce("otp-verify-ip", client_ip(request), "RATE_LIMIT_AUTH_PER_MINUTE")
    return VerificationOut(verification_token=email_verification_service.verify_reset(db, data.email, data.code))


@router.post("/forgot-password/reset", status_code=status.HTTP_204_NO_CONTENT)
def forgot_reset(data: ResetPassword, db: DB, request: Request):
    enforce("reset-ip", client_ip(request), "RATE_LIMIT_AUTH_PER_MINUTE")
    auth_service.reset_password(db, data)


@router.post("/register", response_model=UserOut, status_code=status.HTTP_201_CREATED)
def register(data: UserCreate, db: DB, request: Request):
    enforce("register-ip", client_ip(request), "RATE_LIMIT_AUTH_PER_MINUTE")
    return auth_service.register(db, data)


@router.post("/login", response_model=Token)
def login(data: LoginRequest, db: DB, request: Request):
    # Per IP (one client guessing many accounts) and per email (many clients guessing one account).
    enforce("login-ip", client_ip(request), "RATE_LIMIT_AUTH_PER_MINUTE")
    enforce("login-email", data.email.lower(), "RATE_LIMIT_AUTH_PER_MINUTE")
    return Token(access_token=auth_service.login(db, data))


@router.post("/change-password", status_code=status.HTTP_204_NO_CONTENT)
def change_password(data: ChangePassword, db: DB, user: CurrentUser):
    # Guessing the current password is bounded like login: per user.
    enforce("change-password", str(user.id), "RATE_LIMIT_AUTH_PER_MINUTE")
    auth_service.change_password(db, user, data)


def _out(user) -> UserOut:
    out = UserOut.model_validate(user)
    out.has_avatar = profile_service.has_avatar(user.id)
    return out


@router.get("/me", response_model=UserOut)
def me(user: CurrentUser):
    return _out(user)


@router.put("/me", response_model=UserOut)
def rename(data: RenameRequest, db: DB, user: CurrentUser):
    return _out(profile_service.rename(db, user, data.name))


@router.post("/email/start", response_model=CodeSentOut)
def change_email_start(data: EmailChangeStart, db: DB, user: CurrentUser):
    """Profile email change step 1: checks the password and emails a code to the NEW address."""
    enforce("account-password", str(user.id), "RATE_LIMIT_AUTH_PER_MINUTE")
    return profile_service.start_email_change(db, user, data.new_email, data.password)


@router.put("/email", response_model=UserOut)
def change_email(data: ChangeEmail, db: DB, user: CurrentUser):
    enforce("account-password", str(user.id), "RATE_LIMIT_AUTH_PER_MINUTE")   # the password is checked: bound guessing
    return _out(profile_service.change_email(db, user, data.new_email, data.password, data.code))


@router.post("/delete-account", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(data: PasswordConfirm, db: DB, user: CurrentUser):
    enforce("account-password", str(user.id), "RATE_LIMIT_AUTH_PER_MINUTE")
    profile_service.delete_account(db, user, data.password)


# --- Profile photo (the body-size middleware gives exactly this path its own small cap, see app.main) ---

AVATAR_PATH = "/api/auth/avatar"


@router.put("/avatar", response_model=UserOut)
async def upload_avatar(request: Request, user: CurrentUser):
    if not request.headers.get("content-type", "").lower().startswith("multipart/form-data"):
        raise UnprocessableError("Upload the image as multipart/form-data in a field named 'file'")
    async with request.form(max_files=1, max_fields=1, max_part_size=1024) as form:
        upload = form.get("file")
        if not isinstance(upload, UploadFile):
            raise UnprocessableError("Attach the image in a form field named 'file'")
        data = await upload.read(get_settings().AVATAR_MAX_BYTES + 1)
    profile_service.save_avatar(user.id, data)
    return _out(user)


@router.get("/avatar")
def get_avatar(user: CurrentUser):
    data, mime = profile_service.read_avatar(user.id)
    return Response(content=data, media_type=mime)


@router.delete("/avatar", status_code=status.HTTP_204_NO_CONTENT)
def delete_avatar(user: CurrentUser) -> None:
    profile_service.remove_avatar(user.id)

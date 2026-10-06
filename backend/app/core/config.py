from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]


# scrypt (N, r, p) configurations listed in the OWASP Password Storage Cheat Sheet (all r=8).
# Production requires a configuration at least as strong as one of these in EVERY parameter
# (N >= N_ref, r >= 8, p >= p_ref); a large p cannot compensate for a small N or r.
SCRYPT_REFERENCE_CONFIGS: tuple[tuple[int, int, int], ...] = (
    (2**17, 8, 1),
    (2**16, 8, 2),
    (2**15, 8, 3),
    (2**14, 8, 5),
    (2**13, 8, 10),
)


def scrypt_meets_reference(n: int, r: int, p: int) -> bool:
    return any(n >= rn and r >= rr and p >= rp for rn, rr, rp in SCRYPT_REFERENCE_CONFIGS)


class Settings(BaseSettings):
    """Environment-driven settings. Values come from env vars or backend/.env."""

    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", extra="ignore")

    # SQLite file; absolute default so it doesn't depend on the directory uvicorn is started from.
    DATABASE_URL: str = f"sqlite:///{(BACKEND_DIR / 'finance.db').as_posix()}"
    SECRET_KEY: str = Field(min_length=32)
    ACCESS_TOKEN_EXPIRE_MINUTES: int = Field(60, ge=1, le=24 * 60)
    ENVIRONMENT: Literal["development", "test", "production"] = "development"
    CORS_ORIGINS: str = "http://localhost:5173"

    # --- Security hardening (Phase 7) -----------------------------------------------------------
    # Password hashing (scrypt). Default: N=2^14 (16384), r=8, p=5, which is one of the
    # configurations listed in the OWASP Password Storage Cheat Sheet (see SCRYPT_REFERENCE_CONFIGS).
    # OWASP also lists stronger options (e.g. N=2^17, r=8, p=1) to prefer where hardware allows.
    # Stored hashes carry their own parameters, so changing these upgrades users at next login.
    PASSWORD_SCRYPT_N: int = Field(2**14, ge=2**10)
    PASSWORD_SCRYPT_R: int = Field(8, ge=1)
    PASSWORD_SCRYPT_P: int = Field(5, ge=1)
    MAX_REQUEST_BYTES: int = Field(64 * 1024, ge=1024)        # larger bodies get 413
    RATE_LIMIT_ENABLED: bool = True
    RATE_LIMIT_AUTH_PER_MINUTE: int = Field(10, ge=1)          # login / register, per client IP (+ per email)
    RATE_LIMIT_CLASSIFY_PER_MINUTE: int = Field(60, ge=1)      # per user
    RATE_LIMIT_GENERATE_PER_MINUTE: int = Field(6, ge=1)       # forecast generation, per user
    RATE_LIMIT_FEEDBACK_PER_MINUTE: int = Field(60, ge=1)      # per user
    RATE_LIMIT_REVIEW_PER_MINUTE: int = Field(120, ge=1)       # review decisions, per reviewer
    RATE_LIMIT_IMPORT_PER_MINUTE: int = Field(20, ge=1)        # CSV import confirmations, per user (several files per upload)
    RATE_LIMIT_IMPORT_PREVIEW_PER_MINUTE: int = Field(40, ge=1)  # CSV previews (validation only), per user
    # CSV import: its own bounded upload limit (the global MAX_REQUEST_BYTES still applies everywhere else).
    CSV_MAX_FILE_SIZE_MB: int = Field(5, ge=1, le=20)
    # Profile photos: stored as files (never in the database) under backend/uploads/avatars/<user id>.<ext>.
    UPLOADS_DIR: str = str(Path(__file__).resolve().parents[2] / "uploads")
    AVATAR_MAX_BYTES: int = Field(10 * 1024 * 1024, ge=1024, le=10 * 1024 * 1024)
    CSV_MAX_ROWS: int = Field(10_000, ge=1, le=50_000)
    HSTS_ENABLED: bool = False   # only when the site is actually served over HTTPS
    # If true, startup FAILS when a production model can't be loaded. Default false keeps the
    # deliberate behaviour: ML features return 503 while transactions/budgets keep working.
    REQUIRE_MODELS_AT_STARTUP: bool = False

    # PRODUCTION model versions. Server-side only: clients can never choose an artifact.
    # Always an explicit X.Y.Z: a newly trained candidate is never served until someone
    # activates it here (`python -m app.manage activate ...`); rollback = set the old version.
    CLASSIFIER_VERSION: str = Field("1.0.0", pattern=r"^\d+\.\d+\.\d+$")
    # Policy, not a guarantee: below this probability the UI asks the user to confirm.
    CLASSIFIER_CONFIDENCE_THRESHOLD: float = Field(0.70, ge=0, le=1)

    # Registration: the email address is verified with a 6-digit code sent by SMTP before the account is created.
    # With SMTP_HOST empty, development / test only LOG the code on the server (never in production).
    EMAIL_VERIFICATION_REQUIRED: bool = True
    SMTP_HOST: str = ""
    SMTP_PORT: int = Field(587, ge=1, le=65535)
    SMTP_USERNAME: str = ""
    SMTP_PASSWORD: str = ""
    SMTP_FROM: str = ""                       # e.g. FinMonitor <no-reply@example.com>; defaults to SMTP_USERNAME
    SMTP_SECURITY: Literal["starttls", "ssl", "none"] = "starttls"   # 587 -> starttls, 465 -> ssl
    APP_NAME: str = "FinMonitor"              # shown in emails
    LOGO_URL: str = ""                        # optional public https URL of the logo for the email header (empty = none)
    OTP_TTL_MINUTES: int = Field(10, ge=1, le=60)
    OTP_MAX_ATTEMPTS: int = Field(5, ge=1, le=10)
    OTP_RESEND_SECONDS: int = Field(60, ge=0, le=600)

    BUDGET_PREDICTOR_VERSION: str = Field("1.0.0", pattern=r"^\d+\.\d+\.\d+$")
    # Predictions use a model trained from each user's own transactions. "background": training runs
    # after the user's data changes and the saved model is reused. "inline": the model is trained
    # inside each prediction request and nothing is saved (used by the tests).
    PREDICTION_TRAINING: Literal["background", "inline"] = "background"
    # Where each user's trained model is saved: backend/artifacts/budget_predictor/<user id>.joblib
    USER_MODELS_DIR: str = str(Path(__file__).resolve().parents[2] / "artifacts" / "budget_predictor")
    # Consecutive logged months required right before the predicted month. 1 is enough to get a prediction
    # (the average of the months logged); a model is only TRAINED from 2+ months (see MIN_MONTHS).
    PREDICTION_MIN_HISTORY_MONTHS: int = Field(1, ge=1, le=24)

    # Budget alert thresholds, in % of the budget used (deterministic rules, no ML):
    #   < WARNING normal | < NEAR_LIMIT warning | < EXCEEDED near_limit | >= EXCEEDED exceeded
    BUDGET_WARNING_PCT: float = Field(70, gt=0)
    BUDGET_NEAR_LIMIT_PCT: float = Field(90, gt=0)
    BUDGET_EXCEEDED_PCT: float = Field(100, gt=0)

    # Real-world evidence thresholds (Phase 6). OPERATIONAL limits that decide whether results are
    # reported as "insufficient evidence", "early evidence" or "sufficient evidence for comparison".
    # They are not statistical guarantees and never activate a model.
    EVIDENCE_EARLY_APPROVED_FEEDBACK: int = Field(10, ge=1)
    EVIDENCE_MIN_APPROVED_FEEDBACK: int = Field(50, ge=1)
    EVIDENCE_MIN_COMPLETED_FORECAST_MONTHS: int = Field(1, ge=1)
    EVIDENCE_EARLY_REAL_FORECASTS: int = Field(5, ge=1)
    EVIDENCE_MIN_REAL_FORECASTS: int = Field(30, ge=1)
    EVIDENCE_MIN_CALIBRATION_SAMPLES: int = Field(200, ge=1)

    # Unusual-spending rule: flag when this month > max(mean + K*std, mean*(1+R)) of recent months.
    ANOMALY_STD_MULTIPLIER: float = Field(2.0, gt=0)
    ANOMALY_MIN_RELATIVE_INCREASE: float = Field(0.25, ge=0)
    ANOMALY_MIN_HISTORY_MONTHS: int = Field(3, ge=2)
    ANOMALY_HISTORY_MONTHS: int = Field(6, ge=2)

    @model_validator(mode="after")
    def _thresholds_ordered(self) -> "Settings":
        if not self.EVIDENCE_EARLY_APPROVED_FEEDBACK <= self.EVIDENCE_MIN_APPROVED_FEEDBACK:
            raise ValueError("EVIDENCE_EARLY_APPROVED_FEEDBACK must be <= EVIDENCE_MIN_APPROVED_FEEDBACK")
        if not self.EVIDENCE_EARLY_REAL_FORECASTS <= self.EVIDENCE_MIN_REAL_FORECASTS:
            raise ValueError("EVIDENCE_EARLY_REAL_FORECASTS must be <= EVIDENCE_MIN_REAL_FORECASTS")
        if not self.BUDGET_WARNING_PCT < self.BUDGET_NEAR_LIMIT_PCT < self.BUDGET_EXCEEDED_PCT:
            raise ValueError("Budget thresholds must satisfy WARNING < NEAR_LIMIT < EXCEEDED")
        return self

    @model_validator(mode="after")
    def _production_is_safe(self) -> "Settings":
        """Refuse to start production with settings that are only acceptable for development."""
        if self.ENVIRONMENT != "production":
            return self
        problems = []
        lowered = self.SECRET_KEY.lower()
        placeholder = any(p in lowered for p in ("change-me", "changeme", "secret-key", "example", "test-secret",
                                                 "placeholder"))
        if placeholder or len(set(self.SECRET_KEY)) < 16:
            problems.append("SECRET_KEY looks like a placeholder or has too little variety; generate one with "
                            "python -c \"import secrets; print(secrets.token_urlsafe(48))\"")
        origins = self.cors_origins
        if not origins or any(o == "*" or not o.startswith("https://") for o in origins):
            problems.append("CORS_ORIGINS must list explicit https:// origins (no '*') in production")
        if not scrypt_meets_reference(self.PASSWORD_SCRYPT_N, self.PASSWORD_SCRYPT_R, self.PASSWORD_SCRYPT_P):
            problems.append(
                f"scrypt parameters N={self.PASSWORD_SCRYPT_N}, r={self.PASSWORD_SCRYPT_R}, p={self.PASSWORD_SCRYPT_P} "
                "are weaker than every reference configuration (N, r, p) in SCRYPT_REFERENCE_CONFIGS")
        if not self.RATE_LIMIT_ENABLED:
            problems.append("RATE_LIMIT_ENABLED must be true in production")
        if self.EMAIL_VERIFICATION_REQUIRED and not self.SMTP_HOST:
            problems.append("SMTP_HOST must be set in production (registration sends a verification code by email)")
        if problems:
            raise ValueError("Unsafe production configuration: " + "; ".join(problems))
        return self

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]  # required values come from the environment

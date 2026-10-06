import os
import re
import tempfile
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

# Must be set before the app is imported: settings and the engine are built at import time.
# Tests use their own throwaway SQLite file, never the app's finance.db. One folder per run, so two pytest
# runs at once (e.g. two terminals) never share or drop each other's tables.
_run_dir = Path(tempfile.mkdtemp(prefix="finmonitor-tests-"))
_db_file = _run_dir / "finance_test.db"
os.environ["DATABASE_URL"] = f"sqlite:///{_db_file.as_posix()}"
# Files the app writes per user must never touch the real backend/artifacts or backend/uploads: the real
# user 1's prediction model is backend/artifacts/budget_predictor/1.joblib, and test users get ids 1, 2, ...
# (Phase 9: a delete-account test removed the real 1.joblib.) Tests that need a specific folder still patch it.
os.environ["USER_MODELS_DIR"] = str(_run_dir / "user_models")
os.environ["UPLOADS_DIR"] = str(_run_dir / "uploads")
os.environ["SECRET_KEY"] = "test-secret-key-that-is-at-least-32-characters-long"
os.environ["ENVIRONMENT"] = "test"
# Suite-wide speed/stability settings. Security tests re-enable rate limiting explicitly, and a
# test asserts the production password-hashing defaults (p=5); here p=1 keeps ~300 hashes fast.
os.environ["RATE_LIMIT_ENABLED"] = "false"
os.environ["PASSWORD_SCRYPT_P"] = "1"
# The tests must never send real mail, whatever backend/.env contains: no SMTP host, and a fixed sender.
os.environ["SMTP_HOST"] = ""
os.environ["SMTP_USERNAME"] = ""
os.environ["SMTP_PASSWORD"] = ""
os.environ["SMTP_FROM"] = ""
os.environ["EMAIL_VERIFICATION_REQUIRED"] = "false"   # most tests register directly; test_email_verification turns it on
os.environ["PREDICTION_TRAINING"] = "inline"   # per-user models are trained inside the request, nothing saved

from fastapi.testclient import TestClient  # noqa: E402

import app.models  # noqa: E402,F401
from sqlalchemy import text  # noqa: E402

from app.core.database import Base, SessionLocal, engine, init_db  # noqa: E402
from app.main import app  # noqa: E402

Headers = dict[str, str]


def uname(email: str) -> str:
    """A valid, unique-per-email username for test accounts."""
    return ("u_" + re.sub(r"[^a-z0-9]", "_", email.split("@")[0].lower()))[:30]


@pytest.fixture(scope="session", autouse=True)
def _migrated_schema() -> None:
    # The test schema is built by the real Alembic migrations, once per session.
    Base.metadata.drop_all(engine)
    with engine.begin() as c:
        c.execute(text("DROP TABLE IF EXISTS alembic_version"))
    init_db()


@pytest.fixture(autouse=True)
def _reset_rate_limits() -> None:
    from app.core.rate_limit import limiter

    limiter.reset()


@pytest.fixture(autouse=True)
def _fresh_db(_migrated_schema) -> Iterator[None]:
    # Empty every table (children first) so each test starts clean; the schema is kept.
    with engine.begin() as c:
        for table in reversed(Base.metadata.sorted_tables):
            c.execute(table.delete())
    yield


@pytest.fixture
def db():
    with SessionLocal() as session:
        yield session


@pytest.fixture
def client() -> Iterator[TestClient]:
    with TestClient(app) as c:
        yield c


@pytest.fixture
def make_user(client: TestClient) -> Callable[[str], Headers]:
    """Registers + logs in a user, returns auth headers for them."""

    def _make(email: str = "alice@example.com") -> Headers:
        r = client.post("/api/auth/register", json={"first_name": "Test", "last_name": "User", "username": uname(email), "email": email,
                                                "password": "s3cret-pass"})
        assert r.status_code == 201, r.text
        r = client.post("/api/auth/login", json={"email": email, "password": "s3cret-pass"})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    return _make


@pytest.fixture
def auth(make_user) -> Headers:
    return make_user()


@pytest.fixture
def budget_model(client, tmp_path):
    """A trained budget predictor saved via the registry and loaded the way the app loads it.
    Depends on `client` so it runs after app startup (which loads the real artifact)."""
    from app.ml.models.registry import artifact_path
    from app.services import prediction_service
    from tests.ml_fixtures import trained_predictor

    model = trained_predictor()
    model.save(artifact_path(model.name, model.version, tmp_path))
    assert prediction_service.load_predictor(tmp_path) is not None
    return model


@pytest.fixture
def no_budget_model(client, tmp_path):
    from app.services import prediction_service

    prediction_service._predictor = None   # predictions load no model file; simulate the engine being unavailable


@pytest.fixture
def classifier_model(client, tmp_path):
    """Tiny trained classifier (Food / Transportation / Bills) loaded as production 1.0.0."""
    from app.ml.classification.expense_classifier import ExpenseClassifier
    from app.ml.models.registry import artifact_path
    from app.services import classification_service
    from tests.ml_fixtures import tiny_xy

    clf = ExpenseClassifier(version="1.0.0")
    clf.train(*tiny_xy())
    clf.save(artifact_path(clf.name, clf.version, tmp_path / "artifacts"))
    assert classification_service.load_classifier(tmp_path / "artifacts") is not None
    return clf


@pytest.fixture
def make_reviewer(make_user):
    """A reviewer is a normal account whose role was changed server-side (as `app.manage set-role` does)."""
    from app.models import User

    def _make(email: str = "rev@example.com") -> Headers:
        headers = make_user(email)
        with SessionLocal() as s:
            s.query(User).filter(User.email == email).one().role = "reviewer"
            s.commit()
        return headers

    return _make

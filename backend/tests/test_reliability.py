"""Phase 7 reliability: readiness, startup failure modes, ML failure isolation, backup/restore."""

import os
import shutil
import sqlite3
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

import app.main as main_module
from app.core.config import BACKEND_DIR, get_settings
from app.core.database import init_db, readiness_checks
from app.ml.classification.expense_classifier import ExpenseClassifier
from app.ml.models.registry import artifact_path, load_configured
from app.services import classification_service, prediction_service
from tests.ml_fixtures import tiny_xy


# --- Health / readiness --------------------------------------------------------------------------

def test_health_is_minimal(client):
    r = client.get("/api/health")
    assert r.status_code == 200 and r.json() == {"status": "ok"}


def test_ready_reports_components_without_details(client, classifier_model, budget_model):
    r = client.get("/api/ready")
    assert r.status_code == 200
    assert r.json() == {"status": "ready", "checks": {"database": "ok", "schema": "ok", "classifier": "available",
                                                      "budget_predictor": "available"}}


def test_ready_is_degraded_not_down_without_models(client, tmp_path):
    classification_service.load_classifier(tmp_path)
    prediction_service.load_predictor(tmp_path)
    r = client.get("/api/ready")
    assert r.status_code == 200 and r.json()["status"] == "degraded"


def test_readiness_detects_unreachable_database_and_outdated_schema(tmp_path):
    missing = create_engine(f"sqlite:///{(tmp_path / 'no' / 'such' / 'dir.db').as_posix()}")
    assert readiness_checks(missing) == {"database": "unavailable", "schema": "unknown"}
    eng = create_engine(f"sqlite:///{(tmp_path / 'old.db').as_posix()}")
    init_db(eng)
    with eng.begin() as c:
        c.execute(text("UPDATE alembic_version SET version_num = '0002'"))
    assert readiness_checks(eng) == {"database": "ok", "schema": "outdated"}


# --- Startup ---------------------------------------------------------------------------------------

def _run(code, **env):
    base = {"SYSTEMROOT": os.environ.get("SYSTEMROOT", ""), "PATH": os.environ.get("PATH", "")}
    return subprocess.run([sys.executable, "-c", code], cwd=BACKEND_DIR, env=base | env, capture_output=True, text=True, timeout=120)


def test_startup_fails_clearly_without_a_secret():
    # _env_file=None: ignore backend/.env, which provides a SECRET_KEY on a developer machine.
    out = _run("from app.core.config import Settings; Settings(_env_file=None)")
    assert out.returncode != 0 and "SECRET_KEY" in out.stderr


def test_required_models_missing_stops_startup(monkeypatch, tmp_path):
    monkeypatch.setattr(get_settings(), "REQUIRE_MODELS_AT_STARTUP", True)
    monkeypatch.setattr(main_module, "load_classifier", lambda: classification_service.load_classifier(tmp_path))
    with pytest.raises(RuntimeError, match="unavailable"):
        with TestClient(main_module.app):
            pass


def test_default_startup_tolerates_missing_models(monkeypatch, tmp_path, auth):
    monkeypatch.setattr(main_module, "load_classifier", lambda: classification_service.load_classifier(tmp_path))
    monkeypatch.setattr(main_module, "load_predictor", lambda: prediction_service.load_predictor(tmp_path))
    with TestClient(main_module.app) as c:
        assert c.post("/api/transactions/classify", headers=auth, json={"description": "uber"}).status_code == 503
        assert c.post("/api/predictions/generate", headers=auth).status_code == 200   # no model file needed
        assert c.post("/api/transactions", headers=auth, json={"date": "2026-09-10", "description": "manual", "amount": 5,
                                                               "transaction_type": "expense", "category": "Other"}).status_code == 201
        for path in ("/api/analytics/overview", "/api/analytics/trends", "/api/budgets/status", "/api/analytics/anomalies"):
            assert c.get(path, headers=auth).status_code == 200, path


# --- Model artifacts ------------------------------------------------------------------------------

def test_broken_candidate_cannot_affect_production(tmp_path):
    good = ExpenseClassifier(version="1.0.0")
    good.train(*tiny_xy())
    good.save(artifact_path(good.name, "1.0.0", tmp_path))
    broken = artifact_path(good.name, "1.1.0", tmp_path)
    broken.write_bytes(b"corrupted candidate")
    assert load_configured(ExpenseClassifier, "1.0.0", tmp_path).version == "1.0.0"
    assert load_configured(ExpenseClassifier, "1.1.0", tmp_path) is None     # controlled failure, no fallback


def test_broken_production_is_a_controlled_failure_not_a_fallback(tmp_path, client, auth):
    good = ExpenseClassifier(version="1.1.0")
    good.train(*tiny_xy())
    good.save(artifact_path(good.name, "1.1.0", tmp_path))                     # a different, valid version exists
    artifact_path(good.name, "1.0.0", tmp_path).write_bytes(b"corrupted production")
    assert classification_service.load_classifier(tmp_path) is None            # never silently serves 1.1.0
    assert client.post("/api/transactions/classify", headers=auth, json={"description": "uber"}).status_code == 503


# --- Backup & restore -------------------------------------------------------------------------------

def test_backup_and_restore_round_trip(tmp_path, monkeypatch):
    from app.manage import backup, restore

    db = tmp_path / "live.db"
    eng = create_engine(f"sqlite:///{db.as_posix()}")
    init_db(eng)
    with eng.begin() as c:
        c.execute(text("INSERT INTO users (name, email, password_hash, role, created_at, updated_at) "
                       "VALUES ('A', 'a@x.com', 'h', 'user', '2026-01-01', '2026-01-01')"))
    eng.dispose()
    monkeypatch.setattr(get_settings(), "DATABASE_URL", f"sqlite:///{db.as_posix()}")

    snap = tmp_path / "backup.db"
    assert "integrity ok" in backup(snap)
    with pytest.raises(SystemExit, match="never overwritten"):
        backup(snap)
    with sqlite3.connect(db) as c:                       # damage the live data after the backup
        c.execute("DELETE FROM users")
    assert "Restored" in restore(snap)
    with sqlite3.connect(db) as c:
        assert c.execute("SELECT email FROM users").fetchall() == [("a@x.com",)]
        assert c.execute("SELECT version_num FROM alembic_version").fetchone() == ("0005",)  # schema current
    assert (tmp_path / "live.db.before-restore").exists()   # the restore itself can be undone

    bad = tmp_path / "bad.db"
    bad.write_bytes(b"not a database")
    with pytest.raises(SystemExit, match="fails its integrity check"):   # Phase 9: was a raw sqlite3 error
        restore(bad)


def test_restore_rejects_corrupt_backup_clearly_and_changes_nothing(tmp_path, monkeypatch):
    """Phase 9 regression: a truncated backup used to crash with a raw sqlite3 traceback."""
    from app.manage import backup, restore

    db = tmp_path / "live.db"
    eng = create_engine(f"sqlite:///{db.as_posix()}")
    init_db(eng)
    eng.dispose()
    monkeypatch.setattr(get_settings(), "DATABASE_URL", f"sqlite:///{db.as_posix()}")
    snap = tmp_path / "backup.db"
    backup(snap)
    truncated = tmp_path / "truncated.db"
    truncated.write_bytes(snap.read_bytes()[:4096])
    before = db.read_bytes()
    for bad in (truncated, tmp_path / "missing.db"):
        with pytest.raises(SystemExit, match="fails its integrity check; nothing changed"):
            restore(bad)
    assert db.read_bytes() == before and not (tmp_path / "live.db.before-restore").exists()


def test_the_suite_never_points_at_real_data_or_artifacts():
    """Phase 9 regression: tests ran with the default USER_MODELS_DIR, so a delete-account test (test user id 1)
    deleted the real user 1's backend/artifacts/budget_predictor/1.joblib. Everything per-run must be outside backend/."""
    s = get_settings()
    db = s.DATABASE_URL.removeprefix("sqlite:///")
    for path in (db, s.USER_MODELS_DIR, s.UPLOADS_DIR):
        resolved = os.path.realpath(path)
        assert not resolved.lower().startswith(os.path.realpath(BACKEND_DIR).lower() + os.sep), resolved


def test_restore_while_database_in_use_is_refused_clearly_and_changes_nothing(tmp_path, monkeypatch):
    """Phase 9 (release validation): on Windows a running backend keeps the WAL open, so restore failed with a raw
    PermissionError traceback and left a stray .before-restore copy that blocked the next attempt."""
    from app import manage

    db = tmp_path / "live.db"
    eng = create_engine(f"sqlite:///{db.as_posix()}")
    init_db(eng)
    eng.dispose()
    monkeypatch.setattr(get_settings(), "DATABASE_URL", f"sqlite:///{db.as_posix()}")
    snap = tmp_path / "backup.db"
    manage.backup(snap)
    before = db.read_bytes()

    def in_use(*_a, **_k):
        raise PermissionError(32, "The process cannot access the file because it is being used by another process")
    real_copy = shutil.copy2
    monkeypatch.setattr(manage.shutil, "copy2", lambda src, dst: real_copy(src, dst) if str(dst).endswith(".before-restore") else in_use())
    with pytest.raises(SystemExit, match="database is in use .* nothing changed"):
        manage.restore(snap)
    assert db.read_bytes() == before and not (tmp_path / "live.db.before-restore").exists()

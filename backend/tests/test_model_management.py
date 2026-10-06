"""Production vs candidate: explicit activation, rollback, read-only status, export of approved data."""

import hashlib
import json

import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.manage import activate, set_env_value, set_role
from app.ml.classification.expense_classifier import ExpenseClassifier
from app.ml.classification.reviewed_dataset import export_reviewed
from app.ml.models.registry import artifact_path
from app.models import User
from app.services import model_status_service
from tests.ml_fixtures import tiny_xy


@pytest.mark.parametrize("value", ["latest", "../1.0.0", "1.0", "1.0.0; rm -rf /"])
def test_production_version_must_be_explicit(value):
    with pytest.raises(ValidationError):
        Settings(CLASSIFIER_VERSION=value)
    with pytest.raises(ValidationError):
        Settings(BUDGET_PREDICTOR_VERSION=value)


def _saved(tmp_path, version):
    clf = ExpenseClassifier(version=version)
    clf.train(*tiny_xy())
    return clf.save(artifact_path(clf.name, version, tmp_path))


def test_activate_and_rollback_only_change_the_env_setting(tmp_path):
    env = tmp_path / ".env"
    env.write_text("SECRET_KEY=keep-me\nCLASSIFIER_VERSION=1.0.0\nOTHER=1\n")
    p100, p110 = _saved(tmp_path, "1.0.0"), _saved(tmp_path, "1.1.0")
    digest = {p: hashlib.sha256(p.read_bytes()).hexdigest() for p in (p100, p110)}

    msg = activate("expense_classifier", "1.1.0", tmp_path, env)
    assert "Restart the backend" in msg and "activate expense_classifier" in msg
    assert env.read_text() == "SECRET_KEY=keep-me\nCLASSIFIER_VERSION=1.1.0\nOTHER=1\n"
    activate("expense_classifier", "1.0.0", tmp_path, env)                       # rollback
    assert "CLASSIFIER_VERSION=1.0.0" in env.read_text()
    assert {p: hashlib.sha256(p.read_bytes()).hexdigest() for p in (p100, p110)} == digest  # artifacts untouched


def test_activate_refuses_missing_corrupted_or_odd_versions(tmp_path):
    env = tmp_path / ".env"
    with pytest.raises(SystemExit, match="No artifact"):
        activate("expense_classifier", "9.9.9", tmp_path, env)
    with pytest.raises(SystemExit, match="X.Y.Z"):
        activate("expense_classifier", "../../etc/passwd", tmp_path, env)
    with pytest.raises(SystemExit, match="Unknown model"):
        activate("../evil", "1.0.0", tmp_path, env)
    bad = artifact_path("expense_classifier", "2.0.0", tmp_path)
    bad.parent.mkdir(parents=True)
    bad.write_bytes(b"not a model")
    with pytest.raises(Exception):
        activate("expense_classifier", "2.0.0", tmp_path, env)
    assert not env.exists()  # nothing was written by any failed activation


def test_set_env_value_appends_when_missing(tmp_path):
    env = tmp_path / ".env"
    env.write_text("A=1\n")
    set_env_value(env, "BUDGET_PREDICTOR_VERSION", "1.2.0")
    assert env.read_text() == "A=1\nBUDGET_PREDICTOR_VERSION=1.2.0\n"


def test_status_marks_production_and_candidates(tmp_path):
    for v in ("1.0.0", "1.1.0"):
        _saved(tmp_path, v)
        (tmp_path / "expense_classifier" / f"{v}.json").write_text(json.dumps(
            {"training_timestamp": "2026-10-01T00:00:00+00:00", "metrics": {"accuracy": 0.9, "f1_macro": 0.8},
             "training_dataset": {"rows_by_provenance": {"synthetic": 10, "real_reviewed": 5 if v == "1.1.0" else 0}}}))
    s = model_status_service.status(tmp_path)["models"]["expense_classifier"]
    assert s["production_version"] == "1.0.0"
    assert [(v["version"], v["role"]) for v in s["versions"]] == [("1.0.0", "production"), ("1.1.0", "candidate")]
    assert s["versions"][1]["real_reviewed_rows"] == 5


def test_set_role_is_server_side(client, make_user):
    make_user("promote@example.com")
    assert "reviewer" in set_role("promote@example.com", "reviewer")
    from app.core.database import SessionLocal

    with SessionLocal() as s:
        assert s.query(User).filter(User.email == "promote@example.com").one().role == "reviewer"
    with pytest.raises(SystemExit):
        set_role("nobody@example.com", "reviewer")


def test_export_contains_only_approved_feedback(client, auth, make_reviewer, classifier_model, db, tmp_path):
    def add(desc, cat):
        tid = client.post("/api/transactions", headers=auth, json={
            "date": "2026-09-10", "description": desc, "amount": 10, "transaction_type": "expense", "category": cat}).json()["id"]
        return client.post("/api/classification-feedback", headers=auth, json={
            "transaction_id": tid, "final_category": cat,
            "feedback_type": "accepted" if cat == "Transportation" else "overridden"}).json()["id"]

    approved, rejected, pending = add("uber ride", "Transportation"), add("swiggy lunch", "Shopping"), add("water bill", "Other")
    rev = make_reviewer()
    client.post(f"/api/review/classification-feedback/{approved}", headers=rev, json={"decision": "approved"})
    client.post(f"/api/review/classification-feedback/{rejected}", headers=rev, json={"decision": "rejected"})

    path, meta = export_reviewed(db, tmp_path / "expense_classification_reviewed_v1.csv")
    rows = path.read_text().splitlines()
    assert rows[0] == "description,category,feedback_type,source_model,source_version,provenance,feedback_id"
    assert rows[1:] == [f"uber ride,Transportation,accepted,expense_classifier,1.0.0,real_reviewed,{approved}"]
    assert meta["rows"] == 1 and meta["provenance"] == "real_reviewed"
    assert json.loads(path.with_suffix(".meta.json").read_text())["source_model_versions"] == {"expense_classifier 1.0.0": 1}
    with pytest.raises(FileExistsError):
        export_reviewed(db, path)
    assert pending not in {approved, rejected}  # pending exists in the DB but was not exported

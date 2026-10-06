"""Real-world evidence (Phase 6): benchmark, thresholds, statuses, forecast evidence, access."""

import json
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest
from pydantic import ValidationError

from app.core.config import Settings, get_settings
from app.ml.classification.real_benchmark import benchmark_frame, export_benchmark
from app.models import ClassificationFeedback, Prediction, Transaction, User
from app.services import evidence_service as ev

EVIDENCE = "/api/review/evidence"


def _user(db, email):
    u = User(name="x", email=email, password_hash="x")
    db.add(u)
    db.commit()
    return u.id


def _feedback(db, uid, rows):
    """rows: (description, predicted, final, type, status, confidence)."""
    for i, (desc, pred, final, ftype, status, conf) in enumerate(rows):
        t = Transaction(user_id=uid, date=date(2026, 9, 1), description=desc, amount=Decimal(10),
                        transaction_type="expense", category=final)
        db.add(t)
        db.flush()
        db.add(ClassificationFeedback(user_id=uid, transaction_id=t.id, description=desc, predicted_category=pred,
                                      final_category=final, confidence=conf, feedback_type=ftype,
                                      model_name="expense_classifier", model_version="1.0.0", status=status))
    db.commit()


ROWS = [("swiggy dinner", "Food", "Food", "accepted", "approved", 0.95),
        ("amazon headphones", "Shopping", "Other", "overridden", "approved", 0.81),
        ("local kirana", "Shopping", "Food", "manual", "approved", 0.40),
        ("uber ride", "Transportation", "Transportation", "accepted", "pending", 0.97),
        ("netflix", "Entertainment", "Bills", "overridden", "rejected", 0.66),
        ("SWIGGY  dinner!!", "Food", "Food", "accepted", "approved", 0.93),     # duplicate after normalization
        ("gift card", "Shopping", "Shopping", "accepted", "approved", 0.70),
        ("Gift card", "Shopping", "Other", "overridden", "approved", 0.70),     # conflict with the row above
        ("no model row", None, "Food", "manual", "approved", None)]


def test_benchmark_uses_only_approved_reviewed_rows(db):
    _feedback(db, _user(db, "a@x.com"), ROWS)
    from app.repositories import feedback_repository

    df, comp = benchmark_frame(feedback_repository.all_rows(db))
    assert sorted(df["description"]) == ["amazon headphones", "local kirana", "swiggy dinner"]
    assert comp["approved_feedback"] == 7 and comp["approved_without_prediction"] == 1
    assert comp["duplicates_removed"] == 1 and comp["conflicts_removed"] == 2
    assert comp["by_feedback_type"] == {"accepted": 1, "overridden": 1, "manual": 1}
    assert set(df["provenance"]) == {"real_reviewed"} and set(df["source"]) == {"reviewed_feedback"}
    assert set(df["model_version"]) == {"1.0.0"}


def test_benchmark_export_is_versioned_and_never_overwritten(db, tmp_path):
    _feedback(db, _user(db, "a@x.com"), ROWS)
    from app.repositories import feedback_repository

    path, meta = export_benchmark(feedback_repository.all_rows(db), tmp_path / "expense_classification_real_benchmark_v1.csv")
    assert meta["row_count"] == 3 and meta["source"].startswith("reviewed_feedback")
    assert json.loads(path.with_suffix(".meta.json").read_text())["dataset_version"] == "expense_classification_real_benchmark_v1"
    with pytest.raises(FileExistsError):
        export_benchmark(feedback_repository.all_rows(db), path)


@pytest.mark.parametrize("count,expected", [(0, ev.INSUFFICIENT), (9, ev.INSUFFICIENT), (10, ev.EARLY),
                                            (49, ev.EARLY), (50, ev.SUFFICIENT)])
def test_evidence_status_thresholds(count, expected):
    assert ev.evidence_status(count, 10, 50) == expected
    assert ev.evidence_status(count, 10, 50, extra_ok=False) != ev.SUFFICIENT


def test_thresholds_are_configurable_and_validated(monkeypatch):
    with pytest.raises(ValidationError):
        Settings(EVIDENCE_EARLY_APPROVED_FEEDBACK=60, EVIDENCE_MIN_APPROVED_FEEDBACK=50)
    with pytest.raises(ValidationError):
        Settings(EVIDENCE_EARLY_REAL_FORECASTS=40, EVIDENCE_MIN_REAL_FORECASTS=30)


def test_classification_metrics_only_when_sufficient(db, monkeypatch):
    _feedback(db, _user(db, "a@x.com"), ROWS)
    low = ev.classification_evidence(db)
    assert low["status"] == ev.INSUFFICIENT and low["stored_prediction_metrics"] is None
    assert "Insufficient reviewed data" in low["message"] and "not a random sample" in low["selection_bias_note"]
    assert low["calibration"]["sufficient"] is False
    s = get_settings()
    monkeypatch.setattr(s, "EVIDENCE_EARLY_APPROVED_FEEDBACK", 1)
    monkeypatch.setattr(s, "EVIDENCE_MIN_APPROVED_FEEDBACK", 3)
    monkeypatch.setattr(s, "EVIDENCE_MIN_CALIBRATION_SAMPLES", 3)
    high = ev.classification_evidence(db)
    m = high["stored_prediction_metrics"]
    assert high["status"] == ev.SUFFICIENT and m["accuracy"] == pytest.approx(1 / 3)  # 1 of 3 predictions matched
    assert {"precision_macro", "recall_macro", "f1_macro", "f1_weighted"} <= m.keys()
    assert high["calibration"]["sufficient"] is True and 0 <= high["calibration"]["brier_score"] <= 1
    buckets = {b["bin"]: b for b in high["confidence_buckets"]}
    # Buckets describe ALL user decisions on suggestions (pending included), not only approved ones.
    assert buckets["0.90-1.00"]["accepted"] == 3 and buckets["0.70-0.89"]["overridden"] == 2


# --- Forecast evidence --------------------------------------------------------------------------

def _forecast_world(db, uid, *, version="1.0.0", months=(6, 7, 8, 9), target=(2026, 9)):
    for m in months:
        db.add(Transaction(user_id=uid, date=date(2026, m, 10), description="x", amount=Decimal(1000 + m),
                           transaction_type="expense", category="Food"))
    for cat, amount in (("Food", 1000), ("Total", 1000)):
        db.add(Prediction(user_id=uid, category=cat, prediction_year=target[0], prediction_month=target[1],
                          predicted_amount=Decimal(amount), model_name="budget_predictor", model_version=version,
                          created_at=datetime(target[0], target[1], 2, tzinfo=timezone.utc)))
    db.commit()


def test_forecast_evidence_counts_only_eligible_records(db, monkeypatch):
    a, b = _user(db, "a@x.com"), _user(db, "b@x.com")
    _forecast_world(db, a)                                   # completed + logged: eligible
    _forecast_world(db, b, target=(2026, 10), months=(6, 7, 8))  # October not over on 2026-10-15: excluded
    db.add(Transaction(user_id=a, date=date(2026, 10, 20), description="x", amount=Decimal(5), transaction_type="expense",
                       category="Food"))                     # future-dated relative to "today"
    db.commit()
    e = ev.forecast_evidence(db, today=date(2026, 10, 15))
    assert (e["stored_forecast_records"], e["evaluated_records"], e["completed_months"]) == (4, 2, 1)
    assert e["status"] == ev.INSUFFICIENT and e["message"] == "Insufficient real forecast history for evaluation."
    assert "by_category" not in e                            # no misleading zeros
    s = get_settings()
    monkeypatch.setattr(s, "EVIDENCE_EARLY_REAL_FORECASTS", 1)
    monkeypatch.setattr(s, "EVIDENCE_MIN_REAL_FORECASTS", 1)
    e2 = ev.forecast_evidence(db, today=date(2026, 10, 15))
    assert e2["status"] == ev.SUFFICIENT
    (cat,) = e2["by_category"]
    assert cat["category"] == "Food" and cat["mae"] == 9 and cat["bias"] == 9    # actual 1009 - 1000
    assert e2["by_model_version"][0]["model_version"] == "1.0.0"
    assert e2["by_month"][0]["period"] == "2026-09"


def test_no_data_month_and_other_users_are_excluded(db):
    a = _user(db, "a@x.com")
    _forecast_world(db, a, months=(5, 6, 7, 8))              # nothing logged in September
    b = _user(db, "b@x.com")
    db.add(Transaction(user_id=b, date=date(2026, 9, 10), description="x", amount=Decimal(1), transaction_type="expense",
                       category="Food"))                     # another user's September must not count for A
    db.commit()
    assert ev.forecast_evidence(db, today=date(2026, 10, 15))["evaluated_records"] == 0


# --- Access -----------------------------------------------------------------------------------------

def test_evidence_is_reviewer_only(client, auth, make_reviewer):
    assert client.get(EVIDENCE).status_code == 401
    assert client.get(EVIDENCE, headers=auth).status_code == 403
    body = client.get(EVIDENCE, headers=make_reviewer()).json()
    assert body["label"].startswith("Internal evidence")
    assert body["classification"]["status"] == ev.INSUFFICIENT
    assert body["forecast"]["status"] == ev.INSUFFICIENT
    assert body["models"]["expense_classifier"]["production"] == "1.0.0"
    assert body["approved_feedback_progress"] == "0 / 50"
    assert "explicit" in body["decision_rule"]

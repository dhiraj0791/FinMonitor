"""Internal real-world evidence: how much trustworthy application data exists, and what it shows.

Reviewer-only and read-only. Status labels come straight from configured thresholds:

    insufficient evidence               count < EARLY threshold
    early evidence                      EARLY <= count < MIN threshold
    sufficient evidence for comparison  count >= MIN threshold (forecasts also need completed months)

They describe the AMOUNT of evidence, never model quality, and nothing here activates a model.
Real metrics are only reported at "sufficient evidence"; synthetic offline results are reported
separately and labelled as such.
"""

from datetime import date
from typing import Any

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.ml.classification.calibration import calibration_report
from app.ml.classification.real_benchmark import benchmark_frame, stored_prediction_metrics
from app.ml.prediction.real_data import eligible_forecasts, load_tables, real_metrics
from app.models.enums import FeedbackStatus
from app.repositories import feedback_repository
from app.services import feedback_service, model_status_service

INSUFFICIENT, EARLY, SUFFICIENT = "insufficient evidence", "early evidence", "sufficient evidence for comparison"


def evidence_status(count: int, early: int, minimum: int, extra_ok: bool = True) -> str:
    if count >= minimum and extra_ok:
        return SUFFICIENT
    return EARLY if count >= early else INSUFFICIENT


def _models() -> dict[str, Any]:
    out = {}
    for name, m in model_status_service.status()["models"].items():
        out[name] = {"production": m["production_version"], "loaded": m["loaded_version"],
                     "candidates": [v["version"] for v in m["versions"] if v["role"] == "candidate"]}
    return out


def classification_evidence(db: Session) -> dict[str, Any]:
    s = get_settings()
    feedback = feedback_repository.all_rows(db)
    by_status = {st.value: sum(1 for f in feedback if f.status == st) for st in FeedbackStatus}
    df, composition = benchmark_frame(feedback)
    status = evidence_status(len(df), s.EVIDENCE_EARLY_APPROVED_FEEDBACK, s.EVIDENCE_MIN_APPROVED_FEEDBACK)
    out: dict[str, Any] = {
        "status": status, "benchmark_rows": len(df),
        "thresholds": {"early": s.EVIDENCE_EARLY_APPROVED_FEEDBACK, "sufficient": s.EVIDENCE_MIN_APPROVED_FEEDBACK},
        "feedback_by_status": by_status, "benchmark_composition": composition,
        "selection_bias_note": ("Approved feedback is not a random sample: accepted records lean towards cases the model "
                                "already got right, overridden ones towards its mistakes. Read the composition before "
                                "the metrics. 'Manual' records (no suggestion shown) are the least biased."),
        "stored_prediction_metrics": None, "manual_only_metrics": None,
    }
    if status == SUFFICIENT:
        out["stored_prediction_metrics"] = stored_prediction_metrics(df)
        manual = df[df["feedback_type"] == "manual"]
        if len(manual) >= s.EVIDENCE_MIN_APPROVED_FEEDBACK:
            out["manual_only_metrics"] = stored_prediction_metrics(manual)
    else:
        out["message"] = (f"Insufficient reviewed data for real classification metrics "
                          f"({len(df)} of {s.EVIDENCE_MIN_APPROVED_FEEDBACK} benchmark records).")
    analytics = feedback_service.analytics(db)
    out["confidence_buckets"] = [b.model_dump() for b in analytics.confidence_bins]
    out["override_rate"] = analytics.override_rate
    out["override_rate_note"] = "Override rate is a user-feedback statistic, not the model's error rate."
    out["calibration"] = calibration_report(df["confidence"].astype(float).tolist(),
                                            (df["predicted_category"] == df["category"]).tolist()) if len(df) else \
        calibration_report([], [])
    return out


def forecast_evidence(db: Session, today: date | None = None) -> dict[str, Any]:
    s = get_settings()
    today = today or date.today()
    preds, tx = load_tables(db)
    df = eligible_forecasts(preds, tx, today) if not preds.empty else preds
    months = int(df["period"].nunique()) if len(df) else 0
    cat = df[df["level"] == "category"] if len(df) else df
    status = evidence_status(len(cat), s.EVIDENCE_EARLY_REAL_FORECASTS, s.EVIDENCE_MIN_REAL_FORECASTS,
                             extra_ok=months >= s.EVIDENCE_MIN_COMPLETED_FORECAST_MONTHS)
    out: dict[str, Any] = {
        "status": status, "stored_forecast_records": len(preds), "completed_months": months,
        "evaluated_records": len(df), "evaluated_category_forecasts": len(cat),
        "thresholds": {"completed_months": s.EVIDENCE_MIN_COMPLETED_FORECAST_MONTHS,
                       "early": s.EVIDENCE_EARLY_REAL_FORECASTS, "sufficient": s.EVIDENCE_MIN_REAL_FORECASTS},
        "source": "stored forecasts vs actual spending of completed months (all users, aggregated)",
    }
    if status != SUFFICIENT:
        out["message"] = "Insufficient real forecast history for evaluation."
        return out
    df = df.assign(period=df["period"].astype(str))
    total = df[df["level"] == "total"]
    out |= {
        "category_overall": real_metrics(cat.assign(all="all"), ["all"]),
        "total_overall": real_metrics(total.assign(all="all"), ["all"]),
        "by_category": real_metrics(cat, ["category"]),
        "by_month": real_metrics(total, ["period"]),
        "by_model_version": real_metrics(cat, ["model_version"]),
    }
    return out


def readiness(db: Session, today: date | None = None) -> dict[str, Any]:
    """Everything an operator needs to know before running the comparison workflow."""
    s = get_settings()
    classification = classification_evidence(db)
    return {
        "label": "Internal evidence / readiness view. Counts of real data, not model quality ratings.",
        "classification": classification,
        "forecast": forecast_evidence(db, today),
        "models": _models(),
        "approved_feedback_progress": f"{classification['feedback_by_status']['approved']} / {s.EVIDENCE_MIN_APPROVED_FEEDBACK}",
        "decision_rule": "Evidence supports a human decision. Activation is always explicit: python -m app.manage activate.",
    }

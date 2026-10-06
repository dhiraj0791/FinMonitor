"""Real classification benchmark built from REVIEWED feedback.

Definition: every APPROVED feedback record that has a stored model prediction becomes one
labelled example:
    description (masked)  ->  label = reviewer-approved final category
    + the prediction the user actually saw, its confidence, model version and feedback type.

Accepted, overridden and manual records form ONE benchmark (not separate populations). Its
composition is always reported, because it is not a random sample: accepted records lean towards
cases the model already got right, overridden ones towards its mistakes, and manual ones (no
suggestion shown) are the least selection-biased.

Duplicates (same normalized text and label) keep the earliest record; texts approved with
different labels are dropped as conflicts. Pending and rejected feedback is never included.
"""

import json
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd

from app.ml.classification.evaluation import evaluate
from app.ml.models.registry import ARTIFACTS_DIR
from app.ml.preprocessing.data_cleaner import normalize_description
from app.models import ClassificationFeedback
from app.models.enums import FeedbackStatus

PROCESSED_DIR = ARTIFACTS_DIR.parents[1] / "data" / "processed"
PREFIX = "expense_classification_real_benchmark_v"
COLUMNS = ["description", "category", "predicted_category", "confidence", "feedback_type", "model_name",
           "model_version", "feedback_id", "provenance", "source"]


def benchmark_frame(feedback: list[ClassificationFeedback]) -> tuple[pd.DataFrame, dict[str, Any]]:
    approved = [f for f in feedback if f.status == FeedbackStatus.APPROVED]
    with_pred = [f for f in sorted(approved, key=lambda f: f.id) if f.predicted_category]
    df = pd.DataFrame([{
        "description": f.description, "category": f.final_category, "predicted_category": f.predicted_category,
        "confidence": f.confidence, "feedback_type": f.feedback_type, "model_name": f.model_name,
        "model_version": f.model_version, "feedback_id": f.id, "provenance": "real_reviewed",
        "source": "reviewed_feedback",
    } for f in with_pred], columns=COLUMNS)
    composition: dict[str, Any] = {
        "approved_feedback": len(approved),
        "approved_without_prediction": len(approved) - len(with_pred),
        "by_feedback_type": dict(Counter(df["feedback_type"])),
    }
    if df.empty:
        return df, composition | {"rows": 0, "duplicates_removed": 0, "conflicts_removed": 0}
    key = df["description"].map(normalize_description)
    dupes = pd.Series(list(zip(key, df["category"]))).duplicated().to_numpy()
    df, key = df[~dupes], key[~dupes]
    conflicts = key.map(key.value_counts()) > 1
    df = df[~conflicts.to_numpy()].reset_index(drop=True)
    return df, composition | {"rows": len(df), "duplicates_removed": int(dupes.sum()),
                              "conflicts_removed": int(conflicts.sum()),
                              "by_feedback_type": dict(Counter(df["feedback_type"]))}


def stored_prediction_metrics(df: pd.DataFrame) -> dict[str, Any]:
    """How often the prediction users actually saw matched the reviewed label."""
    labels = sorted(set(df["category"]) | set(df["predicted_category"]))
    return evaluate(df["category"].tolist(), df["predicted_category"].tolist(), labels)


def next_benchmark_path(out_dir: Path = PROCESSED_DIR) -> Path:
    taken = [int(m.group(1)) for p in out_dir.glob(f"{PREFIX}*.csv") if (m := re.fullmatch(rf"{PREFIX}(\d+)\.csv", p.name))]
    return out_dir / f"{PREFIX}{max(taken, default=0) + 1}.csv"


def export_benchmark(feedback: list[ClassificationFeedback], out_path: Path | None = None) -> tuple[Path, dict[str, Any]]:
    out_path = out_path or next_benchmark_path()
    if out_path.exists():
        raise FileExistsError(f"{out_path} exists; benchmarks are never overwritten")
    df, composition = benchmark_frame(feedback)
    if df.empty:
        raise ValueError("No approved feedback with a stored prediction; nothing to benchmark")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(out_path, index=False)
    meta = {"dataset_version": out_path.stem, "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source": "reviewed_feedback (status = approved, with a stored prediction)", "row_count": len(df),
            "composition": composition, "category_distribution": dict(Counter(df["category"])),
            "model_versions": dict(Counter(df["model_version"]))}
    out_path.with_suffix(".meta.json").write_text(json.dumps(meta, indent=2))
    return out_path, meta

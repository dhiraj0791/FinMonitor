"""Export APPROVED classification feedback as a versioned, reviewed training dataset.

Output: data/processed/expense_classification_reviewed_v<N>.csv  (+ .meta.json)
Columns: description,category,feedback_type,source_model,source_version,provenance,feedback_id

Pending and rejected feedback is never exported. Files are never overwritten: each export is
a new version, so every model can be traced to the exact reviewed data it saw.
"""

import json
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd
from sqlalchemy.orm import Session

from app.ml.models.registry import ARTIFACTS_DIR
from app.services.feedback_service import approved_rows

PROCESSED_DIR = ARTIFACTS_DIR.parents[1] / "data" / "processed"
PREFIX = "expense_classification_reviewed_v"
COLUMNS = ["description", "category", "feedback_type", "source_model", "source_version", "provenance", "feedback_id"]


def next_dataset_path(out_dir: Path = PROCESSED_DIR) -> Path:
    taken = [int(m.group(1)) for p in out_dir.glob(f"{PREFIX}*.csv") if (m := re.fullmatch(rf"{PREFIX}(\d+)\.csv", p.name))]
    return out_dir / f"{PREFIX}{max(taken, default=0) + 1}.csv"


def export_reviewed(db: Session, out_path: Path | None = None) -> tuple[Path, dict[str, Any]]:
    out_path = out_path or next_dataset_path()
    if out_path.exists():
        raise FileExistsError(f"{out_path} exists; reviewed datasets are never overwritten")
    rows = approved_rows(db)
    if not rows:
        raise ValueError("No approved feedback to export")
    df = pd.DataFrame(rows, columns=COLUMNS)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(out_path, index=False)
    meta = {
        "dataset_version": out_path.stem,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "classification_feedback where status = approved",
        "provenance": "real_reviewed",
        "rows": len(df),
        "category_distribution": dict(Counter(df["category"])),
        "feedback_types": dict(Counter(df["feedback_type"])),
        "source_model_versions": dict(Counter(f"{m} {v}".strip() for m, v in zip(df["source_model"], df["source_version"]))),
    }
    out_path.with_suffix(".meta.json").write_text(json.dumps(meta, indent=2))
    return out_path, meta

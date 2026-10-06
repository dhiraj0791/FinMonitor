"""Fair comparison of classifier versions (production vs candidate) on the same held-out rows.

Fair means: a row is scored only if NO compared model trained on it (or on a near-duplicate of
it). Each model's training rows come from its `<version>_split.csv`; for models trained before
split files existed (1.0.0), the split is rebuilt from metadata (same dataset checksum, method,
fraction and seed). If that's impossible the model is listed under `unknown_training_data`.

Synthetic and real reviewed rows are always reported as separate segments, never one number.
"""

import hashlib
from pathlib import Path
from typing import Any

import pandas as pd

from app.core.config import get_settings
from app.ml.classification.evaluation import evaluate
from app.ml.classification.expense_classifier import SUPPORTED_CATEGORIES, ExpenseClassifier
from app.ml.models.registry import ARTIFACTS_DIR
from app.ml.preprocessing.data_cleaner import clean_labelled_descriptions, near_duplicate_key
from app.ml.preprocessing.data_loader import load_labelled_descriptions_csv
from app.ml.preprocessing.dataset_split import stratified_split

REPO_ROOT = ARTIFACTS_DIR.parents[1]
MIN_REAL_EVAL_ROWS = 50  # default of setting EVIDENCE_MIN_APPROVED_FEEDBACK
INSUFFICIENT_REAL = "Insufficient real reviewed data for reliable evaluation."
SEGMENTS = ("all", "synthetic", "real_reviewed")


def split_path(clf: ExpenseClassifier, artifacts_dir: Path) -> Path:
    return artifacts_dir / clf.name / f"{clf.version}_split.csv"


def recorded_split(clf: ExpenseClassifier, artifacts_dir: Path = ARTIFACTS_DIR) -> pd.DataFrame | None:
    """The model's train/test rows (columns description, category, provenance, split), or None."""
    path = split_path(clf, artifacts_dir)
    if path.exists():
        return pd.read_csv(path, dtype=str, keep_default_na=False)
    # Rebuild a Phase 2-style split from metadata.
    meta = clf.metadata
    ds, sp = meta.get("training_dataset", {}), meta.get("split", {})
    if sp.get("method") != "stratified" or "path" not in ds:
        return None
    data = REPO_ROOT / ds["path"]
    if not data.exists() or hashlib.sha256(data.read_bytes()).hexdigest() != ds.get("sha256"):
        return None  # the dataset changed since training: can't know the split
    clean, _ = clean_labelled_descriptions(load_labelled_descriptions_csv(data), SUPPORTED_CATEGORIES, 1.0)
    train, test = stratified_split(clean, "category", sp["test_fraction"], sp["seed"])
    rows = pd.concat([train.assign(split="train"), test.assign(split="test")], ignore_index=True)
    if "provenance" not in rows:
        rows["provenance"] = "synthetic"
    return rows[["description", "category", "provenance", "split"]]


def training_keys(clf: ExpenseClassifier, artifacts_dir: Path = ARTIFACTS_DIR) -> set[str] | None:
    rows = recorded_split(clf, artifacts_dir)
    if rows is None:
        return None
    return set(rows.loc[rows["split"] == "train", "description"].map(near_duplicate_key))


def compare_models(models: dict[str, ExpenseClassifier], test: pd.DataFrame,
                   artifacts_dir: Path = ARTIFACTS_DIR) -> dict[str, Any]:
    """Score every model on the rows of `test` that none of them trained on."""
    exclude: set[str] = set()
    unknown = []
    for label, m in models.items():
        keys = training_keys(m, artifacts_dir)
        if keys is None:
            unknown.append(label)
        else:
            exclude |= keys
    test = test.assign(_key=test["description"].map(near_duplicate_key))
    if "provenance" not in test:
        test["provenance"] = "synthetic"
    held = test[~test["_key"].isin(exclude)]

    segments = {}
    for seg in SEGMENTS:
        rows = held if seg == "all" else held[held["provenance"] == seg]
        entry: dict[str, Any] = {"n": len(rows)}
        need = get_settings().EVIDENCE_MIN_APPROVED_FEEDBACK
        if seg == "real_reviewed" and len(rows) < need:
            entry |= {"sufficient": False,
                      "message": f"{INSUFFICIENT_REAL} ({len(rows)} held-out rows; at least {need} needed)"}
        elif len(rows) == 0:
            entry |= {"sufficient": False, "message": "No held-out rows in this segment."}
        else:
            preds = {label: [r.category for r in m.predict(rows["description"])] for label, m in models.items()}
            labels = sorted(set(rows["category"]) | {c for p in preds.values() for c in p})
            entry |= {"sufficient": True,
                      "models": {label: evaluate(rows["category"].tolist(), p, labels) for label, p in preds.items()}}
        segments[seg] = entry
    return {
        "compared": list(models),
        "test_rows": len(test),
        "excluded_seen_in_training": len(test) - len(held),
        "unknown_training_data": unknown,
        "segments": segments,
        "note": "Report only. No model is activated automatically.",
    }

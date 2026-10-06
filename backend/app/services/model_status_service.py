"""Read-only model inventory for reviewers: which version is production, which are candidates.

Reads each artifact's .json metadata only. Nothing here loads, activates or changes a model;
activation is the `python -m app.manage activate` command plus a restart.
"""

import json
from pathlib import Path
from typing import Any

from app.core.config import get_settings
from app.ml.models.registry import ARTIFACTS_DIR, list_versions
from app.services import classification_service, prediction_service

MODELS = {
    "expense_classifier": ("CLASSIFIER_VERSION", classification_service.current_classifier),
    "budget_predictor": ("BUDGET_PREDICTOR_VERSION", prediction_service.current_predictor),
}


def _headline(name: str, meta: dict[str, Any]) -> dict[str, Any]:
    """A few comparable numbers per version, clearly tagged with where they come from."""
    if name == "expense_classifier":
        m = meta.get("metrics", {})
        ds = meta.get("training_dataset", {})
        return {"evaluation": "held-out test split of its training data",
                "accuracy": m.get("accuracy"), "macro_f1": m.get("f1_macro"), "weighted_f1": m.get("f1_weighted"),
                "training_rows": meta.get("split", {}).get("train_rows"),
                "real_reviewed_rows": ds.get("rows_by_provenance", {}).get("real_reviewed", 0)}
    ev = meta.get("evaluation", {})
    sel = ev.get("selected", {})
    cat = ev.get("category_level", {}).get(sel.get("category_model", ""), {})
    synthetic = meta.get("training_dataset", {}).get("synthetic")
    return {"evaluation": "rolling-origin backtest" + (" on SYNTHETIC data" if synthetic else ""),
            "model_type": meta.get("model_type"), "total_method": meta.get("total_method"),
            "category_mae": cat.get("mae"), "category_rmse": cat.get("rmse")}


def status(artifacts_dir: Path = ARTIFACTS_DIR) -> dict[str, Any]:
    settings = get_settings()
    out = {}
    for name, (setting, current) in MODELS.items():
        production = getattr(settings, setting)
        loaded = current()
        versions = []
        for v in list_versions(name, artifacts_dir):
            meta_path = artifacts_dir / name / f"{v}.json"
            meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
            versions.append({"version": v, "role": "production" if v == production else "candidate",
                             "trained_at": meta.get("training_timestamp"), **_headline(name, meta)})
        out[name] = {
            "setting": setting,
            "production_version": production,
            "loaded_version": loaded.version if loaded else None,  # None: production artifact failed to load
            "versions": versions,
        }
    return {"models": out,
            "activation": "Run `python -m app.manage activate <model> <version>` on the server, then restart "
                          "the backend. Rollback is the same command with the previous version."}

"""Offline training workflow for the budget predictor (never called by the API).

load transactions -> clean -> monthly series -> validate history -> backtest all candidates
-> select by MAE -> refit -> save versioned artifact + metadata
"""

import hashlib
import json
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd
import sklearn

from app.ml.models.registry import ARTIFACTS_DIR, artifact_path, next_version, parse_version
from app.ml.prediction.budget_predictor import MODEL_TYPES, BudgetPredictor, PredictorConfig
from app.ml.preprocessing.data_cleaner import clean_transactions
from app.ml.preprocessing.data_loader import load_transactions_csv
from app.ml.preprocessing.feature_engineering import FEATURES, monthly_category_series

REPO_ROOT = ARTIFACTS_DIR.parents[1]
DEFAULT_DATASET = REPO_ROOT / "data" / "raw" / "synthetic_transactions_v1.csv"


@dataclass
class TrainingResult:
    predictor: BudgetPredictor
    dataset_summary: dict[str, Any]
    evaluation: dict[str, Any]
    artifact_path: Path
    metadata_path: Path


def summarize_history(series: pd.DataFrame, min_history: int) -> dict[str, Any]:
    """History statistics per user; users below `min_history` logged months are dropped."""
    logged = series.dropna(subset=["amount"]).groupby("user_id")["period"].nunique()
    span = series.groupby("user_id")["period"].nunique()
    return {
        "users": int(series["user_id"].nunique()),
        "users_used": int((logged >= min_history).sum()),
        "users_excluded_short_history": sorted(int(u) for u in logged[logged < min_history].index),
        "logged_months_per_user": {"min": int(logged.min()), "median": float(logged.median()), "max": int(logged.max())},
        "unlogged_months": int((span - logged).sum()),
        "first_month": str(series["period"].min()),
        "last_month": str(series["period"].max()),
        "categories": sorted(series["category"].unique()),
    }


def train_budget_predictor(
    dataset_path: Path = DEFAULT_DATASET,
    config: PredictorConfig | None = None,
    version: str | None = None,
    artifacts_dir: Path = ARTIFACTS_DIR,
    predictor_cls: type[BudgetPredictor] = BudgetPredictor,
) -> TrainingResult:
    config = config or PredictorConfig()
    version = version or next_version(BudgetPredictor.name, artifacts_dir)
    if parse_version(version) is None:
        raise ValueError(f"Version must look like MAJOR.MINOR.PATCH, got {version!r}")
    model_path = artifact_path(BudgetPredictor.name, version, artifacts_dir)
    if model_path.exists():
        raise FileExistsError(f"{model_path} already exists; models are never overwritten")

    raw = load_transactions_csv(dataset_path)
    clean = clean_transactions(raw)
    series = monthly_category_series(clean)
    summary = summarize_history(series, config.min_history_months)
    summary |= {"transactions": len(raw), "transactions_after_cleaning": len(clean)}
    keep = series.dropna(subset=["amount"]).groupby("user_id")["period"].nunique() >= config.min_history_months
    series = series[series["user_id"].isin(keep[keep].index)]
    if series.empty:
        raise ValueError(f"No user has {config.min_history_months}+ months of history")

    predictor = predictor_cls(config, version)
    evaluation = predictor.train(series)

    predictor.metadata = {
        "model_name": predictor.name,
        "model_version": version,
        "training_timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "training_dataset": {"path": dataset_path.resolve().relative_to(REPO_ROOT).as_posix()
                             if dataset_path.resolve().is_relative_to(REPO_ROOT) else str(dataset_path),
                             "sha256": hashlib.sha256(dataset_path.read_bytes()).hexdigest(),
                             "synthetic": "synthetic" in dataset_path.name},
        "dataset_summary": summary,
        "approach": predictor_cls.__doc__.strip().splitlines()[0] if predictor_cls is not BudgetPredictor else "one shared model for all categories (category one-hot encoded)",
        "candidates": list(MODEL_TYPES),
        "features": FEATURES + ["category (one-hot)"],
        "model_type": predictor.category_model_type,
        "total_method": predictor.total_method,
        "minimum_history_months": config.min_history_months,
        "evaluation": evaluation,
        "config": config.to_dict(),
        "negative_predictions_policy": "clipped to 0; counts reported per model in evaluation",
        "sklearn_version": sklearn.__version__,
    }
    predictor.save(model_path)
    metadata_path = model_path.with_suffix(".json")
    metadata_path.write_text(json.dumps(predictor.metadata, indent=2))
    return TrainingResult(predictor, summary, evaluation, model_path, metadata_path)

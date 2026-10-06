"""Offline training workflow for the expense classifier (never called by the API).

load -> validate & clean -> stratified split -> train -> evaluate -> save versioned artifact

Outputs, all under backend/artifacts/expense_classifier/:
    <version>.joblib                    full inference pipeline + metadata (what the API loads)
    <version>.json                      metadata + metrics, human-readable
    <version>_confusion_matrix.csv      rows = actual, columns = predicted
"""

import hashlib
import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd
import sklearn

from app.ml.classification.evaluation import confusion_matrix_frame, evaluate
from app.ml.classification.expense_classifier import SUPPORTED_CATEGORIES, ClassifierConfig, ExpenseClassifier
from app.ml.models.registry import ARTIFACTS_DIR, artifact_path, next_version, parse_version
from app.ml.preprocessing.data_cleaner import DatasetReport, clean_labelled_descriptions
from app.ml.preprocessing.data_loader import load_labelled_descriptions_csv
from app.ml.classification.comparison import compare_models
from app.ml.preprocessing.data_cleaner import near_duplicate_key
from app.ml.preprocessing.dataset_split import stratified_group_split, stratified_split

REPO_ROOT = ARTIFACTS_DIR.parents[1]
DEFAULT_DATASET = REPO_ROOT / "data" / "raw" / "expense_descriptions_v1.csv"
IMBALANCE_WARNING_RATIO = 3.0   # largest class / smallest class
MIN_TEST_SUPPORT_WARNING = 10   # per-class test rows below this give noisy per-class metrics


@dataclass
class TrainingResult:
    classifier: ExpenseClassifier
    dataset_report: DatasetReport
    metrics: dict[str, Any]
    train_rows: int
    test_rows: int
    artifact_path: Path
    metadata_path: Path
    confusion_matrix_path: Path
    warnings: list[str] = field(default_factory=list)
    split_path: Path | None = None
    leakage_audit: dict[str, Any] = field(default_factory=dict)
    sources: list[dict[str, Any]] = field(default_factory=list)
    comparison: dict[str, Any] | None = None


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _display_path(path: Path) -> str:
    try:
        return path.resolve().relative_to(REPO_ROOT).as_posix()
    except ValueError:
        return str(path)


def train_expense_classifier(
    dataset_path: Path = DEFAULT_DATASET,
    config: ClassifierConfig | None = None,
    test_fraction: float = 0.2,
    seed: int = 42,
    version: str | None = None,
    artifacts_dir: Path = ARTIFACTS_DIR,
    max_drop_fraction: float = 0.2,
    reviewed_paths: Sequence[Path] = (),
    group_near_duplicates: bool = False,
    compare_with: str | None = None,
) -> TrainingResult:
    """`dataset_path` is the base (synthetic) dataset. `reviewed_paths` are exports of APPROVED
    feedback (provenance real_reviewed) added on top; nothing is weighted. `compare_with` is a
    model version (normally production) to score on the same held-out rows. Nothing is activated."""
    config = config or ClassifierConfig(random_state=seed)
    version = version or next_version(ExpenseClassifier.name, artifacts_dir)
    if parse_version(version) is None:
        raise ValueError(f"Version must look like MAJOR.MINOR.PATCH, got {version!r}")
    model_path = artifact_path(ExpenseClassifier.name, version, artifacts_dir)
    if model_path.exists():
        raise FileExistsError(f"{model_path} already exists; models are never overwritten")

    # 1-2. Load, validate, clean (raises DatasetValidationError on bad labels / too many bad rows)
    # Reviewed rows go first so that, for a description present in both, the real one is kept.
    frames, sources = [], []
    for path in reviewed_paths:
        df = load_labelled_descriptions_csv(path)
        if "provenance" in df and set(df["provenance"]) - {"real_reviewed"}:
            raise ValueError(f"{path}: reviewed datasets must only contain provenance 'real_reviewed'")
        frames.append(df.assign(provenance="real_reviewed"))
        sources.append({"path": _display_path(path), "sha256": _sha256(path), "provenance": "real_reviewed", "rows": len(df)})
    base = load_labelled_descriptions_csv(dataset_path)
    if "provenance" not in base:
        base = base.assign(provenance="synthetic")
    frames.append(base)
    sources.append({"path": _display_path(dataset_path), "sha256": _sha256(dataset_path),
                    "provenance": "synthetic", "rows": len(base)})
    raw = pd.concat(frames, ignore_index=True)
    clean, report = clean_labelled_descriptions(raw, SUPPORTED_CATEGORIES, max_drop_fraction)
    if "feedback_id" in clean and clean["feedback_id"].replace("", pd.NA).dropna().duplicated().any():
        raise ValueError("The same feedback record appears more than once across reviewed datasets")
    clean["group_key"] = clean["description"].map(near_duplicate_key)

    warnings = []
    dist = report.class_distribution
    ratio = max(dist.values()) / min(dist.values())
    if ratio > IMBALANCE_WARNING_RATIO and config.class_weight is None:
        warnings.append(f"Class imbalance {ratio:.1f}x (largest/smallest); consider class_weight='balanced' "
                        "or collecting more examples of the small classes")
    absent = sorted(SUPPORTED_CATEGORIES - dist.keys())
    if absent:
        warnings.append(f"No training data for {absent}; the model can never predict these")

    # 3. Split: deduplicated rows, stratified so every category appears in train and test
    if group_near_duplicates:
        train, test = stratified_group_split(clean, "category", "group_key", test_fraction, seed)
    else:
        train, test = stratified_split(clean, "category", test_fraction, seed)
    group_sizes = clean["group_key"].value_counts()
    leakage_audit = {
        "exact_duplicates_removed": report.duplicate_rows,
        "conflicting_labels_removed": report.conflicting_label_rows,
        "near_duplicate_groups": int((group_sizes > 1).sum()),
        "rows_in_near_duplicate_groups": int(group_sizes[group_sizes > 1].sum()),
        "near_duplicates_grouped": group_near_duplicates,
        "test_rows_with_exact_text_in_train": len(set(train["clean_description"]) & set(test["clean_description"])),
        "test_groups_also_in_train": len(set(train["group_key"]) & set(test["group_key"])),
    }
    if leakage_audit["test_rows_with_exact_text_in_train"]:
        raise ValueError("Leakage: identical normalized text in train and test")
    small = {c: n for c, n in test["category"].value_counts().items() if n < MIN_TEST_SUPPORT_WARNING}
    if small:
        warnings.append(f"Few test rows for {small}; per-class metrics for these are noisy")

    # 4-5. Train on the training split only, evaluate on the untouched test split
    clf = ExpenseClassifier(config, version)
    clf.train(train["description"], train["category"])
    predictions = [r.category for r in clf.predict(test["description"])]
    metrics = evaluate(test["category"].tolist(), predictions, sorted(dist))

    # 6. Save artifact + metadata (the saved model is exactly the one that was evaluated)
    clf.metadata = {
        "model_name": clf.name,
        "model_version": version,
        "training_timestamp": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "training_dataset": {
            "path": _display_path(dataset_path), "sha256": _sha256(dataset_path),   # the base dataset
            "dataset_version": "+".join(Path(src["path"]).stem for src in sources),
            "sources": sources,
            "rows_by_provenance": {k: int(v) for k, v in clean["provenance"].value_counts().items()},
            "category_distribution": dist,
        },
        "dataset_report": report.to_dict(),
        "split": {"method": "stratified_group" if group_near_duplicates else "stratified",
                  "test_fraction": test_fraction, "seed": seed, "train_rows": len(train), "test_rows": len(test),
                  "test_rows_by_provenance": {k: int(v) for k, v in test["provenance"].value_counts().items()}},
        "leakage_audit": leakage_audit,
        "categories": clf.categories,
        "hyperparameters": config.to_dict(),
        "metrics": metrics,
        "warnings": warnings,
        "sklearn_version": sklearn.__version__,
    }
    # Record exactly which rows trained and tested this model, for later fair comparisons.
    split_file = model_path.with_name(f"{version}_split.csv")
    split_file.parent.mkdir(parents=True, exist_ok=True)
    pd.concat([train.assign(split="train"), test.assign(split="test")])[
        ["description", "category", "provenance", "split"]].to_csv(split_file, index=False)

    comparison = None
    if compare_with:
        prod_path = artifact_path(ExpenseClassifier.name, compare_with, artifacts_dir)
        if prod_path.exists():
            comparison = compare_models({compare_with: ExpenseClassifier.load(prod_path), version: clf}, test, artifacts_dir)
            clf.metadata["comparison"] = comparison
        else:
            warnings.append(f"Comparison model {compare_with} not found in {artifacts_dir}")

    clf.save(model_path)
    metadata_path = model_path.with_suffix(".json")
    metadata_path.write_text(json.dumps(clf.metadata, indent=2))
    cm_path = model_path.with_name(f"{version}_confusion_matrix.csv")
    confusion_matrix_frame(metrics).to_csv(cm_path)

    return TrainingResult(clf, report, metrics, len(train), len(test), model_path, metadata_path, cm_path, warnings,
                          split_file, leakage_audit, sources, comparison)

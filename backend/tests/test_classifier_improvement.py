"""Candidate classifier training with reviewed data, provenance, leakage audit and comparison."""

import hashlib
import json

import pandas as pd
import pytest

from app.core.config import get_settings
from app.ml.classification.comparison import INSUFFICIENT_REAL, compare_models, recorded_split, training_keys
from app.ml.classification.training import train_expense_classifier
from app.ml.preprocessing.data_cleaner import near_duplicate_key
from app.ml.preprocessing.dataset_split import stratified_group_split
from tests.ml_fixtures import write_tiny_csv

REVIEWED_ROWS = [("ola auto ride", "Transportation"), ("bescom power bill", "Bills"), ("biryani takeaway", "Food"),
                 ("rapido bike", "Transportation"), ("gas booking", "Bills"), ("dosa breakfast", "Food")]


def reviewed_csv(path, rows=REVIEWED_ROWS, provenance="real_reviewed"):
    pd.DataFrame([{"description": d, "category": c, "feedback_type": "overridden", "source_model": "expense_classifier",
                   "source_version": "1.0.0", "provenance": provenance, "feedback_id": i}
                  for i, (d, c) in enumerate(rows, start=1)]).to_csv(path, index=False)
    return path


def test_base_only_training_still_works_and_records_split(tmp_path):
    r = train_expense_classifier(write_tiny_csv(tmp_path / "base.csv"), test_fraction=0.3, artifacts_dir=tmp_path / "a",
                                 group_near_duplicates=True)
    meta = r.classifier.metadata
    assert meta["training_dataset"]["rows_by_provenance"] == {"synthetic": 30}
    assert meta["split"]["method"] == "stratified_group"
    assert r.leakage_audit["test_rows_with_exact_text_in_train"] == 0 and r.leakage_audit["test_groups_also_in_train"] == 0
    split = pd.read_csv(r.split_path)
    assert set(split["split"]) == {"train", "test"} and len(split) == 30


def test_base_plus_reviewed_has_provenance(tmp_path):
    base, rev = write_tiny_csv(tmp_path / "base.csv"), reviewed_csv(tmp_path / "expense_classification_reviewed_v1.csv")
    r = train_expense_classifier(base, test_fraction=0.3, artifacts_dir=tmp_path / "a", reviewed_paths=[rev])
    ds = r.classifier.metadata["training_dataset"]
    assert ds["rows_by_provenance"] == {"synthetic": 30, "real_reviewed": 6}
    assert ds["dataset_version"] == "expense_classification_reviewed_v1+base"
    assert [s["provenance"] for s in ds["sources"]] == ["real_reviewed", "synthetic"]
    assert all(len(s["sha256"]) == 64 for s in ds["sources"])


def test_reviewed_file_with_wrong_provenance_rejected(tmp_path):
    with pytest.raises(ValueError, match="real_reviewed"):
        train_expense_classifier(write_tiny_csv(tmp_path / "b.csv"), artifacts_dir=tmp_path / "a",
                                 reviewed_paths=[reviewed_csv(tmp_path / "r.csv", provenance="synthetic")])


def test_duplicate_feedback_ids_rejected(tmp_path):
    r1 = reviewed_csv(tmp_path / "r1.csv")
    r2 = reviewed_csv(tmp_path / "r2.csv", rows=[("auto fare home", "Transportation")])  # also feedback_id 1
    with pytest.raises(ValueError, match="more than once"):
        train_expense_classifier(write_tiny_csv(tmp_path / "b.csv"), artifacts_dir=tmp_path / "a", reviewed_paths=[r1, r2])


def test_real_row_wins_over_identical_synthetic_text(tmp_path):
    rev = reviewed_csv(tmp_path / "r.csv", rows=[("uber ride", "Transportation")])  # also in the tiny base data
    r = train_expense_classifier(write_tiny_csv(tmp_path / "b.csv"), test_fraction=0.3, artifacts_dir=tmp_path / "a",
                                 reviewed_paths=[rev])
    assert r.dataset_report.duplicate_rows == 1
    assert r.classifier.metadata["training_dataset"]["rows_by_provenance"]["real_reviewed"] == 1


def test_near_duplicates_never_straddle_the_split():
    rows = []
    for i, cat in enumerate(["Food", "Bills", "Transportation"] * 8):
        rows += [(f"item{i} shop", cat), (f"shop item{i}!!", cat)]  # same word set -> same group
    df = pd.DataFrame(rows, columns=["description", "category"]).assign(
        group_key=lambda d: d["description"].map(near_duplicate_key))
    train, test = stratified_group_split(df, "category", "group_key", 0.25, seed=3)
    assert not set(train["group_key"]) & set(test["group_key"])


def test_candidate_gets_new_version_and_comparison_without_activation(tmp_path):
    art, base = tmp_path / "a", write_tiny_csv(tmp_path / "b.csv")
    prod = train_expense_classifier(base, test_fraction=0.3, artifacts_dir=art)                       # 1.0.0
    digest = hashlib.sha256(prod.artifact_path.read_bytes()).hexdigest()
    rev = reviewed_csv(tmp_path / "expense_classification_reviewed_v1.csv")
    cand = train_expense_classifier(base, test_fraction=0.3, artifacts_dir=art, reviewed_paths=[rev],
                                    group_near_duplicates=True, compare_with="1.0.0")
    assert cand.classifier.version == "1.1.0"
    assert hashlib.sha256(prod.artifact_path.read_bytes()).hexdigest() == digest   # production artifact untouched
    assert get_settings().CLASSIFIER_VERSION == "1.0.0"                             # nothing activated
    c = cand.comparison
    assert c["compared"] == ["1.0.0", "1.1.0"] and c["note"].startswith("Report only")
    real = c["segments"]["real_reviewed"]
    assert real["sufficient"] is False and INSUFFICIENT_REAL in real["message"]       # too few real rows
    syn = c["segments"]["synthetic"]
    if syn["sufficient"]:
        for m in syn["models"].values():
            assert {"accuracy", "f1_macro", "f1_weighted", "confusion_matrix", "per_class"} <= m.keys()
    meta = json.loads(cand.metadata_path.read_text())
    assert meta["comparison"]["segments"]["real_reviewed"]["sufficient"] is False


def test_comparison_excludes_rows_any_model_trained_on(tmp_path):
    art, base = tmp_path / "a", write_tiny_csv(tmp_path / "b.csv")
    a = train_expense_classifier(base, test_fraction=0.3, artifacts_dir=art).classifier
    b = train_expense_classifier(base, test_fraction=0.3, seed=7, artifacts_dir=art).classifier
    test_b = recorded_split(b, art).query("split == 'test'")
    c = compare_models({"1.0.0": a, "1.1.0": b}, test_b, art)
    trained_on = training_keys(a, art) | training_keys(b, art)
    assert c["excluded_seen_in_training"] == int(test_b["description"].map(near_duplicate_key).isin(trained_on).sum())
    assert c["segments"]["all"]["n"] == len(test_b) - c["excluded_seen_in_training"]


def test_phase2_style_split_is_rebuilt_from_metadata(tmp_path, monkeypatch):
    from app.ml.classification import comparison

    art = tmp_path / "a"
    r = train_expense_classifier(write_tiny_csv(tmp_path / "b.csv"), test_fraction=0.3, artifacts_dir=art)
    recorded = pd.read_csv(r.split_path)
    r.split_path.unlink()                                       # like 1.0.0, which predates split files
    monkeypatch.setattr(comparison, "REPO_ROOT", tmp_path)     # resolve the recorded relative path
    r.classifier.metadata["training_dataset"]["path"] = "b.csv"
    rebuilt = recorded_split(r.classifier, art)
    assert sorted(rebuilt.query("split == 'train'")["description"]) == sorted(recorded.query("split == 'train'")["description"])

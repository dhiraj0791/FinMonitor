import json

import pandas as pd
import pytest

from app.ml.classification.evaluation import confusion_matrix_frame, evaluate, most_confused_pairs
from app.ml.classification.expense_classifier import ClassifierConfig, ExpenseClassifier
from app.ml.classification.training import train_expense_classifier
from app.ml.models.registry import latest_version, list_versions, next_version
from tests.ml_fixtures import tiny_xy, write_tiny_csv


@pytest.fixture(scope="module")
def trained() -> ExpenseClassifier:
    clf = ExpenseClassifier(version="9.9.9")
    clf.train(*tiny_xy())
    return clf


def test_train_and_predict(trained):
    assert trained.is_trained
    assert set(trained.categories) == {"Food", "Transportation", "Bills"}
    results = trained.predict(["swiggy order", "uber trip", "electricity bill payment"])
    assert [r.category for r in results] == ["Food", "Transportation", "Bills"]
    assert all(0 < r.confidence <= 1 for r in results)


def test_predict_proba_is_a_distribution(trained):
    probs = trained.predict_proba(["zomato lunch"])[0]
    assert set(probs) == set(trained.categories)
    assert sum(probs.values()) == pytest.approx(1.0)
    assert max(probs, key=probs.get) == "Food"
    assert trained.predict(["zomato lunch"])[0].confidence == pytest.approx(probs["Food"])


def test_preprocessing_is_part_of_the_model(trained):
    # Raw, messy text gives the same answer as clean text: normalization lives in the pipeline.
    assert trained.predict_proba(["UPI/402912345678/SWIGGY*DINNER!!"]) == trained.predict_proba(["swiggy dinner"])


def test_handles_misspelling_via_char_ngrams(trained):
    assert trained.predict(["swigy dinnr"])[0].category == "Food"


def test_save_load_round_trip(trained, tmp_path):
    path = trained.save(tmp_path / "m.joblib")
    loaded = ExpenseClassifier.load(path)
    texts = ["ola cab", "water bill", "pizza"]
    assert loaded.version == "9.9.9"
    assert loaded.predict_proba(texts) == trained.predict_proba(texts)


def test_untrained_and_bad_labels():
    clf = ExpenseClassifier()
    with pytest.raises(RuntimeError, match="not trained"):
        clf.predict(["x"])
    with pytest.raises(ValueError, match="Unknown categories"):
        clf.train(["a b c", "d e f"], ["Food", "Groceries"])


def test_top_features_are_words(trained):
    top = trained.top_features(3)
    assert set(top) == set(trained.categories)
    assert all(len(words) == 3 and not any(w.startswith("char__") for w in words) for words in top.values())


def test_evaluate_metrics_and_confusion_matrix():
    y_true = ["Food", "Food", "Bills", "Bills"]
    y_pred = ["Food", "Bills", "Bills", "Bills"]
    m = evaluate(y_true, y_pred, ["Bills", "Food"])
    assert m["accuracy"] == 0.75
    for key in ("precision_macro", "recall_macro", "f1_macro", "precision_weighted", "recall_weighted", "f1_weighted"):
        assert 0 <= m[key] <= 1
    assert m["per_class"]["Food"]["recall"] == 0.5
    assert m["confusion_matrix"] == {"labels": ["Bills", "Food"], "matrix": [[2, 0], [1, 1]]}
    assert confusion_matrix_frame(m).loc["actual:Food", "Bills"] == 1
    assert most_confused_pairs(m) == [("Food", "Bills", 1)]


def test_training_workflow_versions_and_never_overwrites(tmp_path):
    data = write_tiny_csv(tmp_path / "data.csv")
    art = tmp_path / "artifacts"
    cfg = ClassifierConfig()

    r1 = train_expense_classifier(data, cfg, test_fraction=0.3, artifacts_dir=art)
    assert r1.classifier.version == "1.0.0"
    assert r1.artifact_path.exists() and r1.metadata_path.exists() and r1.confusion_matrix_path.exists()
    assert (r1.train_rows, r1.test_rows) == (21, 9)

    meta = json.loads(r1.metadata_path.read_text())
    for key in ("model_name", "model_version", "training_dataset", "training_timestamp", "categories",
                "hyperparameters", "metrics", "dataset_report", "split"):
        assert key in meta
    assert meta["metrics"]["confusion_matrix"]["labels"] == ["Bills", "Food", "Transportation"]
    cm = pd.read_csv(r1.confusion_matrix_path, index_col=0)
    assert cm.values.sum() == 9

    r2 = train_expense_classifier(data, cfg, test_fraction=0.3, artifacts_dir=art)
    assert r2.classifier.version == "1.1.0"
    assert list_versions("expense_classifier", art) == ["1.0.0", "1.1.0"]
    assert latest_version("expense_classifier", art) == "1.1.0" and next_version("expense_classifier", art) == "1.2.0"

    with pytest.raises(FileExistsError):
        train_expense_classifier(data, cfg, test_fraction=0.3, version="1.0.0", artifacts_dir=art)
    with pytest.raises(ValueError, match="MAJOR.MINOR.PATCH"):
        train_expense_classifier(data, cfg, version="../../evil", artifacts_dir=art)


def test_training_is_reproducible(tmp_path):
    data = write_tiny_csv(tmp_path / "data.csv")
    a = train_expense_classifier(data, test_fraction=0.3, artifacts_dir=tmp_path / "a")
    b = train_expense_classifier(data, test_fraction=0.3, artifacts_dir=tmp_path / "b")
    assert a.metrics == b.metrics

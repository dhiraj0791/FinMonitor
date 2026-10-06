import pandas as pd
import pytest

from app.ml.classification.expense_classifier import SUPPORTED_CATEGORIES
from app.ml.preprocessing.data_cleaner import DatasetValidationError, clean_labelled_descriptions
from app.ml.preprocessing.data_loader import load_labelled_descriptions_csv
from app.ml.preprocessing.dataset_split import stratified_split


def _clean(rows, **kw):
    df = pd.DataFrame(rows, columns=["description", "category"])
    return clean_labelled_descriptions(df, SUPPORTED_CATEGORIES, **kw)


GOOD = [("swiggy dinner", "Food"), ("uber ride", "Transportation"), ("electricity bill", "Bills")] * 1


def test_clean_dataset_passes_and_reports_distribution():
    out, r = _clean(GOOD)
    assert (r.total_rows, r.valid_rows, r.removed_rows) == (3, 3, 0)
    assert r.class_distribution == {"Bills": 1, "Food": 1, "Transportation": 1}
    assert list(out["clean_description"]) == ["swiggy dinner", "uber ride", "electricity bill"]


def test_missing_and_empty_descriptions_and_labels_counted():
    rows = GOOD * 4 + [(None, "Food"), ("   ", "Food"), ("zomato lunch", None), ("netflix", "")]
    out, r = _clean(rows, max_drop_fraction=0.9)
    assert r.missing_descriptions == 2
    assert r.missing_categories == 2


def test_unknown_or_miscased_category_is_a_hard_error():
    for bad in ("Fod", "food", "Groceries"):
        with pytest.raises(DatasetValidationError, match="unknown categories"):
            _clean(GOOD + [("milk", bad)])


def test_duplicates_after_normalization_removed():
    out, r = _clean(GOOD + [("SWIGGY  Dinner!", "Food"), ("swiggy dinner", "Food")], max_drop_fraction=0.9)
    assert r.duplicate_rows == 2
    assert out["clean_description"].tolist().count("swiggy dinner") == 1


def test_conflicting_labels_removed_entirely():
    out, r = _clean(GOOD * 3 + [("amazon order", "Shopping"), ("Amazon order", "Food")], max_drop_fraction=0.9)
    assert r.conflicting_label_rows == 2
    assert "amazon order" not in out["clean_description"].tolist()


def test_too_short_descriptions_removed():
    _, r = _clean(GOOD * 3 + [("x", "Other"), ("!!", "Other"), ("12345", "Other")], max_drop_fraction=0.9)
    assert r.too_short_descriptions == 3


def test_refuses_to_silently_drop_large_share_of_data():
    with pytest.raises(DatasetValidationError, match="invalid"):
        _clean(GOOD + [(None, "Food"), ("", "Food")])  # 2 of 5 rows bad = 40% > 20%


def test_loader_keeps_na_like_text(tmp_path):
    p = tmp_path / "d.csv"
    p.write_text("description,category\nNA,Other\n,Food\n")
    df = load_labelled_descriptions_csv(p)
    assert df.loc[0, "description"] == "NA"
    assert pd.isna(df.loc[1, "description"])


def test_stratified_split_is_reproducible_and_keeps_every_class():
    df = pd.DataFrame({"description": [f"d{i}" for i in range(30)], "category": ["A", "B", "C"] * 10})
    tr1, te1 = stratified_split(df, "category", 0.3, seed=7)
    tr2, te2 = stratified_split(df, "category", 0.3, seed=7)
    assert tr1.equals(tr2) and te1.equals(te2)
    assert set(te1["category"]) == {"A", "B", "C"}
    assert not set(tr1["description"]) & set(te1["description"])
    with pytest.raises(ValueError, match="at least 2"):
        stratified_split(pd.concat([df, pd.DataFrame({"description": ["x"], "category": ["Z"]})]), "category")

import pandas as pd
import pytest

from app.ml.prediction.budget_predictor import BudgetPredictor
from app.ml.preprocessing.data_cleaner import clean_transactions, normalize_description
from app.ml.preprocessing.dataset_split import chronological_split
from app.ml.preprocessing.feature_engineering import monthly_category_series


def _df():
    return pd.DataFrame({
        "date": pd.to_datetime(["2026-01-05", "2026-01-20", "2026-03-02", "2026-03-02", "2026-02-01", None]),
        "description": ["UBER *TRIP 8823", "Grocery #12", "Rent March", "Rent March", "Salary", "bad"],
        "amount": [12.5, 40, 900, 900, 3000, 1],
        "transaction_type": ["expense", "Expense", "expense", "expense", "income", "expense"],
        "category": ["Transportation", "Food", "Rent", "Rent", "Salary", "Food"],
    })


def test_normalize_description():
    assert normalize_description("UBER *TRIP 8823 Help.Uber.com") == "uber trip help uber com"
    assert normalize_description("UPI payment - HPCL") == "upi payment hpcl"
    assert normalize_description("UPI/402912345678/SWIGGY*Order") == "upi swiggy order"
    assert normalize_description("Tata 1mg  - medicines (24x7)") == "tata 1mg medicines 24x7"


def test_clean_transactions_drops_bad_rows_and_duplicates():
    out = clean_transactions(_df())
    assert len(out) == 4  # null date dropped, duplicate rent dropped
    assert set(out["transaction_type"]) == {"expense", "income"}
    assert "clean_description" in out


def test_monthly_series_fills_missing_months_with_zero():
    s = monthly_category_series(clean_transactions(_df()))
    assert len(s) == 3 * 3  # 3 expense categories x Jan..Mar, income excluded
    feb_food = s[(s["category"] == "Food") & (s["period"] == pd.Period("2026-02", "M"))]
    assert feb_food["amount"].item() == 0


def test_chronological_split_never_leaks_future():
    df = pd.DataFrame({"t": [5, 1, 3, 2, 4, 5], "v": range(6)})
    train, test = chronological_split(df, "t", test_fraction=0.4)
    assert train["t"].max() < test["t"].min()
    assert list(train["t"]) == [1, 2, 3]
    assert set(test["t"]) == {4, 5} and len(test) == 3  # both rows of t=5 stay together
    with pytest.raises(ValueError):
        chronological_split(df, "t", test_fraction=1.5)


def test_untrained_budget_predictor_round_trip(tmp_path):
    # Phase 1 checked the placeholder; Phase 3 implemented it (see test_budget_predictor.py).
    pred = BudgetPredictor()
    assert not pred.is_trained
    with pytest.raises(RuntimeError, match="not trained"):
        pred.predict(pd.DataFrame(), pd.Period("2026-01", "M"))
    path = pred.save(tmp_path / "pred.joblib")
    assert BudgetPredictor.load(path).version == "untrained"

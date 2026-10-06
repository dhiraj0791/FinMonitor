import numpy as np
import pandas as pd
import pytest

from app.ml.prediction.budget_predictor import InsufficientHistoryError, PredictorConfig
from app.ml.prediction.per_category_predictor import PerCategoryPredictor

P = pd.Period


def series(months: int = 10) -> pd.DataFrame:
    rng = np.random.default_rng(0)
    periods = pd.period_range("2025-01", periods=months, freq="M")
    return pd.DataFrame([{"user_id": 1, "category": c, "period": p, "amount": base + rng.normal(0, 20),
                          "transaction_count": 5.0} for c, base in (("Food", 500), ("Rent", 7000), ("Bills", 900))
                         for p in periods])


def test_one_model_per_category_and_total_is_their_sum():
    p = PerCategoryPredictor(PredictorConfig(backtest_folds=3, rf_n_estimators=20, rf_min_samples_leaf=1), "1.0.0")
    ev = p.train(series())
    assert sorted(p.category_model) == ["Bills", "Food", "Rent"] and ev["selected"]["total_method"] == "sum_of_categories"
    f = p.predict(series(), P("2025-11"))
    assert set(f.categories) == {"Bills", "Food", "Rent"}
    assert f.total == pytest.approx(sum(f.categories.values()))
    assert 6000 < f.categories["Rent"] < 8000          # each model learned its own level, not a pooled one


def test_history_rule_still_applies():
    p = PerCategoryPredictor(PredictorConfig(backtest_folds=3, rf_n_estimators=20, rf_min_samples_leaf=1), "1.0.0")
    p.train(series())
    with pytest.raises(InsufficientHistoryError):
        p.predict(series(), P("2026-06"))               # the 3 months before the target are not logged

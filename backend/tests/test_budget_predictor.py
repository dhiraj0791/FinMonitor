import json

import numpy as np
import pandas as pd
import pytest

from app.ml.prediction.budget_predictor import (
    MODEL_TYPES, BudgetPredictor, InsufficientHistoryError, LastMonthBaseline, MovingAverage3Baseline,
    PredictorConfig, regression_metrics,
)
from app.ml.prediction.training import train_budget_predictor
from tests.ml_fixtures import FAST_PREDICTOR, series_to_transactions, synthetic_series, trained_predictor

P = lambda s: pd.Period(s, "M")  # noqa: E731


def one_user(series, user=1):
    return series[series.user_id == user]


def test_baselines():
    X = pd.DataFrame({"lag_1": [7400.0], "rolling_mean_3": [(7000 + 6800 + 7400) / 3]})
    assert LastMonthBaseline().fit(X, None).predict(X)[0] == 7400
    assert MovingAverage3Baseline().predict(X)[0] == pytest.approx(7066.67, abs=0.01)


def test_metrics_clip_negatives_and_count_them():
    m = regression_metrics(pd.Series([100.0, 0.0]), np.array([90.0, -50.0]))
    assert m["mae"] == 5 and m["negative_predictions"] == 1   # -50 is scored as 0
    assert m["rmse"] == pytest.approx(np.sqrt(50))


def test_config_requires_three_months():
    with pytest.raises(ValueError):
        PredictorConfig(min_history_months=2)


def test_evaluate_compares_every_model_on_the_same_months():
    ev = BudgetPredictor(PredictorConfig(**FAST_PREDICTOR)).evaluate(synthetic_series())
    assert len(ev["test_months"]) == 3
    assert set(ev["category_level"]) == set(MODEL_TYPES)
    for kind in MODEL_TYPES:
        m = ev["category_level"][kind]
        assert m["n"] == ev["category_rows"]["tested"] and m["mae"] >= 0 and m["rmse"] >= m["mae"]
        assert set(m["per_category"]) == {"Food", "Transportation", "Rent"}
    assert {f"direct:{k}" for k in MODEL_TYPES} | {f"sum_of_categories:{k}" for k in MODEL_TYPES} == set(ev["total_level"])
    # Summing last-month values per category is exactly the last-month total: a consistency check.
    assert ev["total_level"]["direct:last_month"]["mae"] == pytest.approx(ev["total_level"]["sum_of_categories:last_month"]["mae"])


def test_train_selects_lowest_mae_and_predicts():
    p = trained_predictor()
    ev = p.evaluation
    best = min(MODEL_TYPES, key=lambda k: ev["category_level"][k]["mae"])
    assert p.category_model_type == best == ev["selected"]["category_model"]
    f = p.predict(one_user(synthetic_series()), P("2026-01"))
    assert set(f.categories) == {"Food", "Transportation", "Rent"}
    assert all(v >= 0 for v in f.categories.values()) and f.total > 0
    assert f.history_months == 12
    if p.total_method == "sum_of_categories":
        assert f.total == pytest.approx(sum(f.categories.values()))


def test_a_baseline_wins_when_it_is_best():
    """Constant spending: last-month is perfect, so it must be chosen over the ML models."""
    s = synthetic_series().assign(amount=lambda d: d.groupby(["user_id", "category"])["amount"].transform("first"))
    p = BudgetPredictor(PredictorConfig(**FAST_PREDICTOR))
    p.train(s)
    assert p.category_model_type == "last_month"
    assert p.evaluation["category_level"]["last_month"]["mae"] == 0


def test_save_load_round_trip(tmp_path):
    p = trained_predictor()
    loaded = BudgetPredictor.load(p.save(tmp_path / "p.joblib"))
    history = one_user(synthetic_series(), 2)
    assert loaded.predict(history, P("2026-01")).categories == p.predict(history, P("2026-01")).categories


def test_prediction_ignores_target_month_and_later():
    p = trained_predictor()
    history = one_user(synthetic_series())
    leaked = pd.concat([history, history[history.period == P("2025-12")].assign(period=P("2026-01"), amount=1e9)])
    assert p.predict(leaked, P("2026-01")).categories == p.predict(history, P("2026-01")).categories


def test_insufficient_history():
    p = trained_predictor()
    s = one_user(synthetic_series())
    with pytest.raises(InsufficientHistoryError) as e:
        p.predict(s[s.period <= P("2025-02")], P("2025-03"))   # only 2 months
    assert (e.value.months_available, e.value.months_required) == (2, 3)
    gap = s.copy()
    gap.loc[gap.period == P("2025-11"), "amount"] = np.nan   # unlogged month inside the window
    with pytest.raises(InsufficientHistoryError):
        p.predict(gap, P("2026-01"))
    with pytest.raises(InsufficientHistoryError):
        p.predict(s, P("2026-03"))                             # Jan-Feb 2026 not logged: stale data
    with pytest.raises(InsufficientHistoryError):
        p.predict(s[s.period <= P("2025-04")], P("2025-05"), min_history=6)  # configurable threshold
    with pytest.raises(InsufficientHistoryError):
        p.predict(s.iloc[0:0], P("2026-01"))                   # no data at all


def test_never_mixes_users():
    with pytest.raises(ValueError, match="one user"):
        trained_predictor().predict(synthetic_series(), P("2026-01"))


def test_negative_outputs_are_clipped_and_reported():
    class Negative:
        def predict(self, X):
            return np.full(len(X), -500.0)

    p = BudgetPredictor()
    p.category_model, p.total_method, p.total_model = Negative(), "direct:x", Negative()
    f = p.predict(one_user(synthetic_series()), P("2026-01"))
    assert set(f.categories.values()) == {0.0} and f.total == 0.0
    assert set(f.clipped_negative) == {"Food", "Transportation", "Rent", "Total"}


def test_untrained_predictor_refuses_to_predict():
    with pytest.raises(RuntimeError, match="not trained"):
        BudgetPredictor().predict(synthetic_series(), P("2026-01"))


def test_training_workflow_versions_metadata_and_short_users(tmp_path):
    s = synthetic_series()
    short = s[(s.user_id == 1) & (s.period <= P("2025-02"))].assign(user_id=99)   # 2 months only
    csv = tmp_path / "tx.csv"
    series_to_transactions(pd.concat([s, short])).to_csv(csv, index=False)
    art, cfg = tmp_path / "artifacts", PredictorConfig(**FAST_PREDICTOR)

    r1 = train_budget_predictor(csv, cfg, artifacts_dir=art)
    assert r1.predictor.version == "1.0.0" and r1.artifact_path.exists()
    assert r1.dataset_summary["users_excluded_short_history"] == [99]
    meta = json.loads(r1.metadata_path.read_text())
    for key in ("model_name", "model_version", "training_timestamp", "training_dataset", "features", "model_type",
                "evaluation", "minimum_history_months", "total_method"):
        assert key in meta
    assert meta["minimum_history_months"] == 3

    assert train_budget_predictor(csv, cfg, artifacts_dir=art).predictor.version == "1.1.0"
    with pytest.raises(FileExistsError):
        train_budget_predictor(csv, cfg, version="1.0.0", artifacts_dir=art)

"""Real forecast-vs-actual data for the budget predictor: eligibility, leakage, metrics, replay."""

from datetime import date, datetime, timezone

import numpy as np
import pandas as pd
import pytest

from app.ml.prediction.budget_predictor import BudgetPredictor, PredictorConfig
from app.ml.prediction.real_data import (
    MIN_REAL_FORECASTS, eligible_forecasts, export_frame, load_tables, real_metrics, replay,
)
from app.models import Prediction, Transaction, User
from app.services import prediction_service
from tests.ml_fixtures import FAST_PREDICTOR, synthetic_series, trained_predictor

TODAY = date(2026, 11, 5)


def tx_rows(user=1, months=("2026-06", "2026-07", "2026-08", "2026-09", "2026-10"), food=5000.0):
    rows = []
    for i, m in enumerate(months):
        y, mo = map(int, m.split("-"))
        rows += [(user, date(y, mo, 10), food + 100 * i, "expense", "Food"),
                 (user, date(y, mo, 12), 2000.0, "expense", "Bills"),
                 (user, date(y, mo, 1), 50000.0, "income", "Salary")]
    return pd.DataFrame(rows, columns=["user_id", "date", "amount", "transaction_type", "category"])


def pred_rows(user=1, period=(2026, 10), created=datetime(2026, 10, 2, tzinfo=timezone.utc), version="1.0.0",
              amounts=(("Food", 5300.0), ("Bills", 2100.0), ("Total", 7400.0)), start_id=1):
    return pd.DataFrame([{"id": start_id + i, "user_id": user, "category": c, "prediction_year": period[0],
                          "prediction_month": period[1], "predicted_amount": a, "model_name": "budget_predictor",
                          "model_version": version, "created_at": created} for i, (c, a) in enumerate(amounts)])


def test_completed_forecast_gets_actual_error_and_past_features():
    df = eligible_forecasts(pred_rows(), tx_rows(), TODAY).set_index("category")
    assert set(df.index) == {"Food", "Bills", "Total"}
    assert df.loc["Food", "actual_amount"] == 5400.0 and df.loc["Food", "error"] == 100.0   # actual - predicted
    assert df.loc["Total", "actual_amount"] == 7400.0                                       # Food + Bills, not Salary
    assert df.loc["Food", "lag_1"] == 5300.0 and df.loc["Food", "lag_3"] == 5100.0          # Sep, Aug, Jul only
    assert df.loc["Total", "lag_1"] == 7300.0
    assert set(df["level"]) == {"category", "total"}


def test_features_never_use_the_target_month_or_later():
    tx = tx_rows()
    base = eligible_forecasts(pred_rows(), tx, TODAY).set_index("category")
    leaked = pd.concat([tx, pd.DataFrame([(1, date(2026, 10, 20), 1e6, "expense", "Food"),
                                          (1, date(2026, 11, 2), 1e6, "expense", "Food")], columns=tx.columns)])
    after = eligible_forecasts(pred_rows(), leaked, TODAY).set_index("category")
    feats = ["lag_1", "lag_2", "lag_3", "rolling_mean_3", "rolling_std_3", "rolling_mean_6", "trend_3"]
    pd.testing.assert_frame_equal(base[feats], after[feats])
    assert after.loc["Food", "actual_amount"] == base.loc["Food", "actual_amount"] + 1e6   # target changes, inputs don't


@pytest.mark.parametrize("case", ["in_progress", "unlogged", "made_after_month_end"])
def test_ineligible_forecasts_are_excluded(case):
    if case == "in_progress":
        preds, tx = pred_rows(period=(2026, 11)), tx_rows()
    elif case == "unlogged":
        preds, tx = pred_rows(), tx_rows(months=("2026-06", "2026-07", "2026-08", "2026-09"))
    else:
        preds, tx = pred_rows(created=datetime(2026, 11, 1, 0, 0, tzinfo=timezone.utc)), tx_rows()
    assert eligible_forecasts(preds, tx, TODAY).empty


def test_future_dated_transactions_are_not_actuals():
    tx = pd.concat([tx_rows(), pd.DataFrame([(1, date(2026, 11, 20), 999.0, "expense", "Food")],
                                            columns=["user_id", "date", "amount", "transaction_type", "category"])])
    preds = pd.concat([pred_rows(), pred_rows(period=(2026, 11), start_id=10)])
    df = eligible_forecasts(preds, tx, TODAY)
    assert set(df["month"]) == {10}


def test_users_are_kept_apart():
    preds = pd.concat([pred_rows(user=1), pred_rows(user=2, start_id=10)])
    tx = pd.concat([tx_rows(user=1), tx_rows(user=2, food=90000.0)])
    df = eligible_forecasts(preds, tx, TODAY)
    food = df[df["category"] == "Food"].set_index("user_id")["actual_amount"]
    assert food[1] == 5400.0 and food[2] == 90400.0


def test_real_metrics_flag_small_samples():
    df = pd.DataFrame({"model_version": ["1.0.0"] * 3, "error": [100.0, -100.0, 200.0]})
    (m,) = real_metrics(df, ["model_version"])
    assert m["n"] == 3 and m["mae"] == pytest.approx(133.33, abs=0.01) and m["bias"] == pytest.approx(66.67, abs=0.01)
    assert m["rmse"] == pytest.approx(np.sqrt((1e4 + 1e4 + 4e4) / 3), abs=0.01)
    assert m["meaningful"] is False and MIN_REAL_FORECASTS == 30


def test_replay_compares_versions_on_identical_rows():
    s = synthetic_series()
    v1 = trained_predictor()
    v2 = BudgetPredictor(PredictorConfig(**FAST_PREDICTOR), version="1.1.0")
    v2.train(s.assign(amount=s["amount"] * 1.1))
    elig = eligible_forecasts(pred_rows(), tx_rows(), TODAY)
    r1, r2 = replay(v1, tx_rows(), elig), replay(v2, tx_rows(), elig)
    assert list(r1["prediction_id"]) == list(r2["prediction_id"]) and len(r1) == 3
    assert set(r1["model_version"]) == {"1.0.0"} and set(r2["model_version"]) == {"1.1.0"}


def test_export_frame_pseudonymizes_users():
    out = export_frame(eligible_forecasts(pd.concat([pred_rows(user=7), pred_rows(user=42, start_id=9)]),
                                          pd.concat([tx_rows(user=7), tx_rows(user=42)]), TODAY))
    assert "user_id" not in out.columns and set(out["user_key"]) == {"u1", "u2"}
    assert {"actual_amount", "predicted_amount", "lag_1", "model_version"} <= set(out.columns)


def test_real_generated_forecast_from_database(db, budget_model):
    """End to end: Phase 3 generate (in the past) -> month ends -> eligible real row."""
    u = User(name="x", email="real@x.com", password_hash="x")
    db.add(u)
    db.commit()
    for m in (6, 7, 8, 9):
        db.add(Transaction(user_id=u.id, date=date(2026, m, 10), description="x", amount=5000,
                           transaction_type="expense", category="Food"))
    db.commit()
    assert prediction_service.generate(db, u.id, today=date(2026, 10, 2)).status == "completed"
    db.add(Transaction(user_id=u.id, date=date(2026, 10, 15), description="x", amount=5200,
                       transaction_type="expense", category="Food"))
    db.commit()
    preds, tx = load_tables(db)
    df = eligible_forecasts(preds, tx, TODAY)
    food = df[df["category"] == "Food"].iloc[0]
    assert food["actual_amount"] == 5200 and food["model_version"] == budget_model.version
    assert db.query(Prediction).count() == 2  # stored forecasts untouched by evaluation

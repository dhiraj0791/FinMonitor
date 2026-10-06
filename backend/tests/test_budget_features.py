import numpy as np
import pandas as pd
import pytest

from app.ml.preprocessing.dataset_split import rolling_origin_splits
from app.ml.preprocessing.feature_engineering import (
    FEATURES, TOTAL, build_features, monthly_category_series, monthly_total_series, usable_rows,
)


def tx(user, date, amount, category, ttype="expense"):
    return {"user_id": user, "date": pd.Timestamp(date), "amount": amount, "transaction_type": ttype, "category": category}


def P(s):
    return pd.Period(s, "M")


def series_for(rows, **kw):
    return monthly_category_series(pd.DataFrame(rows), **kw)


def amount(s, category, period, user=1):
    return s[(s.user_id == user) & (s.category == category) & (s.period == P(period))]["amount"].item()


# --- Monthly series & missing months -------------------------------------------------------

def test_logged_month_without_category_spend_is_zero():
    s = series_for([tx(1, "2026-01-05", 100, "Food"), tx(1, "2026-02-05", 50, "Bills"), tx(1, "2026-03-05", 80, "Food")])
    assert amount(s, "Food", "2026-02") == 0       # Feb was logged (Bills), no Food -> real zero
    assert amount(s, "Bills", "2026-01") == 0


def test_unlogged_month_is_missing_not_zero():
    s = series_for([tx(1, "2026-01-05", 100, "Food"), tx(1, "2026-03-05", 80, "Food")])
    assert np.isnan(amount(s, "Food", "2026-02"))   # nothing logged in Feb -> unknown
    assert len(s) == 3                              # still gap-free: Jan, Feb, Mar


def test_income_only_month_counts_as_logged():
    s = series_for([tx(1, "2026-01-05", 100, "Food"), tx(1, "2026-02-01", 9000, "Salary", "income"),
                    tx(1, "2026-03-05", 80, "Food")])
    assert amount(s, "Food", "2026-02") == 0


def test_salary_is_never_an_expense_category():
    s = series_for([tx(1, "2026-01-01", 9000, "Salary", "income"), tx(1, "2026-01-02", 5, "Salary"),
                    tx(1, "2026-01-05", 100, "Food")])
    assert set(s["category"]) == {"Food"}


def test_end_period_marks_trailing_unlogged_months_missing():
    s = series_for([tx(1, "2026-01-05", 100, "Food")], end_period=P("2026-03"))
    assert list(s["period"]) == [P("2026-01"), P("2026-02"), P("2026-03")]
    assert s["amount"].isna().tolist() == [False, True, True]


def test_transaction_count_and_users_kept_separate():
    s = series_for([tx(1, "2026-01-05", 100, "Food"), tx(1, "2026-01-06", 50, "Food"), tx(2, "2026-01-05", 999, "Food")])
    assert amount(s, "Food", "2026-01", user=1) == 150
    assert s[(s.user_id == 1)]["transaction_count"].item() == 2
    assert amount(s, "Food", "2026-01", user=2) == 999


def test_total_series_sums_categories_and_keeps_missing_months():
    s = series_for([tx(1, "2026-01-05", 100, "Food"), tx(1, "2026-01-07", 40, "Bills"), tx(1, "2026-03-05", 80, "Food")])
    t = monthly_total_series(s)
    assert set(t["category"]) == {TOTAL}
    assert t["amount"].iloc[0] == 140 and np.isnan(t["amount"].iloc[1]) and t["amount"].iloc[2] == 80


# --- Features ------------------------------------------------------------------------------

def make_series(values, start="2026-01"):
    periods = pd.period_range(start, periods=len(values), freq="M")
    return pd.DataFrame({"user_id": 1, "category": "Food", "period": periods, "amount": values,
                         "transaction_count": 1.0})


def test_lag_and_rolling_features():
    f = build_features(make_series([6000, 6500, 7000, 6800, 7400, 7100, 7300]))
    may = f[f.period == P("2026-05")].iloc[0]
    assert (may.lag_1, may.lag_2, may.lag_3) == (6800, 7000, 6500)
    assert may.rolling_mean_3 == pytest.approx((6800 + 7000 + 6500) / 3)
    assert may.rolling_std_3 == pytest.approx(np.std([6800, 7000, 6500]))
    assert may.rolling_mean_6 == pytest.approx(np.mean([6000, 6500, 7000, 6800]))  # only 4 months exist
    assert may.trend_3 == (6800 - 6500) / 2
    assert may.month_sin == pytest.approx(np.sin(2 * np.pi * 5 / 12))
    jul = f[f.period == P("2026-07")].iloc[0]
    assert jul.rolling_mean_6 == pytest.approx(np.mean([6000, 6500, 7000, 6800, 7400, 7100]))


def test_first_months_and_missing_months_are_unusable():
    f = build_features(make_series([100, 200, 300, np.nan, 500, 600, 700, 800]))
    usable = usable_rows(f)["period"].astype(str).tolist()
    # Apr has no target; May-Jul need Apr as a lag; Jan-Mar lack 3 lags. Only Aug is usable.
    assert usable == ["2026-08"]


def test_features_never_see_the_current_or_future_months():
    """Leakage test: change month t and everything after it; t's features must not move."""
    base = make_series([6000, 6500, 7000, 6800, 7400, 7100])
    leaked = base.copy()
    leaked.loc[leaked.period >= P("2026-05"), "amount"] = 1_000_000
    a = build_features(base).set_index("period")
    b = build_features(leaked).set_index("period")
    for p in pd.period_range("2026-01", "2026-05", freq="M"):
        pd.testing.assert_series_equal(a.loc[p, FEATURES], b.loc[p, FEATURES], check_names=False)
    assert a.loc[P("2026-06"), "lag_1"] != b.loc[P("2026-06"), "lag_1"]  # sanity: the change is visible later


def test_features_do_not_mix_users_or_categories():
    s = pd.concat([make_series([1, 2, 3, 4]), make_series([100, 200, 300, 400]).assign(user_id=2),
                   make_series([10, 20, 30, 40]).assign(category="Bills")])
    f = usable_rows(build_features(s)).set_index(["user_id", "category"])
    assert f.loc[(1, "Food"), "lag_1"] == 3
    assert f.loc[(2, "Food"), "lag_1"] == 300
    assert f.loc[(1, "Bills"), "lag_1"] == 30


# --- Time-series splitting -------------------------------------------------------------------

def test_rolling_origin_splits_are_strictly_chronological():
    df = pd.DataFrame({"period": pd.period_range("2025-01", periods=10, freq="M").repeat(3), "v": range(30)})
    folds = rolling_origin_splits(df, "period", 4)
    assert len(folds) == 4
    for i, (train, test) in enumerate(folds):
        assert train["period"].max() < test["period"].min()
        assert test["period"].nunique() == 1 and len(test) == 3
        assert test["period"].iloc[0] == P("2025-07") + i
        assert len(train) == 3 * (6 + i)  # everything before the test month, nothing after
    with pytest.raises(ValueError):
        rolling_origin_splits(df, "period", 10)

"""Monthly expense series and forecasting features.

Missing-month rule (transaction-derived data)
--------------------------------------------
A user's months run from their first month with any transaction to `end_period` (default:
their last month with any transaction).

* Active month = at least one transaction of ANY type (income or expense) that month.
* Active month, no spending in a category       -> amount 0   (the user was logging; they spent nothing)
* Inactive month (no transactions at all)       -> amount NaN (nothing was logged: unknown, NOT zero)

NaN months never become training targets, and any feature that would need one is NaN, so the
row is unusable. Treating an unlogged month as ₹0 would teach the model that spending crashes.

Salary is income, never an expense category: rows labelled Salary are excluded even if they
were (mis)recorded as expenses.
"""

from typing import Literal

import numpy as np
import pandas as pd

from app.models.enums import Category

EXPENSE_CATEGORIES = [c.value for c in Category if c is not Category.SALARY]
TOTAL = "Total"  # pseudo-category for the total-expense series
# Query-parameter types: an expense category, or (for forecasts) also "Total".
ExpenseCategory = Literal[tuple(EXPENSE_CATEGORIES)]  # type: ignore[valid-type]
ForecastCategory = Literal[tuple([*EXPENSE_CATEGORIES, TOTAL])]  # type: ignore[valid-type]

SERIES_COLUMNS = ["user_id", "category", "period", "amount", "transaction_count"]
LAG_FEATURES = ["lag_1", "lag_2", "lag_3"]
FEATURES = [*LAG_FEATURES, "rolling_mean_3", "rolling_std_3", "rolling_mean_6", "trend_3", "month_sin", "month_cos"]
MIN_LAGS = len(LAG_FEATURES)  # a prediction needs at least this many observed months


def monthly_category_series(df: pd.DataFrame, end_period: pd.Period | None = None) -> pd.DataFrame:
    """Expense totals per (user, category, month), gap-free, oldest first.

    `df` needs date, amount, transaction_type, category (+ user_id; absent = one user, id 0).
    It may hold individual transactions, or rows already summed per (month, category, type) with
    an extra `n` column = number of transactions in that row (the forecasting API reads such
    monthly sums from SQL instead of every transaction). Both give the same series.
    Only categories the user has ever spent in get a series. Rows after `end_period` are ignored.
    Columns: user_id, category, period (monthly Period), amount, transaction_count.
    """
    pre_aggregated = "n" in df
    df = df if "user_id" in df else df.assign(user_id=0)
    df = df.dropna(subset=["date"]).assign(period=lambda d: d["date"].dt.to_period("M"))
    if end_period is not None:
        df = df[df["period"] <= end_period]

    parts = []
    for user_id, rows in df.groupby("user_id"):
        active = set(rows["period"])
        months = pd.period_range(min(active), end_period or max(active), freq="M")
        spend = rows[(rows["transaction_type"] == "expense") & rows["category"].isin(EXPENSE_CATEGORIES)]
        if spend.empty:
            continue
        count = ("n", "sum") if pre_aggregated else ("amount", "size")
        totals = spend.groupby(["category", "period"]).agg(amount=("amount", "sum"), transaction_count=count)
        index = pd.MultiIndex.from_product([sorted(spend["category"].unique()), months], names=["category", "period"])
        full = totals.reindex(index, fill_value=0).reset_index().astype({"amount": float, "transaction_count": float})
        full.loc[~full["period"].isin(active), ["amount", "transaction_count"]] = np.nan
        parts.append(full.assign(user_id=user_id))

    if not parts:
        return pd.DataFrame(columns=SERIES_COLUMNS)
    return pd.concat(parts)[SERIES_COLUMNS].sort_values(["user_id", "period", "category"], ignore_index=True)


def monthly_total_series(category_series: pd.DataFrame) -> pd.DataFrame:
    """Total expenses per (user, month) from the category series. Inactive months stay NaN."""
    totals = (category_series.groupby(["user_id", "period"])[["amount", "transaction_count"]]
              .sum(min_count=1).reset_index().assign(category=TOTAL))
    return totals[SERIES_COLUMNS]


def build_features(series: pd.DataFrame) -> pd.DataFrame:
    """Add forecasting features to each (user, category, month) row of a gap-free series.

    Every feature for month t is computed ONLY from months < t (everything goes through
    shift(1) first), plus the calendar month of t itself, which is known in advance.
    So a row's features never contain its own amount or anything later: no leakage.
    To forecast month t, append a row for t with amount NaN and call this function.

        lag_k           amount k months before t
        rolling_mean_3  mean of the 3 previous months (needs all 3)
        rolling_std_3   volatility of the 3 previous months (population std)
        rolling_mean_6  mean of up to 6 previous months (needs >= 3 observed)
        trend_3         (lag_1 - lag_3) / 2: average monthly change, in currency, zero-safe
        month_sin/cos   calendar month on a circle, so December is next to January
    """
    out = series.sort_values(["user_id", "category", "period"]).reset_index(drop=True)
    by_series = out.groupby(["user_id", "category"], sort=False)["amount"]
    for k in (1, 2, 3):
        out[f"lag_{k}"] = by_series.shift(k)
    previous = by_series.shift(1).groupby([out["user_id"], out["category"]], sort=False)
    out["rolling_mean_3"] = previous.transform(lambda s: s.rolling(3, min_periods=3).mean())
    out["rolling_std_3"] = previous.transform(lambda s: s.rolling(3, min_periods=3).std(ddof=0))
    out["rolling_mean_6"] = previous.transform(lambda s: s.rolling(6, min_periods=3).mean())
    out["trend_3"] = (out["lag_1"] - out["lag_3"]) / 2
    month = out["period"].map(lambda p: p.month).astype(float)
    out["month_sin"] = np.sin(2 * np.pi * month / 12)
    out["month_cos"] = np.cos(2 * np.pi * month / 12)
    return out


def usable_rows(features: pd.DataFrame, need_target: bool = True) -> pd.DataFrame:
    """Rows whose features are all observed (and, for training, whose target is observed)."""
    cols = FEATURES + (["amount"] if need_target else [])
    return features.dropna(subset=cols)


def target_features(history: pd.DataFrame, target: pd.Period) -> pd.DataFrame:
    """Feature rows for month `target`, built ONLY from `history` rows before `target`.

    Appends an empty (amount NaN) row for `target` to every series in `history` and builds
    features exactly as in training. Rows whose features can't be computed are dropped.
    Shared by the predictor (inference) and the real-forecast dataset builder."""
    history = history[history["period"] < target]
    blank = history.drop_duplicates(["user_id", "category"])[["user_id", "category"]].assign(
        period=target, amount=np.nan, transaction_count=np.nan)
    rows = build_features(pd.concat([history, blank], ignore_index=True))
    return usable_rows(rows[rows["period"] == target], need_target=False)

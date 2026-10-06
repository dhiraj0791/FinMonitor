"""Tiny labelled dataset for fast classifier tests (the real dataset is in data/raw)."""

import csv
from pathlib import Path

TINY = {
    "Food": ["swiggy dinner", "zomato lunch", "restaurant bill", "pizza order", "cafe coffee",
             "grocery store", "breakfast idli", "burger meal", "food delivery", "bakery cake"],
    "Transportation": ["uber ride", "ola cab", "metro card", "petrol pump", "bus ticket",
                       "train ticket", "auto fare", "fuel station", "taxi to airport", "parking fee"],
    "Bills": ["electricity bill", "water bill", "mobile recharge", "broadband bill", "gas cylinder",
              "dth recharge", "loan emi", "insurance premium", "wifi bill", "phone bill"],
}


def tiny_xy() -> tuple[list[str], list[str]]:
    pairs = [(d, c) for c, descs in TINY.items() for d in descs]
    return [d for d, _ in pairs], [c for _, c in pairs]


def write_tiny_csv(path: Path, extra_rows: list[tuple[str, str]] = ()) -> Path:
    with path.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["description", "category"])
        w.writerows(zip(*tiny_xy()))
        w.writerows(extra_rows)
    return path


# --- Budget prediction ------------------------------------------------------------------------

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

FAST_PREDICTOR = dict(backtest_folds=3, rf_n_estimators=20)


def synthetic_series(n_users: int = 6, n_months: int = 12, seed: int = 0) -> pd.DataFrame:
    """Category series (user_id, category, period, amount, transaction_count) with a per-user
    level, a mild trend and noise; all months logged."""
    rng = np.random.default_rng(seed)
    periods = pd.period_range("2025-01", periods=n_months, freq="M")
    rows = []
    for u in range(1, n_users + 1):
        for cat, base in (("Food", 5000), ("Transportation", 2000), ("Rent", 15000)):
            level = base * rng.uniform(0.5, 1.5)
            for i, p in enumerate(periods):
                amount = 15000.0 if cat == "Rent" else level * (1 + 0.01 * i) * rng.uniform(0.9, 1.1)
                rows.append((u, cat, p, round(amount, 2), 3.0))
    return pd.DataFrame(rows, columns=["user_id", "category", "period", "amount", "transaction_count"])


def series_to_transactions(series: pd.DataFrame) -> pd.DataFrame:
    """One expense per series row (day 10) plus a salary on the 1st of every month."""
    tx = [{"user_id": r.user_id, "date": f"{r.period.year}-{r.period.month:02d}-10", "description": f"{r.category} spend",
           "amount": r.amount, "transaction_type": "expense", "category": r.category}
          for r in series.itertuples()]
    tx += [{"user_id": u, "date": f"{p.year}-{p.month:02d}-01", "description": "salary", "amount": 50000,
            "transaction_type": "income", "category": "Salary"}
           for u, p in series[["user_id", "period"]].drop_duplicates().itertuples(index=False)]
    return pd.DataFrame(tx)


_trained = None


def trained_predictor():
    """A small predictor trained once per test session."""
    global _trained
    if _trained is None:
        from app.ml.prediction.budget_predictor import BudgetPredictor, PredictorConfig

        _trained = BudgetPredictor(PredictorConfig(**FAST_PREDICTOR), version="1.0.0")
        _trained.train(synthetic_series())
    return _trained

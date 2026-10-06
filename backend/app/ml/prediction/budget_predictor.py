"""Next-month expense forecasting: per category and in total.

    transactions -> monthly_category_series (gap-free; unlogged months = NaN)
                 -> build_features (lags, rolling stats, trend, calendar month; past-only)
                 -> model -> max(prediction, 0)

Candidates, always compared on the SAME rolling-origin backtest:
    last_month         baseline: next month = previous month
    moving_average_3   baseline: next month = mean of the previous 3 months
    linear_regression  LinearRegression on the features + one-hot category
    random_forest      RandomForestRegressor on the same inputs

Strategy: ONE shared model for all categories (category is a one-hot feature). Per-user
history is short (months, not years), far too little for a separate model per category.

`train()` backtests every candidate, picks the lowest-MAE one (simpler model wins ties),
and refits it on all data. A baseline can win; that is reported, not overridden.
The total is either predicted directly from the total series or summed from the category
predictions, whichever had the lower MAE in the same backtest.
"""

from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Self

import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder

from app.ml.models.registry import load_model, save_model
from app.ml.preprocessing.dataset_split import rolling_origin_splits
from app.ml.preprocessing.feature_engineering import (
    FEATURES, MIN_LAGS, build_features, monthly_total_series, target_features, usable_rows,
)

MODEL_TYPES = ("last_month", "moving_average_3", "linear_regression", "random_forest")  # simplest first
INPUT_COLUMNS = ["category", *FEATURES]


class LastMonthBaseline:
    def fit(self, X: pd.DataFrame, y: Any) -> Self:
        return self

    def predict(self, X: pd.DataFrame) -> np.ndarray:
        return X["lag_1"].to_numpy(dtype=float)


class MovingAverage3Baseline:
    def fit(self, X: pd.DataFrame, y: Any) -> Self:
        return self

    def predict(self, X: pd.DataFrame) -> np.ndarray:
        return X["rolling_mean_3"].to_numpy(dtype=float)


@dataclass(frozen=True)
class PredictorConfig:
    min_history_months: int = 3       # consecutive logged months required right before the target
    backtest_folds: int = 6           # rolling-origin folds (= test months)
    rf_n_estimators: int = 300
    rf_min_samples_leaf: int = 3
    random_state: int = 42

    def __post_init__(self) -> None:
        if self.min_history_months < MIN_LAGS:
            raise ValueError(f"min_history_months must be >= {MIN_LAGS} (the features use {MIN_LAGS} lags)")

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class InsufficientHistoryError(Exception):
    def __init__(self, months_available: int, months_required: int, detail: str = "") -> None:
        self.months_available, self.months_required = months_available, months_required
        super().__init__(detail or f"Need {months_required} consecutive months of transactions, found {months_available}")


@dataclass
class Forecast:
    period: pd.Period
    categories: dict[str, float]         # category -> predicted amount (>= 0)
    total: float
    history_months: int                  # logged months available before the target
    clipped_negative: list[str] = field(default_factory=list)  # series whose raw prediction was < 0


def make_model(kind: str, config: PredictorConfig) -> Any:
    if kind == "last_month":
        return LastMonthBaseline()
    if kind == "moving_average_3":
        return MovingAverage3Baseline()
    encode = ColumnTransformer([("category", OneHotEncoder(handle_unknown="ignore"), ["category"])],
                               remainder="passthrough")
    if kind == "linear_regression":
        return Pipeline([("features", encode), ("regressor", LinearRegression())])
    if kind == "random_forest":
        rf = RandomForestRegressor(n_estimators=config.rf_n_estimators, min_samples_leaf=config.rf_min_samples_leaf,
                                   random_state=config.random_state, n_jobs=-1)
        return Pipeline([("features", encode), ("regressor", rf)])
    raise ValueError(f"Unknown model type {kind!r}")


def regression_metrics(actual: pd.Series, raw_pred: np.ndarray) -> dict[str, float]:
    """MAE/RMSE (in currency) on the clipped predictions that users would actually see."""
    pred = np.maximum(raw_pred, 0)
    out = {
        "mae": float(mean_absolute_error(actual, pred)),
        "rmse": float(np.sqrt(mean_squared_error(actual, pred))),
        "r2": float(r2_score(actual, pred)) if len(actual) > 1 and np.var(actual) > 0 else None,
        "n": int(len(actual)),
        "mean_actual": float(np.mean(actual)),
        "negative_predictions": int((raw_pred < 0).sum()),
    }
    return out


class BudgetPredictor:
    name = "budget_predictor"

    def __init__(self, config: PredictorConfig | None = None, version: str = "untrained") -> None:
        self.config = config or PredictorConfig()
        self.version = version
        self.category_model_type: str | None = None
        self.category_model: Any = None
        self.total_method: str | None = None       # "direct:<model type>" or "sum_of_categories"
        self.total_model: Any = None
        self.evaluation: dict[str, Any] = {}
        self.metadata: dict[str, Any] = {}

    @property
    def is_trained(self) -> bool:
        return self.category_model is not None

    # --- evaluation -------------------------------------------------------------------------

    def _backtest(self, rows: pd.DataFrame) -> tuple[list[pd.Period], pd.DataFrame]:
        """Rolling-origin: for each test month t, fit on rows before t, predict rows at t.
        Returns the test months and one frame of raw predictions (a column per model type)."""
        preds = []
        folds = rolling_origin_splits(rows, "period", self.config.backtest_folds)
        for train, test in folds:
            assert train["period"].max() < test["period"].min()  # chronological, never shuffled
            out = test[["user_id", "category", "period", "amount"]].copy()
            for kind in MODEL_TYPES:
                model = make_model(kind, self.config).fit(train[INPUT_COLUMNS], train["amount"])
                out[kind] = model.predict(test[INPUT_COLUMNS])
            preds.append(out)
        return [test["period"].iloc[0] for _, test in folds], pd.concat(preds, ignore_index=True)

    def evaluate(self, category_series: pd.DataFrame) -> dict[str, Any]:
        """Backtest every candidate at category level and total level on the same test months.
        Pure: does not change the predictor."""
        cat_rows = usable_rows(build_features(category_series))
        total_rows = usable_rows(build_features(monthly_total_series(category_series)))
        cat_months, cat_pred = self._backtest(cat_rows)
        total_months, total_pred = self._backtest(total_rows)
        if cat_months != total_months:
            raise ValueError("Category and total backtests cover different months")

        category_level = {}
        for kind in MODEL_TYPES:
            m = regression_metrics(cat_pred["amount"], cat_pred[kind].to_numpy())
            m["per_category"] = {
                c: {k: v for k, v in regression_metrics(g["amount"], g[kind].to_numpy()).items() if k != "r2"}
                for c, g in cat_pred.groupby("category")
            }
            category_level[kind] = m

        # Sum-of-categories totals, compared against the same user-months as the direct totals.
        summed = (cat_pred.assign(**{k: np.maximum(cat_pred[k], 0) for k in MODEL_TYPES})
                  .groupby(["user_id", "period"])[list(MODEL_TYPES)].sum().reset_index())
        joined = total_pred.merge(summed, on=["user_id", "period"], suffixes=("", "_sum"))
        total_level = {f"direct:{k}": regression_metrics(joined["amount"], joined[k].to_numpy()) for k in MODEL_TYPES}
        total_level |= {f"sum_of_categories:{k}": regression_metrics(joined["amount"], joined[f"{k}_sum"].to_numpy())
                        for k in MODEL_TYPES}

        return {
            "test_months": [str(p) for p in cat_months],
            "category_rows": {"total_usable": len(cat_rows), "tested": len(cat_pred)},
            "total_rows": {"total_usable": len(total_rows), "tested": len(joined)},
            "category_level": category_level,
            "total_level": total_level,
        }

    # --- training ---------------------------------------------------------------------------

    def train(self, category_series: pd.DataFrame) -> dict[str, Any]:
        """Backtest all candidates, select by MAE, refit the selected models on all usable rows."""
        ev = self.evaluate(category_series)
        cat_kind = min(MODEL_TYPES, key=lambda k: ev["category_level"][k]["mae"])
        total_candidates = [f"direct:{k}" for k in MODEL_TYPES] + [f"sum_of_categories:{cat_kind}"]
        best_total = min(total_candidates, key=lambda c: ev["total_level"][c]["mae"])

        cat_rows = usable_rows(build_features(category_series))
        self.category_model_type = cat_kind
        self.category_model = make_model(cat_kind, self.config).fit(cat_rows[INPUT_COLUMNS], cat_rows["amount"])
        if best_total.startswith("direct:"):
            kind = best_total.removeprefix("direct:")
            total_rows = usable_rows(build_features(monthly_total_series(category_series)))
            self.total_method = best_total
            self.total_model = make_model(kind, self.config).fit(total_rows[INPUT_COLUMNS], total_rows["amount"])
        else:
            self.total_method, self.total_model = "sum_of_categories", None
        self.evaluation = ev | {"selected": {"category_model": cat_kind, "total_method": best_total,
                                             "selection_metric": "mae"}}
        return self.evaluation

    # --- inference --------------------------------------------------------------------------

    def predict(self, category_series: pd.DataFrame, target: pd.Period, min_history: int | None = None) -> Forecast:
        """Forecast month `target` for ONE user from their series (months before `target` only).

        Raises InsufficientHistoryError unless the `min_history` (default: config) months right
        before `target` were all logged."""
        if self.category_model is None:
            raise RuntimeError("BudgetPredictor is not trained")
        history = category_series[category_series["period"] < target]
        if history["user_id"].nunique() > 1:
            raise ValueError("predict() takes one user's series; never mix users")

        logged = set(history.loc[history["amount"].notna(), "period"])
        need = max(min_history or self.config.min_history_months, MIN_LAGS)
        window = pd.period_range(target - need, target - 1, freq="M")
        if not all(p in logged for p in window):
            recent = sum(1 for p in window if p in logged)
            raise InsufficientHistoryError(len(logged), need,
                                           f"Need transactions in each of the {need} months before "
                                           f"{target}; found {recent} of {need}")

        if history.empty or history["amount"].fillna(0).sum() <= 0:
            raise InsufficientHistoryError(len(logged), need, "No expenses to forecast from")

        clipped: list[str] = []
        categories = {}
        for cat, value in self._predict_target(self.category_model, history, target).items():
            if value < 0:
                clipped.append(cat)
            categories[cat] = max(float(value), 0.0)

        if self.total_method == "sum_of_categories":
            total = sum(categories.values())
        else:
            raw_total = self._predict_target(self.total_model, monthly_total_series(history), target)
            total_value = float(next(iter(raw_total.values())))
            if total_value < 0:
                clipped.append("Total")
            total = max(total_value, 0.0)
        return Forecast(target, categories, total, len(logged), clipped)

    @staticmethod
    def _predict_target(model: Any, history: pd.DataFrame, target: pd.Period) -> dict[str, float]:
        """Append an empty row for `target` to each series, build features the same way as in
        training, and predict that row."""
        rows = target_features(history, target)
        return dict(zip(rows["category"], model.predict(rows[INPUT_COLUMNS])))

    def use_single_thread(self) -> None:
        """Serving setting (Phase 8): predict with n_jobs=1. Training uses all cores, but for a
        handful of rows per request the per-call thread pool costs more than it saves (measured
        42 -> 16 ms median) and oversubscribes the CPU under concurrent requests. Fitted trees and
        the artifact are unchanged; outputs differ only by float summation order (<1e-11)."""
        for model in (self.category_model, self.total_model):
            regressor = getattr(model, "named_steps", {}).get("regressor")
            if regressor is not None and "n_jobs" in regressor.get_params():
                regressor.set_params(n_jobs=1)

    def save(self, path: Path) -> Path:
        return save_model(self, path)

    @classmethod
    def load(cls, path: Path) -> Self:
        return load_model(path, cls)

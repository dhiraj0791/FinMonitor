"""One Random Forest per expense category; the total is the sum of the category predictions.

Same features and API as BudgetPredictor (it is a subclass): only how the models are organised differs.
It trains from as little as TWO months of data: where the history is too short for a feature (a lag or
rolling average), that feature is simply missing (NaN), which Random Forests handle natively. With a
couple of months the model can learn little more than the level of those months, so early predictions
are close to their average; they improve as months accumulate. Categories are trained in parallel (joblib) and predicted in parallel (threads).
A category that appears in the history but had too little data to train a model falls back to its
own average, so it is never silently left out of the total.
"""

from concurrent.futures import ThreadPoolExecutor
from typing import Any, Self

import pandas as pd
from sklearn.ensemble import RandomForestRegressor

from app.ml.preprocessing.dataset_split import rolling_origin_splits
from app.ml.prediction.budget_predictor import BudgetPredictor, Forecast, InsufficientHistoryError, regression_metrics
import numpy as np

from app.ml.preprocessing.feature_engineering import FEATURES, build_features, usable_rows

KIND = "random_forest_per_category"
MIN_MONTHS = 2   # fewest logged months a model is trained from (one month has no pattern to learn)


class PerCategoryPredictor(BudgetPredictor):
    """one Random Forest per category, trained and run in parallel; total = sum of the categories"""

    def _fit_one(self, rows: pd.DataFrame) -> RandomForestRegressor:
        c = self.config
        return RandomForestRegressor(n_estimators=c.rf_n_estimators, min_samples_leaf=c.rf_min_samples_leaf,
                                     random_state=c.random_state, n_jobs=1).fit(rows[FEATURES], rows["amount"])

    def _fit_all(self, rows: pd.DataFrame) -> dict[str, RandomForestRegressor]:
        groups = list(rows.groupby("category"))
        with ThreadPoolExecutor(max_workers=max(1, len(groups))) as pool:   # threads: safe inside a web server
            models = list(pool.map(lambda g: self._fit_one(g[1]), groups))
        return {c: m for (c, _), m in zip(groups, models)}

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.category_model_type, self.total_method = KIND, "sum_of_categories"

    def fit(self, category_series: pd.DataFrame) -> Self:
        """Train on one user's own series, no backtest. Every logged month is a training row; features
        the history is too short for stay missing."""
        rows = build_features(category_series).dropna(subset=["amount"])
        # Fewer than MIN_MONTHS logged months: no model; predict() reports it as InsufficientHistoryError.
        self.category_model = self._fit_all(rows) if rows["period"].nunique() >= MIN_MONTHS else {}
        return self

    @staticmethod
    def _one(models: dict[str, Any], train: pd.DataFrame, category: str, features: dict) -> float:
        if category in models:
            return max(float(models[category].predict(pd.DataFrame([features]))[0]), 0.0)
        return float(train.loc[train["category"] == category, "amount"].mean())

    def train(self, category_series: pd.DataFrame) -> dict[str, Any]:
        """Backtest (rolling-origin, same folds as the pooled model), then refit on all usable rows."""
        rows = usable_rows(build_features(category_series))
        parts, months = [], []
        for train, test in rolling_origin_splits(rows, "period", self.config.backtest_folds):
            models = self._fit_all(train)
            out = test[["user_id", "category", "period", "amount"]].copy()
            out["pred"] = [self._one(models, train, c, r) for c, r in zip(test["category"], test[FEATURES].to_dict("records"))]
            parts.append(out)
            months.append(str(test["period"].iloc[0]))
        pred = pd.concat(parts, ignore_index=True)
        totals = pred.groupby(["user_id", "period"])[["amount", "pred"]].sum()

        self.category_model_type, self.total_method, self.total_model = KIND, "sum_of_categories", None
        self.category_model = self._fit_all(rows)
        self.evaluation = {
            "test_months": months,
            "category_rows": {"total_usable": len(rows), "tested": len(pred)},
            "total_rows": {"total_usable": len(totals), "tested": len(totals)},
            "category_level": {KIND: regression_metrics(pred["amount"], pred["pred"].to_numpy())},
            "total_level": {"sum_of_categories": regression_metrics(totals["amount"], totals["pred"].to_numpy())},
            "selected": {"category_model": KIND, "total_method": "sum_of_categories", "selection_metric": "mae"},
        }
        return self.evaluation

    def predict(self, category_series: pd.DataFrame, target: pd.Period, min_history: int | None = None) -> Forecast:
        """One logged month right before `target` is enough (more can be required via `min_history`). With fewer than
        MIN_MONTHS months there is no trained model, so every category is predicted as its average.
        Categories the trained models cannot cover (always the case below 4 months of data) are
        predicted as their average over the logged months."""
        history = category_series[category_series["period"] < target]
        if history["user_id"].nunique() > 1:
            raise ValueError("predict() takes one user's series; never mix users")
        logged = set(history.loc[history["amount"].notna(), "period"])
        need = max(min_history or 1, 1)
        window = pd.period_range(target - need, target - 1, freq="M")
        if not all(p in logged for p in window):
            recent = sum(1 for p in window if p in logged)
            raise InsufficientHistoryError(len(logged), need,
                                           f"Need transactions in each of the {need} months before "
                                           f"{target}; found {recent} of {need}")
        if history["amount"].fillna(0).sum() <= 0:
            raise InsufficientHistoryError(len(logged), need, "No expenses to predict from")
        clipped, categories = [], {}
        for cat, value in self._predict_target(self.category_model or {}, history, target).items():
            if value < 0:
                clipped.append(cat)
            categories[cat] = max(float(value), 0.0)
        return Forecast(target, categories, sum(categories.values()), len(logged), clipped)

    def _predict_target(self, models: dict[str, Any], history: pd.DataFrame, target: pd.Period) -> dict[str, float]:
        history = history[history["period"] < target]
        blank = history.drop_duplicates(["user_id", "category"])[["user_id", "category"]].assign(
            period=target, amount=np.nan, transaction_count=np.nan)
        features = build_features(pd.concat([history, blank], ignore_index=True))
        rows = features[features["period"] == target].reset_index(drop=True)
        fallback = history.dropna(subset=["amount"]).groupby("category")["amount"].mean()

        def one(i: int) -> tuple[str, float]:
            row = rows.iloc[[i]]
            c = row["category"].iloc[0]
            return c, float(models[c].predict(row[FEATURES])[0]) if c in models else float(fallback.get(c, 0.0))

        with ThreadPoolExecutor(max_workers=max(1, len(rows))) as pool:
            out = dict(pool.map(one, range(len(rows))))
        for c, mean in fallback.items():          # a category without enough lags yet still counts, at its average
            out.setdefault(c, float(mean))
        return out

    def use_single_thread(self) -> None:
        pass  # each per-category forest already predicts with n_jobs=1; parallelism is across categories

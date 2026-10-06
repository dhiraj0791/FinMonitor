"""Real application data for the budget predictor: stored forecasts vs what actually happened.

Offline tooling only (export + evaluation CLIs). Nothing here trains or activates a model.

Eligible forecast = a stored Phase 3 forecast where
  * the target month has fully ended (same completed-month rule as Phase 4),
  * it was generated before that month ended (Phase 3 forecasts the current month from
    COMPLETE earlier months only, so a forecast made on the 2nd uses no data from its month),
  * the user logged at least one transaction that month (an unlogged month is unknown).

Per row: user, level, category, month, the stored prediction + its model version, the actual
(the target), and the historical features rebuilt ONLY from transactions dated before the
target month. The actual is never an input feature.
"""

from datetime import date, datetime, timezone
from typing import Any

import numpy as np
import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.ml.prediction.budget_predictor import BudgetPredictor, InsufficientHistoryError
from app.ml.preprocessing.feature_engineering import (
    FEATURES, TOTAL, monthly_category_series, monthly_total_series, target_features,
)
from app.models import Prediction, Transaction
from app.utils.periods import month_bounds, month_status

MIN_REAL_FORECASTS = 30  # default of setting EVIDENCE_MIN_REAL_FORECASTS
INSUFFICIENT = "Insufficient completed real forecasts for a reliable estimate."


def load_tables(db: Session) -> tuple[pd.DataFrame, pd.DataFrame]:
    """All stored forecasts and all transactions (offline tooling reads every user)."""
    preds = pd.DataFrame(db.execute(select(
        Prediction.id, Prediction.user_id, Prediction.category, Prediction.prediction_year,
        Prediction.prediction_month, Prediction.predicted_amount, Prediction.model_name,
        Prediction.model_version, Prediction.created_at)).all(),
        columns=["id", "user_id", "category", "prediction_year", "prediction_month", "predicted_amount",
                 "model_name", "model_version", "created_at"])
    tx = pd.DataFrame([(u, d, float(a), t.value, c) for u, d, a, t, c in db.execute(select(
        Transaction.user_id, Transaction.date, Transaction.amount, Transaction.transaction_type,
        Transaction.category)).all()], columns=["user_id", "date", "amount", "transaction_type", "category"])
    return preds, tx


def _utc(ts: Any) -> datetime:
    ts = pd.Timestamp(ts).to_pydatetime()
    return ts if ts.tzinfo else ts.replace(tzinfo=timezone.utc)  # SQLite returns naive UTC


def eligible_forecasts(preds: pd.DataFrame, tx: pd.DataFrame, today: date) -> pd.DataFrame:
    """Stored forecasts joined with actual spending and pre-target-month features."""
    tx = tx.assign(date=pd.to_datetime(tx["date"]))
    tx = tx[tx["date"].dt.date <= today]
    rows = []
    for user_id, user_preds in preds.groupby("user_id"):
        utx = tx[tx["user_id"] == user_id]
        if utx.empty:
            continue
        logged = set(utx["date"].dt.to_period("M"))
        series = monthly_category_series(utx)
        for (year, month), group in user_preds.groupby(["prediction_year", "prediction_month"]):
            target = pd.Period(year=int(year), month=int(month), freq="M")
            month_end = month_bounds(int(year), int(month))[1]
            if month_status(int(year), int(month), today) != "complete" or target not in logged:
                continue
            actual = series[series["period"] == target].set_index("category")["amount"].fillna(0)
            history = monthly_category_series(utx[utx["date"] < target.start_time], end_period=target - 1)
            cat_feats = target_features(history, target).set_index("category") if not history.empty else pd.DataFrame()
            tot_feats = (target_features(monthly_total_series(history), target).set_index("category")
                         if not history.empty else pd.DataFrame())
            for p in group.itertuples():
                if _utc(p.created_at) >= datetime(month_end.year, month_end.month, month_end.day, tzinfo=timezone.utc):
                    continue  # generated after the month ended: not a genuine forecast
                is_total = p.category == TOTAL
                act = float(actual.sum()) if is_total else float(actual.get(p.category, 0.0))
                feats = tot_feats if is_total else cat_feats
                key = TOTAL if is_total else p.category
                fvals = feats.loc[key, FEATURES].to_dict() if key in feats.index else {f: np.nan for f in FEATURES}
                rows.append({
                    "prediction_id": p.id, "user_id": user_id, "level": "total" if is_total else "category",
                    "category": p.category, "period": target, "year": int(year), "month": int(month),
                    "predicted_amount": float(p.predicted_amount), "actual_amount": act,
                    "error": act - float(p.predicted_amount), "model_name": p.model_name,
                    "model_version": p.model_version, "created_at": _utc(p.created_at).isoformat(), **fvals,
                })
    return pd.DataFrame(rows)


def real_metrics(df: pd.DataFrame, by: list[str]) -> list[dict[str, Any]]:
    """MAE / RMSE / bias per group. Groups below MIN_REAL_FORECASTS are flagged, not hidden."""
    if df.empty:
        return []
    out = []
    for key, g in df.groupby(by):
        err = g["error"].astype(float)
        out.append({**dict(zip(by, key if isinstance(key, tuple) else (key,))), "n": len(g),
                    "mae": round(float(err.abs().mean()), 2), "rmse": round(float(np.sqrt((err ** 2).mean())), 2),
                    "bias": round(float(err.mean()), 2),
                    "mape": round(float((g.loc[g["actual_amount"] > 0, "error"].abs() / g.loc[g["actual_amount"] > 0, "actual_amount"]).mean() * 100), 2)
                    if "actual_amount" in g and (g["actual_amount"] > 0).any() else None,
                    "meaningful": len(g) >= get_settings().EVIDENCE_MIN_REAL_FORECASTS})
    return out


def replay(predictor: BudgetPredictor, tx: pd.DataFrame, eligible: pd.DataFrame) -> pd.DataFrame:
    """Re-forecast the eligible (user, month) rows with `predictor`, using only transactions dated
    before each target month. Lets any versions be compared on exactly the same real rows."""
    tx = tx.assign(date=pd.to_datetime(tx["date"]))
    out = []
    for (user_id, period), g in eligible.groupby(["user_id", "period"]):
        utx = tx[(tx["user_id"] == user_id) & (tx["date"] < period.start_time)]
        history = monthly_category_series(utx, end_period=period - 1) if not utx.empty else utx
        try:
            f = predictor.predict(history, period)
        except InsufficientHistoryError:
            continue
        for r in g.itertuples():
            pred = f.total if r.category == TOTAL else f.categories.get(r.category)
            if pred is not None:
                out.append({"prediction_id": r.prediction_id, "level": r.level, "category": r.category,
                            "period": period, "actual_amount": r.actual_amount, "replayed": pred,
                            "error": r.actual_amount - pred, "model_version": predictor.version})
    return pd.DataFrame(out)


def export_frame(eligible: pd.DataFrame) -> pd.DataFrame:
    """Shareable training/evaluation table: user ids replaced by u1, u2, ... (no ids, no emails)."""
    if eligible.empty:
        return eligible
    keys = {u: f"u{i}" for i, u in enumerate(sorted(eligible["user_id"].unique()), start=1)}
    out = eligible.assign(user_key=eligible["user_id"].map(keys), period=eligible["period"].astype(str))
    return out.drop(columns=["user_id"])[["user_key", "prediction_id", "level", "category", "period", "year", "month",
                                          *FEATURES, "predicted_amount", "actual_amount", "error",
                                          "model_name", "model_version", "created_at"]]

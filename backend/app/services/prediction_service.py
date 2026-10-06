"""Spending predictions for the logged-in user, from a model trained on that user's own transactions
(see user_model_service: trained in the background whenever their data changes; nothing pre-trained).

Target month = the current calendar month, forecast from COMPLETE months only (transactions
dated before the 1st of this month). The in-progress month is never used as input.
"""

import logging
from datetime import date
from decimal import Decimal

import pandas as pd
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import utcnow
from app.core.errors import ServiceUnavailableError
from app.ml.prediction.budget_predictor import InsufficientHistoryError
from app.ml.prediction.per_category_predictor import PerCategoryPredictor
from app.ml.preprocessing.feature_engineering import TOTAL, monthly_category_series
from app.models import Prediction
from app.repositories import prediction_repository, transaction_repository
from app.schemas.prediction import PredictionGenerateResponse
from app.services import user_model_service

log = logging.getLogger(__name__)

_predictor: PerCategoryPredictor | None = None
UNAVAILABLE = "Budget predictions are unavailable right now."
MIN_TRAINING_MONTHS = 2      # a model trains from two logged months; with one month the average is used


def load_predictor(_artifacts_dir: object = None) -> PerCategoryPredictor:
    """There is no pre-trained model to load. This only creates the (untrained) engine whose settings
    every request copies. The argument is ignored; it is kept so existing callers keep working."""
    global _predictor
    _predictor = user_model_service.new_model()
    return _predictor


def current_predictor() -> PerCategoryPredictor | None:
    return _predictor


def list_(db: Session, user_id: int, month: int | None, year: int | None, category: str | None,
          limit: int = 500, offset: int = 0) -> list[Prediction]:
    return prediction_repository.list_for_user(db, user_id, month, year, category, limit=limit, offset=offset)


def user_category_series(db: Session, user_id: int, target: pd.Period) -> pd.DataFrame:
    """This user's monthly expense series up to the month before `target`. Only this user's
    transactions are ever read, so other users' data can't reach their forecast."""
    # Monthly sums from SQL (one row per month/type/category) rather than every transaction;
    # monthly_category_series applies exactly the same rules to both (see its docstring).
    rows = transaction_repository.monthly_history_before(db, user_id, target.start_time.date())
    df = pd.DataFrame(rows, columns=["year", "month", "transaction_type", "category", "amount", "n"])
    df = df.assign(date=pd.to_datetime(pd.DataFrame({"year": df["year"], "month": df["month"], "day": 1})),
                   user_id=user_id)
    return monthly_category_series(df, end_period=target - 1)


def _logged_months(series: pd.DataFrame) -> int:
    return int(series.loc[series["amount"].notna(), "period"].nunique())


def _money(x: float) -> Decimal:
    return Decimal(str(round(x, 2)))


def generate(db: Session, user_id: int, today: date | None = None) -> PredictionGenerateResponse:
    predictor = _predictor
    if predictor is None:
        raise ServiceUnavailableError(UNAVAILABLE)
    target = pd.Period(today or date.today(), freq="M")
    need = get_settings().PREDICTION_MIN_HISTORY_MONTHS
    series = user_category_series(db, user_id, target)
    base = dict(prediction_month=target.month, prediction_year=target.year, min_history_months=need)

    try:
        if user_model_service.background():
            model = user_model_service.load(user_id)
            if model is None and _logged_months(series) < MIN_TRAINING_MONTHS:
                model = user_model_service.new_model()     # too little data to train: average of the months logged
            if model is None:
                # No saved model yet: if the history is enough, train in the background and say so.
                predictor.predict(series, target, min_history=need)    # raises InsufficientHistoryError if too little
                user_model_service.schedule_training(user_id)
                return PredictionGenerateResponse(
                    status="training", predictions=[], history_months=_logged_months(series),
                    message="Your prediction is being prepared from your data. Try again in a few seconds.",
                    **base)
            if model.category_model and user_model_service.is_stale(model):
                user_model_service.schedule_training(user_id)           # a month completed: refresh in the background
        else:   # inline (tests): train inside the request, nothing saved
            model = user_model_service.new_model().fit(series[series["period"] < target])
        forecast = model.predict(series, target, min_history=need)
    except InsufficientHistoryError as e:
        return PredictionGenerateResponse(
            status="insufficient_history", predictions=[], history_months=e.months_available,
            message=(f"Not enough historical data to generate a reliable prediction. Add transactions for "
                     f"{'the complete month' if need == 1 else f'at least {need} consecutive complete months'} "
                     f"right before {target.strftime('%B %Y')}."),
            **base,
        )
    except Exception:
        log.exception("Budget prediction failed for one user")  # no financial data in the log
        raise ServiceUnavailableError(UNAVAILABLE) from None

    if forecast.clipped_negative:
        # Expected to be rare; if this shows up often the model is unsuitable for these users.
        log.warning("Clipped %d negative forecast(s) to 0 (model %s)", len(forecast.clipped_negative),
                    predictor.version)

    def row(category: str, amount: float) -> Prediction:
        return Prediction(user_id=user_id, category=category, prediction_month=target.month,
                          prediction_year=target.year, predicted_amount=_money(amount),
                          model_name=predictor.name, model_version=predictor.version)

    by_size = sorted(forecast.categories.items(), key=lambda kv: kv[1], reverse=True)
    rows = prediction_repository.add_run(
        db, [row(c, a) for c, a in by_size] + [row(TOTAL, forecast.total)], created_at=utcnow())
    return PredictionGenerateResponse(
        status="completed",
        message=f"Prediction for {target.strftime('%B %Y')} from {forecast.history_months} months of history.",
        predictions=rows[:-1],
        total_predicted_amount=rows[-1].predicted_amount,
        model_name=predictor.name,
        model_version=predictor.version,
        model_type=predictor.category_model_type,
        total_method=predictor.total_method,
        history_months=forecast.history_months,
        **base,
    )


def model_info() -> dict:
    p = _predictor
    if p is None:
        raise ServiceUnavailableError(UNAVAILABLE)
    m = p.metadata
    ev = m.get("evaluation", {})
    sel = ev.get("selected", {})
    cat = ev.get("category_level", {}).get(sel.get("category_model", ""), {})
    total = ev.get("total_level", {}).get(sel.get("total_method", ""), {})
    return {
        "model_name": p.name, "model_version": p.version, "display_name": f"Budget Predictor {p.version}",
        "model_type": p.category_model_type, "total_method": p.total_method,
        "trained_at": m.get("training_timestamp"), "min_history_months": get_settings().PREDICTION_MIN_HISTORY_MONTHS,
        "inputs": "Your own complete past months only (no other users' data).",
        "offline_evaluation": {
            "data": "synthetic" if m.get("training_dataset", {}).get("synthetic") else "training data",
            "method": "rolling-origin backtest", "category_mae": cat.get("mae"), "total_mae": total.get("mae"),
            "note": "Measured on generated data during training. It is NOT your real forecast accuracy.",
        },
    }

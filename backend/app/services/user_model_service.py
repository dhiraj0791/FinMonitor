"""Per-user prediction models, trained from the user's OWN transactions in the background.

There is no pre-trained model: a user starts with none. Every time their transactions change (manual
add/edit/delete or a CSV import) a training run is scheduled on a background thread; it reads that
user's data, trains one Random Forest per category and saves the result under USER_MODELS_DIR. A
prediction then just loads the saved model. Runs for the same user never overlap: a change that
arrives during a run marks it dirty and the run repeats once it finishes.

Settings: PREDICTION_TRAINING = "background" (production) or "inline" (tests: no cache, the model is
trained inside the prediction request).
"""

import logging
import os
import threading
from datetime import date
from pathlib import Path

import joblib
import pandas as pd

from app.core import database
from app.core.config import get_settings
from app.ml.prediction.budget_predictor import PredictorConfig
from app.ml.prediction.per_category_predictor import PerCategoryPredictor

log = logging.getLogger(__name__)

CONFIG = PredictorConfig(rf_n_estimators=100, rf_min_samples_leaf=1)   # small data: fast, no leaf limit
_lock = threading.Lock()
_running: set[int] = set()
_dirty: set[int] = set()


def background() -> bool:
    return get_settings().PREDICTION_TRAINING == "background"


def model_path(user_id: int) -> Path:
    return Path(get_settings().USER_MODELS_DIR) / f"{user_id}.joblib"


def is_training(user_id: int) -> bool:
    with _lock:
        return user_id in _running


def new_model() -> PerCategoryPredictor:
    """An empty model (no categories learned yet): it can check history rules but knows nothing else."""
    model = PerCategoryPredictor(CONFIG, get_settings().BUDGET_PREDICTOR_VERSION)
    model.category_model = {}
    return model


def load(user_id: int) -> PerCategoryPredictor | None:
    """The user's saved model, or None (never trained, too little data, or unreadable)."""
    path = model_path(user_id)
    if not path.exists():
        return None
    try:
        model = joblib.load(path)   # pickle: only ever files this service wrote
        return model if isinstance(model, PerCategoryPredictor) else None
    except Exception:
        log.exception("Could not load a user prediction model")
        return None


def train_now(user_id: int) -> bool:
    """Train and save this user's model from their current data. False = too little data (no model)."""
    from app.services.prediction_service import user_category_series   # late import: it imports this module

    target = pd.Period(date.today(), freq="M")
    with database.SessionLocal() as db:
        series = user_category_series(db, user_id, target)
    model = new_model().fit(series[series["period"] < target])
    path = model_path(user_id)
    if not model.category_model:
        path.unlink(missing_ok=True)
        return False
    model.trained_through = str(target - 1)       # the last complete month the model has seen
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    joblib.dump(model, tmp)
    os.replace(tmp, path)                         # atomic: a reader never sees a half-written file
    return True


def is_stale(model: PerCategoryPredictor, today: date | None = None) -> bool:
    """A month has completed since this model was trained."""
    return getattr(model, "trained_through", None) != str(pd.Period(today or date.today(), freq="M") - 1)


def _train_safely(user_id: int) -> None:
    try:
        train_now(user_id)
    except Exception:
        log.exception("Training a user prediction model failed")   # no financial data in the log


def _worker(user_id: int) -> None:
    while True:
        _train_safely(user_id)
        with _lock:
            if user_id in _dirty:
                _dirty.discard(user_id)
                continue
            _running.discard(user_id)
            return


def schedule_training(user_id: int) -> None:
    """Call after the user's transactions changed. Returns immediately; training runs in the background."""
    if not background():
        return
    with _lock:
        if user_id in _running:
            _dirty.add(user_id)
            return
        _running.add(user_id)
    threading.Thread(target=_worker, args=(user_id,), daemon=True, name=f"train-user-{user_id}").start()

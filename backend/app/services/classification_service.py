"""Category suggestions from the trained expense classifier. Inference only; training is offline.

The model is loaded once (at startup) and kept in memory. `load_classifier()` swaps in a new
version without a restart. If no usable model exists, the rest of the app keeps working and
classification requests get a 503.
"""

import logging
from pathlib import Path

from app.core.config import get_settings
from app.core.errors import ServiceUnavailableError, UnprocessableError
from app.ml.classification.expense_classifier import ExpenseClassifier
from app.ml.models.registry import ARTIFACTS_DIR, load_configured
from app.ml.preprocessing.data_cleaner import MIN_DESCRIPTION_CHARS, normalize_description
from app.schemas.classification import CategoryProbability, ClassificationOut

log = logging.getLogger(__name__)

_classifier: ExpenseClassifier | None = None  # replaced atomically by load_classifier()

UNAVAILABLE = "Category suggestions are unavailable right now."


def load_classifier(artifacts_dir: Path = ARTIFACTS_DIR) -> ExpenseClassifier | None:
    """Load the configured classifier version into memory. Never raises: on any failure
    (missing, corrupted, incompatible artifact) suggestions are disabled and the error logged."""
    global _classifier
    _classifier = load_configured(ExpenseClassifier, get_settings().CLASSIFIER_VERSION, artifacts_dir)
    return _classifier


def current_classifier() -> ExpenseClassifier | None:
    return _classifier


def classify(description: str) -> ClassificationOut:
    clf = _classifier  # local reference: a concurrent reload can't swap it mid-request
    if clf is None:
        raise ServiceUnavailableError(UNAVAILABLE)
    if len(normalize_description(description)) < MIN_DESCRIPTION_CHARS:
        raise UnprocessableError("Description has too little text to suggest a category.")
    try:
        probs = clf.predict_proba([description])[0]
    except Exception:
        # The description itself is not logged: it is personal financial data.
        log.exception("Classifier inference failed")
        raise ServiceUnavailableError(UNAVAILABLE) from None

    ranked = sorted(probs.items(), key=lambda kv: kv[1], reverse=True)
    category, confidence = ranked[0]
    threshold = get_settings().CLASSIFIER_CONFIDENCE_THRESHOLD
    return ClassificationOut(
        category=category,
        confidence=round(confidence, 4),
        requires_confirmation=confidence < threshold,
        confidence_threshold=threshold,
        alternatives=[CategoryProbability(category=c, probability=round(p, 4)) for c, p in ranked[:3]],
        model_name=clf.name,
        model_version=clf.version,
    )

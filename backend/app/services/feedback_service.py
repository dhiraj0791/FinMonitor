"""Classification feedback: recording (users), review (reviewers), export and analytics.

Boundaries this module keeps:
  * feedback is UNTRUSTED: it is stored as `pending` and nothing here trains a model;
  * only `approved` feedback is ever exported for training;
  * identity, the original prediction, confidence and model version come from server state.
"""

import logging
import re
from collections import Counter, defaultdict

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.database import utcnow
from app.core.errors import ConflictError, ForbiddenError, NotFoundError, ServiceUnavailableError, UnprocessableError
from app.ml.classification.calibration import BINS, bin_label, calibration_report, in_bin
from app.models import ClassificationFeedback, User
from app.models.enums import Category, FeedbackStatus, FeedbackType, TransactionType
from app.repositories import feedback_repository as repo
from app.repositories import audit_repository, transaction_repository
from app.schemas.feedback import ConfidenceBin, FeedbackAnalyticsOut, FeedbackIn
from app.services import classification_service

log = logging.getLogger(__name__)

_LONG_NUMBER = re.compile(r"\b\d{4,}\b")


def redact(description: str) -> str:
    """Mask standalone 4+ digit numbers (account, card, UPI reference numbers). This is the same
    rule normalize_description uses to discard them, so the model sees identical input."""
    return _LONG_NUMBER.sub("####", description)


# --- Recording (any logged-in user, own transactions only) -----------------------------------

def record(db: Session, user: User, data: FeedbackIn) -> ClassificationFeedback:
    txn = transaction_repository.get(db, user.id, data.transaction_id)
    if not txn:  # another user's transaction looks exactly like a missing one
        raise NotFoundError("Transaction not found")
    if data.final_category != txn.category:
        raise UnprocessableError("final_category must be the transaction's saved category")
    if txn.transaction_type == TransactionType.EXPENSE and data.final_category == Category.SALARY:
        raise UnprocessableError("Salary is an income category and can't label an expense")
    if repo.for_transaction(db, txn.id):
        raise ConflictError("Feedback for this transaction was already recorded")

    # Re-run the serving model on the saved text instead of trusting what the browser says the
    # suggestion was. Same model + same text gives the same suggestion the user saw.
    clf = classification_service.current_classifier()
    predicted = confidence = None
    if clf is not None:
        result = clf.predict([txn.description])[0]
        predicted, confidence = result.category, round(result.confidence, 4)
    if data.feedback_type in (FeedbackType.ACCEPTED, FeedbackType.OVERRIDDEN):
        if clf is None:
            raise ServiceUnavailableError("The classifier is unavailable, so the suggestion can't be verified")
        if (predicted == data.final_category) != (data.feedback_type == FeedbackType.ACCEPTED):
            raise UnprocessableError(f"feedback_type '{data.feedback_type}' contradicts the model's suggestion")

    fb = ClassificationFeedback(
        user_id=user.id, transaction_id=txn.id, description=redact(txn.description),
        predicted_category=predicted, final_category=data.final_category, confidence=confidence,
        feedback_type=data.feedback_type, model_name=clf.name if clf else None,
        model_version=clf.version if clf else None, status=FeedbackStatus.PENDING,
    )
    try:
        return repo.save(db, fb)
    except IntegrityError:  # a concurrent duplicate raced past the check above
        db.rollback()
        raise ConflictError("Feedback for this transaction was already recorded") from None


def list_own(db: Session, user: User, status: str | None, limit: int = 100, offset: int = 0) -> list[ClassificationFeedback]:
    return repo.list_for_user(db, user.id, status, limit, offset)


# --- Review (reviewers only; enforced by the API dependency) ---------------------------------

def queue(db: Session, status: str | None, limit: int, offset: int) -> list[ClassificationFeedback]:
    return repo.list_all(db, status, limit, offset)


def review(db: Session, reviewer: User, feedback_id: int, decision: str, note: str | None) -> ClassificationFeedback:
    actor, target = f"user:{reviewer.id}", f"feedback:{feedback_id}"
    fb = repo.get(db, feedback_id)
    if not fb:
        raise NotFoundError("Feedback not found")
    if fb.user_id == reviewer.id:
        audit_repository.add(db, actor, "feedback.review", target, "denied", "own feedback")
        raise ForbiddenError("Reviewers can't review their own feedback")
    if not repo.decide_if_pending(db, feedback_id, decision, reviewer.id, note, utcnow()):
        db.rollback()
        db.refresh(fb)
        raise ConflictError(f"Feedback was already {fb.status}")
    # The decision and its audit event are committed together: either both exist or neither.
    audit_repository.add(db, actor, "feedback.review", target, decision, commit=False)
    db.commit()
    db.refresh(fb)
    log.info("Feedback %s %s by reviewer %s", fb.id, decision, reviewer.id)  # ids only, no content
    return fb


# --- Export (offline tooling) ----------------------------------------------------------------

def approved_rows(db: Session) -> list[dict]:
    """Training rows from APPROVED feedback only. Pending and rejected never leave the database."""
    return [{
        "description": fb.description, "category": fb.final_category, "feedback_type": fb.feedback_type,
        "source_model": fb.model_name or "", "source_version": fb.model_version or "",
        "provenance": "real_reviewed", "feedback_id": fb.id,
    } for fb in sorted(repo.all_rows(db), key=lambda f: f.id) if fb.status == FeedbackStatus.APPROVED]


# --- Analytics ---------------------------------------------------------------------------------

def _rate(over: int, total: int) -> float | None:
    return round(over / total, 4) if total else None


def _mean(values: list[float]) -> float | None:
    return round(sum(values) / len(values), 4) if values else None


def analytics(db: Session) -> FeedbackAnalyticsOut:
    rows = repo.all_rows(db)
    accepted = [f for f in rows if f.feedback_type == FeedbackType.ACCEPTED]
    overridden = [f for f in rows if f.feedback_type == FeedbackType.OVERRIDDEN]
    suggested = accepted + overridden

    by_version: dict[str, dict] = defaultdict(lambda: {"accepted": 0, "overridden": 0})
    for f in suggested:
        by_version[f.model_version or "unknown"][f.feedback_type] += 1
    for v in by_version.values():
        v["override_rate"] = _rate(v["overridden"], v["accepted"] + v["overridden"])

    bins = []
    for lo, hi in BINS:
        a = sum(1 for f in accepted if f.confidence is not None and in_bin(f.confidence, lo, hi))
        o = sum(1 for f in overridden if f.confidence is not None and in_bin(f.confidence, lo, hi))
        bins.append(ConfidenceBin(bin=bin_label(lo, hi), accepted=a, overridden=o, override_rate=_rate(o, a + o)))

    # Calibration uses reviewer-approved labels: "correct" = the approved category equals the prediction.
    labelled = [f for f in rows if f.status == FeedbackStatus.APPROVED and f.confidence is not None
                and f.predicted_category is not None]
    calibration = calibration_report([f.confidence for f in labelled],
                                     [f.predicted_category == f.final_category for f in labelled])

    return FeedbackAnalyticsOut(
        total_feedback=len(rows), with_suggestion=len(suggested), accepted=len(accepted),
        overridden=len(overridden), manual=sum(1 for f in rows if f.feedback_type == FeedbackType.MANUAL),
        override_rate=_rate(len(overridden), len(suggested)),
        average_confidence_accepted=_mean([f.confidence for f in accepted if f.confidence is not None]),
        average_confidence_overridden=_mean([f.confidence for f in overridden if f.confidence is not None]),
        overrides_by_predicted_category=dict(Counter(f.predicted_category for f in overridden if f.predicted_category)),
        overrides_by_model_version=dict(by_version),
        by_status=dict(Counter(f.status for f in rows)),
        confidence_bins=bins,
        calibration=calibration,
    )

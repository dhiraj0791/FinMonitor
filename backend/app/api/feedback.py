from typing import Literal

from fastapi import APIRouter, Query, status

from app.api.deps import DB, CurrentUser, Reviewer
from app.core.rate_limit import enforce
from app.schemas.feedback import FeedbackAnalyticsOut, FeedbackIn, FeedbackOut, ReviewedFeedbackOut, ReviewIn
from app.services import feedback_service as svc
from app.services import evidence_service, model_status_service

StatusFilter = Literal["pending", "approved", "rejected"]

router = APIRouter(tags=["classification feedback"])


@router.post("/api/classification-feedback", response_model=FeedbackOut, status_code=status.HTTP_201_CREATED)
def create(data: FeedbackIn, db: DB, user: CurrentUser):
    """Record the user's decision on a suggestion for one of THEIR transactions. Stored as
    pending; never used for training until a reviewer approves it. Never retrains anything."""
    enforce("feedback", str(user.id), "RATE_LIMIT_FEEDBACK_PER_MINUTE")
    return svc.record(db, user, data)


@router.get("/api/classification-feedback", response_model=list[FeedbackOut])
def list_own(db: DB, user: CurrentUser, status: StatusFilter | None = None,
             limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0)):
    return svc.list_own(db, user, status, limit, offset)


# --- Reviewer-only ---------------------------------------------------------------------------

@router.get("/api/review/classification-feedback", response_model=list[ReviewedFeedbackOut])
def review_queue(
    db: DB, _: Reviewer, status: StatusFilter | None = "pending",
    limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0),
):
    return svc.queue(db, status, limit, offset)


@router.post("/api/review/classification-feedback/{feedback_id}", response_model=ReviewedFeedbackOut)
def review(feedback_id: int, data: ReviewIn, db: DB, reviewer: Reviewer):
    """Approve or reject pending feedback. Audited (who, when, note); reviewers can't review
    their own feedback; a decision can't be changed afterwards."""
    enforce("review", str(reviewer.id), "RATE_LIMIT_REVIEW_PER_MINUTE")
    return svc.review(db, reviewer, feedback_id, data.decision, data.note)


@router.get("/api/review/feedback-analytics", response_model=FeedbackAnalyticsOut)
def analytics(db: DB, _: Reviewer):
    return svc.analytics(db)


@router.get("/api/review/evidence")
def evidence(db: DB, _: Reviewer):
    """Internal real-data readiness and evidence (aggregated, read-only). Supports a human
    decision; never activates anything."""
    return evidence_service.readiness(db)


@router.get("/api/review/models")
def models(_: Reviewer):
    """Read-only: production vs candidate versions. There is deliberately no activation endpoint."""
    return model_status_service.status()

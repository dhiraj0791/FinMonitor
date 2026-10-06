from fastapi import APIRouter, Query

from app.api.deps import DB, CurrentUser
from app.core.rate_limit import enforce
from app.ml.preprocessing.feature_engineering import ForecastCategory
from app.schemas.monitoring import EvaluationSummaryOut, ForecastEvaluationOut
from app.schemas.prediction import PredictionGenerateResponse, PredictionOut
from app.services import forecast_evaluation_service as evaluation_service
from app.services import prediction_service as svc

router = APIRouter(prefix="/api/predictions", tags=["predictions"])


@router.get("", response_model=list[PredictionOut])
def list_(
    db: DB,
    user: CurrentUser,
    month: int | None = Query(None, ge=1, le=12),
    year: int | None = Query(None, ge=2000, le=2100),
    category: str | None = Query(None, max_length=50, description='A category, or "Total"'),
    limit: int = Query(500, ge=1, le=500), offset: int = Query(0, ge=0),
):
    """Stored forecasts, newest run first. Rows of one run share created_at."""
    return svc.list_(db, user.id, month, year, category, limit, offset)


VersionQuery = Query(None, pattern=r"^\d+\.\d+\.\d+$", description="e.g. 1.0.0")


@router.get("/evaluation", response_model=ForecastEvaluationOut)
def evaluation(
    db: DB,
    user: CurrentUser,
    month: int | None = Query(None, ge=1, le=12),
    year: int | None = Query(None, ge=2000, le=2100),
    category: ForecastCategory | None = None,
    model_version: str | None = VersionQuery,
    limit: int = Query(500, ge=1, le=500), offset: int = Query(0, ge=0),
):
    """Each stored forecast vs actual spending. Months that aren't over yet are "pending" with
    no actual; completed months with no transactions at all are "no_data"."""
    return evaluation_service.evaluate(db, user.id, month, year, category, model_version, limit=limit, offset=offset)


@router.get("/evaluation/summary", response_model=EvaluationSummaryOut)
def evaluation_summary(db: DB, user: CurrentUser, model_version: str | None = VersionQuery):
    """MAE / RMSE / bias of this user's stored forecasts over completed months."""
    return evaluation_service.summary(db, user.id, model_version)


@router.get("/model")
def model_info(_: CurrentUser):
    """What produces forecasts (explainability). The offline test result is labelled SYNTHETIC
    and is not the user's real accuracy (see /evaluation/summary for that)."""
    return svc.model_info()


@router.post("/generate", response_model=PredictionGenerateResponse)
def generate(db: DB, user: CurrentUser):
    """Forecast this month's spending from the user's complete past months and store it.
    200 with status "insufficient_history" when there isn't enough history; 503 if no model."""
    enforce("generate", str(user.id), "RATE_LIMIT_GENERATE_PER_MINUTE")
    return svc.generate(db, user.id)

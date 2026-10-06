"""Prediction persistence, scoped to user_id. Rows are only ever inserted, never updated, so
earlier forecasts stay available for prediction-vs-actual comparison."""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Prediction


def list_for_user(
    db: Session, user_id: int, month: int | None = None, year: int | None = None, category: str | None = None,
    model_version: str | None = None, limit: int | None = None, offset: int = 0,
) -> list[Prediction]:
    q = select(Prediction).where(Prediction.user_id == user_id)
    if model_version:
        q = q.where(Prediction.model_version == model_version)
    if month:
        q = q.where(Prediction.prediction_month == month)
    if year:
        q = q.where(Prediction.prediction_year == year)
    if category:
        q = q.where(Prediction.category == category)
    q = q.order_by(Prediction.created_at.desc(), Prediction.id)
    if limit is not None:  # API callers always pass a bounded limit; internal summaries read all
        q = q.limit(limit).offset(offset)
    return list(db.scalars(q))


def add_run(db: Session, rows: list[Prediction], created_at: datetime) -> list[Prediction]:
    """Insert one generation run. All rows share `created_at`, which identifies the run."""
    for row in rows:
        row.created_at = created_at
    db.add_all(rows)
    db.commit()
    for row in rows:
        db.refresh(row)
    return rows


def latest_run(db: Session, user_id: int, month: int, year: int) -> list[Prediction]:
    """Rows of the most recent generation run for one target month (empty if none)."""
    latest = db.scalar(
        select(Prediction.created_at)
        .where(Prediction.user_id == user_id, Prediction.prediction_month == month, Prediction.prediction_year == year)
        .order_by(Prediction.created_at.desc()).limit(1)
    )
    if latest is None:
        return []
    return list(db.scalars(select(Prediction).where(
        Prediction.user_id == user_id, Prediction.prediction_month == month, Prediction.prediction_year == year,
        Prediction.created_at == latest)))


def latest_runs_in_window(db: Session, user_id: int, first: tuple[int, int], last: tuple[int, int]) -> dict[tuple[int, int], list[Prediction]]:
    """{(year, month): rows of the latest generation run} for months first..last, in one query.
    Same result as calling latest_run for every month."""
    index = Prediction.prediction_year * 12 + Prediction.prediction_month
    rows = db.scalars(select(Prediction).where(
        Prediction.user_id == user_id, index >= first[0] * 12 + first[1], index <= last[0] * 12 + last[1]))
    latest: dict[tuple[int, int], datetime] = {}
    by_run: dict[tuple[tuple[int, int], datetime], list[Prediction]] = {}
    for p in rows:
        key = (p.prediction_year, p.prediction_month)
        by_run.setdefault((key, p.created_at), []).append(p)
        if key not in latest or p.created_at > latest[key]:
            latest[key] = p.created_at
    return {key: by_run[(key, created)] for key, created in latest.items()}

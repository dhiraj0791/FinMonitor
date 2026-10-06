from datetime import date

from fastapi import APIRouter, Query, Request, Response, status
from starlette.concurrency import run_in_threadpool

from app.api import csv_upload
from app.api.deps import DB, CurrentUser
from app.ml.preprocessing.feature_engineering import ExpenseCategory
from app.schemas.budget import BudgetIn, BudgetOut
from app.schemas.monitoring import BudgetStatusOut
from app.schemas.transaction_import import ImportFormatOut, ImportPreviewOut, ImportResultOut
from app.services import budget_monitoring_service as monitoring
from app.services import csv_import_service as csv_import
from app.services import budget_service as svc
from app.services import profile_service

router = APIRouter(prefix="/api/budgets", tags=["budgets"])


@router.post("", response_model=BudgetOut, status_code=status.HTTP_201_CREATED)
def create(data: BudgetIn, db: DB, user: CurrentUser):
    return svc.create(db, user.id, data)


@router.get("", response_model=list[BudgetOut])
def list_(
    db: DB,
    user: CurrentUser,
    month: int | None = Query(None, ge=1, le=12),
    year: int | None = Query(None, ge=2000, le=2100),
    limit: int = Query(500, ge=1, le=500), offset: int = Query(0, ge=0),
):
    return svc.list_(db, user.id, month, year, limit, offset)


@router.get("/status", response_model=BudgetStatusOut)
def status_(
    db: DB,
    user: CurrentUser,
    month: int | None = Query(None, ge=1, le=12, description="Defaults to the current month"),
    year: int | None = Query(None, ge=2000, le=2100, description="Defaults to the current year"),
    category: ExpenseCategory | None = None,
):
    """Actual spending vs budget per budgeted category, plus (separately) forecast vs budget.
    Declared before /{budget_id} so "status" isn't parsed as an id."""
    today = date.today()
    return monitoring.status(db, user.id, month or today.month, year or today.year, category)


# --- CSV import (same pipeline, limits and rate-limit counters as the transaction import) ----------------

@router.get("/import/format", response_model=ImportFormatOut)
def import_format(user: CurrentUser):
    """The budget CSV columns (generated from BudgetIn), limits and a template file."""
    return csv_import.format_info(csv_import.BUDGETS)


@router.post("/import/preview", response_model=ImportPreviewOut[BudgetIn])
async def import_preview(request: Request, db: DB, user: CurrentUser):
    """Validate a budget CSV (including clashes with existing budgets) without saving anything."""
    csv_upload.limit_preview(user.id)
    filename, content, _ = await csv_upload.read_upload(request)
    return await run_in_threadpool(csv_import.preview_budgets, db, user.id, filename, content)


@router.post("/import/confirm", response_model=ImportResultOut, status_code=status.HTTP_201_CREATED)
async def import_confirm(request: Request, db: DB, user: CurrentUser):
    """Import the same file again: re-validated here, then saved atomically (every budget or none)."""
    csv_upload.limit_confirm(user.id)
    filename, content, fields = await csv_upload.read_upload(request)
    expected = csv_upload.preview_hash(fields)
    imported = await run_in_threadpool(csv_import.confirm_budgets, db, user.id, content, expected)
    return ImportResultOut(import_id=None, imported=imported, filename=filename)


@router.get("/export")
def export(db: DB, user: CurrentUser):
    """Every budget of this user as a CSV file (the same columns the CSV import reads)."""
    return Response(profile_service.export_budgets(db, user.id), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="budgets.csv"'})


@router.get("/{budget_id}", response_model=BudgetOut)
def get(budget_id: int, db: DB, user: CurrentUser):
    return svc.get(db, user.id, budget_id)


@router.put("/{budget_id}", response_model=BudgetOut)
def update(budget_id: int, data: BudgetIn, db: DB, user: CurrentUser):
    return svc.update(db, user.id, budget_id, data)


@router.delete("/{budget_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(budget_id: int, db: DB, user: CurrentUser) -> None:
    svc.delete(db, user.id, budget_id)

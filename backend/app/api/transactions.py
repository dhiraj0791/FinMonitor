from typing import Annotated

from fastapi import APIRouter, Query, Request, Response, status
from starlette.concurrency import run_in_threadpool

from app.api import csv_upload
from app.api.deps import DB, CurrentUser
from app.core.rate_limit import enforce
from app.schemas.classification import ClassificationOut, ClassifyRequest
from app.schemas.transaction import TransactionFilters, TransactionIn, TransactionOut
from app.schemas.transaction_import import ImportFormatOut, ImportPreviewOut, ImportResultOut
from app.services import classification_service, csv_import_service as csv_import, profile_service, transaction_service as svc

router = APIRouter(prefix="/api/transactions", tags=["transactions"])


@router.post("", response_model=TransactionOut, status_code=status.HTTP_201_CREATED)
def create(data: TransactionIn, db: DB, user: CurrentUser):
    return svc.create(db, user.id, data)


@router.get("", response_model=list[TransactionOut])
def list_(filters: Annotated[TransactionFilters, Query()], db: DB, user: CurrentUser, response: Response):
    """One page of transactions (newest first). X-Total-Count = all rows matching the filters, for paging."""
    response.headers["X-Total-Count"] = str(svc.count(db, user.id, filters))
    return svc.list_(db, user.id, filters)


@router.post("/classify", response_model=ClassificationOut)
def classify(data: ClassifyRequest, user: CurrentUser):
    """Suggest a category for a description. A suggestion only: the client decides what to save.
    Needs a logged-in user (abuse protection) but no ownership data."""
    enforce("classify", str(user.id), "RATE_LIMIT_CLASSIFY_PER_MINUTE")
    return classification_service.classify(data.description)


# --- CSV import (two-segment paths never collide with /{transaction_id}) ------------------------------

@router.get("/import/format", response_model=ImportFormatOut)
def import_format(user: CurrentUser):
    """The CSV columns (generated from the manual-entry schema), limits and a template file."""
    return csv_import.format_info(csv_import.TRANSACTIONS)


@router.post("/import/preview", response_model=ImportPreviewOut[TransactionIn])
async def import_preview(request: Request, db: DB, user: CurrentUser):
    """Validate a CSV file without saving anything."""
    csv_upload.limit_preview(user.id)
    filename, content, _ = await csv_upload.read_upload(request)
    return await run_in_threadpool(csv_import.preview_transactions, db, user.id, filename, content)


@router.post("/import/confirm", response_model=ImportResultOut, status_code=status.HTTP_201_CREATED)
async def import_confirm(request: Request, db: DB, user: CurrentUser):
    """Import the same file again: it is re-validated here, then saved atomically (all rows or none)."""
    csv_upload.limit_confirm(user.id)
    filename, content, fields = await csv_upload.read_upload(request)
    expected = csv_upload.preview_hash(fields)
    record = await run_in_threadpool(csv_import.confirm_transactions, db, user.id, filename, content, expected)
    return ImportResultOut(import_id=record.id, imported=record.row_count, filename=record.filename)


@router.get("/export")
def export(db: DB, user: CurrentUser):
    """Every transaction of this user as a CSV file (the same columns the CSV import reads)."""
    return Response(profile_service.export_transactions(db, user.id), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="transactions.csv"'})


@router.get("/{transaction_id}", response_model=TransactionOut)
def get(transaction_id: int, db: DB, user: CurrentUser):
    return svc.get(db, user.id, transaction_id)


@router.put("/{transaction_id}", response_model=TransactionOut)
def update(transaction_id: int, data: TransactionIn, db: DB, user: CurrentUser):
    return svc.update(db, user.id, transaction_id, data)


@router.delete("/{transaction_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(transaction_id: int, db: DB, user: CurrentUser) -> None:
    svc.delete(db, user.id, transaction_id)

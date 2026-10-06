"""Reading a CSV upload, shared by the transaction and budget import endpoints.

Import handlers declare no body parameters, so authentication (CurrentUser) runs first and the
upload is only read afterwards. Both importers share the same rate-limit counters, so one can't be
used to get around the other's limit.
"""

import re

from fastapi import Request
from starlette.datastructures import UploadFile

from app.core.errors import UnprocessableError
from app.core.rate_limit import enforce
from app.services import csv_import_service as csv_import

# The body-size middleware gives exactly these paths the larger CSV limit (see app.main).
UPLOAD_PATHS = ("/api/transactions/import/preview", "/api/transactions/import/confirm",
                "/api/budgets/import/preview", "/api/budgets/import/confirm")


async def read_upload(request: Request) -> tuple[str, bytes, dict[str, str]]:
    """The single `file` part of a multipart form (+ small text fields), bounded by CSV_MAX_FILE_SIZE_MB."""
    if not request.headers.get("content-type", "").lower().startswith("multipart/form-data"):
        raise csv_import.UnsupportedFileError("Upload the CSV as multipart/form-data in a field named 'file'")
    async with request.form(max_files=1, max_fields=2, max_part_size=1024) as form:
        upload = form.get("file")
        if not isinstance(upload, UploadFile):
            raise UnprocessableError("Attach the CSV file in a form field named 'file'")
        filename = csv_import.safe_filename(upload.filename)
        content = await upload.read(csv_import.max_file_bytes() + 1)
        csv_import.check_upload(filename, upload.content_type, len(content))
        fields = {k: v for k, v in form.items() if isinstance(v, str)}
    return filename, content, fields


def limit_preview(user_id: int) -> None:
    enforce("import-preview", str(user_id), "RATE_LIMIT_IMPORT_PREVIEW_PER_MINUTE")


def limit_confirm(user_id: int) -> None:
    enforce("import", str(user_id), "RATE_LIMIT_IMPORT_PER_MINUTE")


def preview_hash(fields: dict[str, str]) -> str:
    expected = fields.get("file_sha256", "")
    if not re.fullmatch(r"[0-9a-f]{64}", expected):
        raise UnprocessableError("file_sha256 from the preview is required")
    return expected

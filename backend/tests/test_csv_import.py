"""Phase 9: CSV transaction import (preview -> confirm, atomic, per user, same validation as manual entry)."""

import logging
from decimal import Decimal
from pathlib import Path

import pandas as pd
import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import SessionLocal
from app.core.rate_limit import limiter
from app.models import AuditEvent, Transaction, TransactionImport
from app.schemas.transaction import TransactionIn
from app.services import csv_import_service, prediction_service, transaction_service
from tests.monitoring_helpers import TODAY, day_in, month_ago, user_id

PREVIEW, CONFIRM, FORMAT = ("/api/transactions/import/preview", "/api/transactions/import/confirm",
                            "/api/transactions/import/format")
HEADER = "date,description,amount,type,category,payment_method"       # column order is free
TEMPLATE_HEADER = "date,description,amount,category,type,payment_method"
GOOD = (f"{HEADER}\n2026-09-01,Salary September,50000.00,income,Salary,bank_transfer\n"
        '2026-09-03,"Amazon, Hyderabad",1299.00,expense,Shopping,upi\n'
        "2026-09-05,Netflix subscription,649.00,expense,Entertainment,\n")


def upload(client, h, path, content, name="transactions.csv", ctype="text/csv", data=None):
    body = content.encode() if isinstance(content, str) else content
    return client.post(path, headers=h, files={"file": (name, body, ctype)}, data=data)


def preview(client, h, content, **kw):
    r = upload(client, h, PREVIEW, content, **kw)
    assert r.status_code == 200, r.text
    return r.json()


def do_import(client, h, content, **kw):
    sha = preview(client, h, content, **kw)["file_sha256"]
    return upload(client, h, CONFIRM, content, data={"file_sha256": sha}, **kw)


def count(model=Transaction) -> int:
    with SessionLocal() as s:
        return s.scalar(select(func.count()).select_from(model))


# --- Format / template: one schema everywhere ---------------------------------------------------------

def test_format_is_generated_from_the_manual_entry_schema(client, auth):
    f = client.get(FORMAT, headers=auth).json()
    assert [c["name"] for c in f["columns"]] == TEMPLATE_HEADER.split(",")
    assert sorted(csv_import_service.TRANSACTIONS.fields.values()) == sorted(TransactionIn.model_fields)
    assert [c["name"] for c in f["columns"] if c["required"]] == ["date", "description", "amount", "category", "type"]
    assert f["max_file_bytes"] == 5 * 1024 * 1024 and f["max_rows"] == 10_000
    assert f["allowed_values"]["type"] == ["income", "expense"] and "Salary" in f["allowed_values"]["category"]
    assert "YYYY-MM-DD" in next(c["description"] for c in f["columns"] if c["name"] == "date")
    assert f["template_csv"].splitlines()[0] == TEMPLATE_HEADER
    p = preview(client, auth, f["template_csv"])                     # the template itself imports cleanly
    assert p["can_import"] and p["valid_rows"] == 3


def test_documentation_uses_the_same_header():
    doc = (Path(__file__).resolve().parents[2] / "docs" / "csv-import.md").read_text(encoding="utf-8")
    assert TEMPLATE_HEADER in doc and f"{csv_import_service.get_settings().CSV_MAX_ROWS:,}" in doc


# --- Happy path ---------------------------------------------------------------------------------------

def test_preview_then_confirm_imports_ordinary_transactions(client, auth):
    p = preview(client, auth, GOOD)
    assert (p["total_rows"], p["valid_rows"], p["invalid_rows"], p["errors"], p["can_import"]) == (3, 3, 0, [], True)
    assert p["sample"][1]["description"] == "Amazon, Hyderabad" and p["already_imported"] is None
    assert count() == 0                                              # preview saves nothing

    r = upload(client, auth, CONFIRM, GOOD, data={"file_sha256": p["file_sha256"]})
    assert r.status_code == 201 and r.json()["imported"] == 3, r.text
    rows = {t["description"]: t for t in client.get("/api/transactions", headers=auth).json()}
    uid = user_id(client, auth)
    assert all(t["user_id"] == uid for t in rows.values())
    assert rows["Amazon, Hyderabad"]["amount"] == 1299.0 and rows["Amazon, Hyderabad"]["payment_method"] == "upi"
    assert rows["Netflix subscription"]["payment_method"] is None and rows["Salary September"]["transaction_type"] == "income"
    with SessionLocal() as s:
        assert s.scalar(select(Transaction.amount).where(Transaction.description == "Amazon, Hyderabad")) == Decimal("1299.00")
        rec = s.scalars(select(TransactionImport)).one()
        assert (rec.user_id, rec.row_count, rec.status, rec.filename) == (uid, 3, "imported", "transactions.csv")
        ev = s.scalars(select(AuditEvent).where(AuditEvent.action == "transaction.import")).one()
        assert (ev.actor, ev.result, ev.details) == (f"user:{uid}", "success", "3 rows")   # no descriptions/amounts


def test_csv_parsing_quotes_unicode_bom_and_crlf(client, auth):
    content = (f"{HEADER}\r\n"
               '2026-09-01,"Dinner, with ""friends""",1200.50,expense,Food,\r\n'
               "2026-09-02,Café ☕ chai — ₹ ok,80,expense,Food,cash\r\n"
               '2026-09-03,"multi\nline note",10.5,expense,Other,\r\n\r\n')
    p = preview(client, auth, "\ufeff".encode() + content.encode("utf-8"))
    assert p["can_import"], p["errors"]
    assert [s["description"] for s in p["sample"]] == ['Dinner, with "friends"', "Café ☕ chai — ₹ ok", "multi\nline note"]
    assert [s["amount"] for s in p["sample"]] == [1200.5, 80.0, 10.5]


# --- Header validation --------------------------------------------------------------------------------

@pytest.mark.parametrize("header,expected", [
    ("date,description,amount,type,payment_method", "missing required column(s): category"),
    (HEADER + ",notes", "unknown column 'notes'"),
    ("date,description,amount,amount,type,category", "duplicate column(s): amount"),
    ("Date,description,amount,type,category", "unknown column 'Date'"),
    ("date,description,amount,transaction_type,category", "unknown column 'transaction_type' (use 'type')"),
    (HEADER + ",user_id", "'user_id' cannot be imported (it is set by the server)"),
    ("id,date,description,amount,type,category", "'id' cannot be imported"),
    (HEADER + ",created_at", "'created_at' cannot be imported"),
    (HEADER + ",role", "unknown column 'role'"),
    (HEADER + ",status", "unknown column 'status'"),
    (HEADER + ",model_version", "unknown column 'model_version'"),
])
def test_header_must_match_the_schema_exactly(client, auth, header, expected):
    r = upload(client, auth, PREVIEW, header + "\n")
    assert r.status_code == 422 and expected in r.json()["error"]["message"], r.text


def test_empty_and_header_only_files(client, auth):
    assert "empty" in upload(client, auth, PREVIEW, "").json()["error"]["message"]
    p = preview(client, auth, HEADER + "\n")
    assert (p["total_rows"], p["can_import"]) == (0, False)
    r = upload(client, auth, CONFIRM, HEADER + "\n", data={"file_sha256": p["file_sha256"]})
    assert r.status_code == 422 and "no data rows" in r.json()["error"]["message"]


# --- Row validation (same rules as manual entry) -------------------------------------------------------

def row(date="2026-09-01", desc="Lunch", amount="100.00", ttype="expense", cat="Food", pay=""):
    return f"{HEADER}\n{date},{desc},{amount},{ttype},{cat},{pay}\n"


@pytest.mark.parametrize("content,field,message", [
    (row(date=""), "date", "A value is required"),
    (row(date="   "), "date", "A value is required"),
    (row(date="2026-02-30"), "date", "day value is outside expected range"),
    (row(date="2026-13-01"), "date", "month value is outside expected range"),
    (row(date="01/02/2026"), "date", "YYYY-MM-DD"),
    (row(date="2026-1-5"), "date", "YYYY-MM-DD"),
    (row(date="1700000000"), "date", "YYYY-MM-DD"),
    (row(desc=""), "description", "A value is required"),
    (row(desc="x" * 256), "description", "at most 255 characters"),
    (row(amount="abc"), "amount", 'got "abc"'),
    (row(amount="-5"), "amount", "greater than 0"),
    (row(amount="0"), "amount", "greater than 0"),
    (row(amount="0.00"), "amount", "greater than 0"),
    (row(amount="649.123"), "amount", "no more than 2 decimal places"),
    (row(amount="10000000000"), "amount", "no more than 10 digits before the decimal point"),
    (row(amount="1e3"), "amount", "plain number"),
    (row(amount="₹649"), "amount", "plain number"),
    (row(amount="1,000"), "row", "Expected 6 values, found 7"),
    (row(amount="NaN"), "amount", "plain number"),
    (row(amount=""), "amount", "A value is required"),
    (row(cat="food"), "category", "Input should be"),
    (row(cat="Transport"), "category", "Input should be"),
    (row(cat="Food' OR '1'='1"), "category", "Input should be"),
    (row(ttype="salary"), "type", "Input should be 'income' or 'expense'"),
    (row(ttype="Expense"), "type", "Input should be 'income' or 'expense'"),
    (row(ttype="IncomeExpense"), "type", "Input should be"),
    (row(pay="paytm"), "payment_method", "Input should be"),
    (f"{HEADER}\n2026-09-01,Lunch,100,expense,Food,,extra\n", "row", "Expected 6 values, found 7"),
    (f"{HEADER}\n2026-09-01,Lunch,100,expense,Food\n", "row", "Expected 6 values, found 5"),
])
def test_invalid_rows_are_reported_with_row_and_field(client, auth, content, field, message):
    p = preview(client, auth, content)
    assert (p["invalid_rows"], p["valid_rows"], p["can_import"]) == (1, 0, False)
    err = p["errors"][0]
    assert (err["row"], err["field"]) == (2, field) and message in err["message"], err


@pytest.mark.parametrize("amount,stored", [("0.01", "0.01"), ("9999999999.99", "9999999999.99"), ("649", "649.00"),
                                           ("  12.5 ", "12.50")])
def test_amount_bounds_match_manual_entry(client, auth, amount, stored):
    assert do_import(client, auth, row(amount=amount)).status_code == 201
    with SessionLocal() as s:
        assert str(s.scalar(select(Transaction.amount))) == stored
    manual = client.post("/api/transactions", headers=auth, json={"date": "2026-09-01", "description": "m",
                         "amount": amount.strip(), "transaction_type": "expense", "category": "Food"})
    assert manual.status_code == 201                                  # the same value is valid manually


@pytest.mark.parametrize("date", ["2026-01-01", "2026-12-31", "2024-02-29", "1999-06-15", "2030-01-01"])
def test_valid_dates_including_old_and_future(client, auth, date):
    assert do_import(client, auth, row(date=date)).status_code == 201


def test_row_numbers_follow_the_spreadsheet_and_errors_are_capped(client, auth):
    content = row() + "\n2026-09-01,Lunch,abc,expense,Food,\n"      # blank line 3, bad row 4
    assert [e["row"] for e in preview(client, auth, content)["errors"]] == [4]
    bad = HEADER + "\n" + "".join(f"2026-09-01,x{i},-1,expense,Food,\n" for i in range(150))
    p = preview(client, auth, bad)
    assert (p["invalid_rows"], len(p["errors"]), p["errors_truncated"]) == (150, 100, True)


# --- Atomicity -----------------------------------------------------------------------------------------

def test_one_invalid_row_imports_nothing(client, auth):
    content = GOOD + "2026-09-06,Broken,abc,expense,Food,\n"
    p = preview(client, auth, content)
    assert (p["valid_rows"], p["invalid_rows"], p["can_import"]) == (3, 1, False)
    r = upload(client, auth, CONFIRM, content, data={"file_sha256": p["file_sha256"]})
    assert r.status_code == 422 and "Nothing was imported" in r.json()["error"]["message"]
    assert count() == 0 and count(TransactionImport) == 0


def test_database_failure_rolls_back_everything(client, auth, monkeypatch, caplog):
    real_build = transaction_service.build
    calls = {"n": 0}

    def build_breaking_third_row(uid, data):
        calls["n"] += 1
        t = real_build(uid, data)
        if calls["n"] == 3:
            t.amount = Decimal("-1")       # violates the DB check constraint during the insert
        return t

    monkeypatch.setattr(csv_import_service.transaction_service, "build", build_breaking_third_row)
    with caplog.at_level(logging.INFO):
        r = do_import(client, auth, GOOD)
    assert r.status_code == 503 and "nothing was imported" in r.json()["error"]["message"]
    assert count() == 0 and count(TransactionImport) == 0
    assert "Netflix" not in caplog.text and "Amazon" not in caplog.text and "649" not in caplog.text
    with SessionLocal() as s:
        assert s.scalar(select(AuditEvent.result).where(AuditEvent.action == "transaction.import")) == "failed"


def test_commit_failure_rolls_back(client, auth, monkeypatch):
    def broken_commit(self):
        raise OperationalError("COMMIT", {}, Exception("disk I/O error"))

    sha = preview(client, auth, GOOD)["file_sha256"]
    monkeypatch.setattr(Session, "commit", broken_commit)
    r = upload(client, auth, CONFIRM, GOOD, data={"file_sha256": sha})
    monkeypatch.undo()
    assert r.status_code == 503
    assert count() == 0 and count(TransactionImport) == 0


# --- Duplicates and preview/confirm integrity -----------------------------------------------------------

def test_exact_same_file_cannot_be_imported_twice_by_the_same_user(client, auth, make_user):
    assert do_import(client, auth, GOOD).status_code == 201
    p = preview(client, auth, GOOD)
    assert p["already_imported"]["row_count"] == 3 and p["can_import"] is False
    r = upload(client, auth, CONFIRM, GOOD, data={"file_sha256": p["file_sha256"]})
    assert r.status_code == 409 and "already imported" in r.json()["error"]["message"]
    assert count() == 3
    # a different file with identical-looking rows is a separate import (legitimate repeats exist)
    assert do_import(client, auth, GOOD + "2026-09-07,Tea,20,expense,Food,\n").status_code == 201
    # the duplicate rule is per user
    bob = make_user("bob@example.com")
    assert preview(client, bob, GOOD)["already_imported"] is None
    assert do_import(client, bob, GOOD).status_code == 201


def test_confirm_revalidates_and_ignores_browser_data(client, auth, make_user):
    p = preview(client, auth, GOOD)
    other = GOOD.replace("649.00", "1.00")
    r = upload(client, auth, CONFIRM, other, data={"file_sha256": p["file_sha256"]})   # file swapped after preview
    assert r.status_code == 409 and "different from the one you previewed" in r.json()["error"]["message"]
    assert upload(client, auth, CONFIRM, GOOD).status_code == 422                     # no preview hash
    assert upload(client, auth, CONFIRM, GOOD, data={"file_sha256": "valid=true"}).status_code == 422
    bob = make_user("bob@example.com")
    bob_id = user_id(client, bob)
    r = upload(client, auth, CONFIRM, GOOD, data={"file_sha256": p["file_sha256"], "user_id": str(bob_id)})
    assert r.status_code == 201
    assert client.get("/api/transactions", headers=bob).json() == []                 # form fields can't change the owner


# --- Upload security ------------------------------------------------------------------------------------

def test_requires_authentication(client):
    for path in (PREVIEW, CONFIRM):
        assert upload(client, {}, path, GOOD).status_code == 401
    assert client.get(FORMAT).status_code == 401


def test_users_cannot_see_each_others_imports(client, auth, make_user):
    do_import(client, auth, GOOD)
    bob = make_user("bob@example.com")
    assert client.get("/api/transactions", headers=bob).json() == []
    alice_txn = client.get("/api/transactions", headers=auth).json()[0]["id"]
    assert client.get(f"/api/transactions/{alice_txn}", headers=bob).status_code == 404
    assert client.get("/api/analytics/summary", headers=bob).json()["total_income"] == 0


def test_size_limits_csv_specific_and_global(client, auth, monkeypatch):
    big = HEADER + "\n" + "2026-09-01,Lunch,100,expense,Food,\n" * 200_000      # ~7 MB > 5 MB + envelope
    r = upload(client, auth, PREVIEW, big)
    assert r.status_code == 413 and r.json()["error"]["code"] == "payload_too_large"
    monkeypatch.setattr(get_settings(), "CSV_MAX_FILE_SIZE_MB", 1)                     # app-level check
    r = upload(client, auth, PREVIEW, HEADER + "\n" + "2026-09-01,Lunch,100,expense,Food,\n" * 40_000)  # ~1.4 MB
    assert r.status_code == 413 and "larger than 1 MB" in r.json()["error"]["message"]
    # the 64 KB limit still protects every other endpoint
    r = client.post("/api/transactions", headers=auth | {"Content-Type": "application/json"},
                    content=b'{"description":"' + b"x" * 100_000 + b'"}')
    assert r.status_code == 413


def test_row_limit(client, auth, monkeypatch):
    monkeypatch.setattr(get_settings(), "CSV_MAX_ROWS", 5)
    r = upload(client, auth, PREVIEW, HEADER + "\n" + "2026-09-01,Lunch,100,expense,Food,\n" * 6)
    assert r.status_code == 422 and "more than 5 data rows" in r.json()["error"]["message"]
    assert preview(client, auth, HEADER + "\n" + "2026-09-01,Lunch,100,expense,Food,\n" * 5)["valid_rows"] == 5


@pytest.mark.parametrize("name,ctype,content,code", [
    ("data.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", GOOD, 415),
    ("data.txt", "text/plain", GOOD, 415),
    ("data.csv", "image/png", GOOD, 415),
    ("data.csv", "application/json", GOOD, 415),
    ("data.csv", "text/csv", b"\x89PNG\r\n\x1a\n\x00\x00binary", 422),
    ("data.csv", "text/csv", (HEADER + "\n2026-09-01,Café,100,expense,Food,\n").encode("cp1252"), 422),
    ("data.csv", "text/csv", HEADER + '\n2026-09-01,"unclosed,100,expense,Food,\n', 422),
])
def test_unsupported_or_malformed_files_are_rejected(client, auth, name, ctype, content, code):
    r = upload(client, auth, PREVIEW, content, name=name, ctype=ctype)
    assert r.status_code == code, r.text
    assert count() == 0


def test_upload_must_be_multipart_with_one_file(client, auth):
    assert client.post(PREVIEW, headers=auth, json={"rows": []}).status_code == 415          # no JSON imports
    assert client.post(PREVIEW, headers=auth, data={"x": "1"},
                       files={"other": ("a.csv", GOOD.encode(), "text/csv")}).status_code == 422
    two = [("file", ("a.csv", GOOD.encode(), "text/csv")), ("file", ("b.csv", GOOD.encode(), "text/csv"))]
    assert client.post(PREVIEW, headers=auth, files=two).status_code == 400


@pytest.mark.parametrize("name,stored", [("../../etc/passwd.csv", "passwd.csv"), ("..\\..\\win\\x.csv", "x.csv"),
                                         ("C:\\Users\\me\\bank.csv", "bank.csv"), ("/abs/path/t.csv", "t.csv")])
def test_path_like_filenames_are_reduced_to_a_display_name(client, auth, name, stored):
    r = do_import(client, auth, GOOD, name=name)
    assert r.status_code == 201 and r.json()["filename"] == stored


def test_injection_payloads_are_stored_as_plain_text(client, auth):
    content = (f"{HEADER}\n2026-09-01,<script>alert(1)</script>,10,expense,Other,\n"
               "2026-09-02,' OR 1=1 --,20,expense,Other,\n"
               '2026-09-03,"Robert\'); DROP TABLE transactions;--",30,expense,Other,\n'
               "2026-09-04,=HYPERLINK(\"http://x\"),40,expense,Other,\n")
    assert do_import(client, auth, content).status_code == 201
    stored = {t["description"] for t in client.get("/api/transactions", headers=auth).json()}
    assert stored == {"<script>alert(1)</script>", "' OR 1=1 --", "Robert'); DROP TABLE transactions;--",
                      '=HYPERLINK("http://x")'}
    assert count() == 4                                                # the table is intact


def test_imports_are_rate_limited(client, auth, monkeypatch):
    monkeypatch.setattr(get_settings(), "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(get_settings(), "RATE_LIMIT_IMPORT_PREVIEW_PER_MINUTE", 2)
    codes = [upload(client, auth, PREVIEW, GOOD).status_code for _ in range(3)]
    assert codes == [200, 200, 429]
    limiter.reset()
    monkeypatch.setattr(get_settings(), "RATE_LIMIT_IMPORT_PER_MINUTE", 1)
    sha = preview(client, auth, GOOD)["file_sha256"]
    assert upload(client, auth, CONFIRM, GOOD, data={"file_sha256": sha}).status_code == 201
    r = upload(client, auth, CONFIRM, GOOD, data={"file_sha256": sha})
    assert r.status_code == 429 and int(r.headers["Retry-After"]) >= 1


def test_import_does_not_log_financial_data(client, auth, caplog):
    with caplog.at_level(logging.DEBUG):
        do_import(client, auth, GOOD)
        upload(client, auth, PREVIEW, GOOD + "2026-09-06,SecretShop,abc,expense,Food,\n")
    for secret in ("Amazon", "Netflix", "SecretShop", "1299", "50000"):
        assert secret not in caplog.text


# --- Imported rows behave exactly like manual ones --------------------------------------------------------

def test_imported_and_manual_transactions_feed_the_same_features(client, auth, budget_model, db):
    lines = [HEADER]
    for k in (1, 2, 3, 4):
        lines += [f"{day_in(month_ago(k), 1)},Salary,50000,income,Salary,bank_transfer",
                  f"{day_in(month_ago(k), 5)},Netflix subscription,649,expense,Entertainment,upi",
                  f"{day_in(month_ago(k), 12)},Groceries,{4000 + 100 * k},expense,Food,"]
    assert do_import(client, auth, "\n".join(lines) + "\n").status_code == 201
    client.post("/api/transactions", headers=auth, json={"date": TODAY.isoformat(), "description": "manual lunch",
                "amount": 300, "transaction_type": "expense", "category": "Food"})
    client.post("/api/budgets", headers=auth, json={"category": "Food", "month": TODAY.month, "year": TODAY.year,
                                                     "budget_amount": 1000})

    s = client.get("/api/analytics/summary", headers=auth).json()
    assert s["total_income"] == 200000 and s["total_expenses"] == 4 * 649 + 4100 + 4200 + 4300 + 4400 + 300
    last = month_ago(1)
    o = client.get(f"/api/analytics/overview?month={last[1]}&year={last[0]}", headers=auth).json()
    assert (o["income"], o["expenses"], o["savings"]) == (50000, 649 + 4100, 50000 - 4749)
    food = next(c for c in client.get("/api/budgets/status", headers=auth).json()["categories"] if c["category"] == "Food")
    assert (food["spent"], food["variance"]) == (300, -700)
    assert any("Netflix" in r["description"] for r in client.get("/api/analytics/recurring", headers=auth).json())
    assert client.get("/api/analytics/anomalies", headers=auth).status_code == 200
    series = prediction_service.user_category_series(db, user_id(client, auth), pd.Period(TODAY, freq="M"))
    assert set(series["category"]) == {"Entertainment", "Food"} and len(series[series["category"] == "Food"]) == 4
    g = client.post("/api/predictions/generate", headers=auth).json()
    assert g["status"] == "completed" and g["history_months"] == 4

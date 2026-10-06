"""Phase 9: budget CSV import (same pipeline as transactions; same rules as manual budgets)."""

import calendar
import logging
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import select

from app.core.config import get_settings
from app.core.database import SessionLocal
from app.core.rate_limit import limiter
from app.models import AuditEvent, Budget
from app.schemas.budget import BudgetIn
from app.services import csv_import_service
from tests.monitoring_helpers import TODAY, day_in, month_ago, user_id

PREVIEW, CONFIRM, FORMAT = "/api/budgets/import/preview", "/api/budgets/import/confirm", "/api/budgets/import/format"
HEADER = "category,month,year,amount"                 # column order is free
TEMPLATE_HEADER = "year,month,category,amount"
GOOD = f"{HEADER}\nFood,7,2026,4500.00\nTransportation,7,2026,3500.00\nRent,8,2026,7000\nFood,8,2026,4600.50\n"
DATA = Path(__file__).resolve().parents[2] / "data"


def upload(client, h, path, content, name="budgets.csv", ctype="text/csv", data=None):
    body = content.encode() if isinstance(content, str) else content
    return client.post(path, headers=h, files={"file": (name, body, ctype)}, data=data)


def preview(client, h, content, **kw):
    r = upload(client, h, PREVIEW, content, **kw)
    assert r.status_code == 200, r.text
    return r.json()


def do_import(client, h, content, **kw):
    sha = preview(client, h, content, **kw)["file_sha256"]
    return upload(client, h, CONFIRM, content, data={"file_sha256": sha}, **kw)


def budgets() -> list[tuple]:
    with SessionLocal() as s:
        return s.execute(select(Budget.user_id, Budget.category, Budget.month, Budget.year, Budget.budget_amount)
                         .order_by(Budget.year, Budget.month, Budget.category)).all()


def row(cat="Food", month="7", year="2026", amount="4500"):
    return f"{HEADER}\n{cat},{month},{year},{amount}\n"


# --- Format ----------------------------------------------------------------------------------------------

def test_documentation_uses_the_same_budget_header():
    doc = (Path(__file__).resolve().parents[2] / "docs" / "csv-import.md").read_text(encoding="utf-8")
    assert TEMPLATE_HEADER in doc


def test_format_comes_from_the_manual_budget_schema(client, auth):
    f = client.get(FORMAT, headers=auth).json()
    assert [c["name"] for c in f["columns"]] == TEMPLATE_HEADER.split(",")
    assert sorted(csv_import_service.BUDGETS.fields.values()) == sorted(BudgetIn.model_fields)
    assert all(c["required"] for c in f["columns"])
    assert "Salary" not in f["allowed_values"]["category"] and len(f["allowed_values"]["category"]) == 10
    assert f["template_csv"].splitlines()[0] == TEMPLATE_HEADER and "user_id" not in f["template_csv"]
    assert f["max_file_bytes"] == 5 * 1024 * 1024 and f["max_rows"] == 10_000     # shared CSV limits
    assert preview(client, auth, f["template_csv"])["can_import"]


# --- Happy path ------------------------------------------------------------------------------------------

def test_preview_then_confirm_creates_normal_budgets(client, auth):
    p = preview(client, auth, GOOD)
    assert (p["total_rows"], p["valid_rows"], p["invalid_rows"], p["can_import"]) == (4, 4, 0, True)
    assert p["sample"][0] == {"category": "Food", "month": 7, "year": 2026, "budget_amount": 4500.0}
    assert budgets() == []                                            # preview saves nothing
    r = upload(client, auth, CONFIRM, GOOD, data={"file_sha256": p["file_sha256"]})
    assert r.status_code == 201 and r.json() == {"import_id": None, "imported": 4, "filename": "budgets.csv"}
    uid = user_id(client, auth)
    assert budgets() == [(uid, "Food", 7, 2026, Decimal("4500.00")), (uid, "Transportation", 7, 2026, Decimal("3500.00")),
                         (uid, "Food", 8, 2026, Decimal("4600.50")), (uid, "Rent", 8, 2026, Decimal("7000.00"))]
    listed = client.get("/api/budgets?month=7&year=2026", headers=auth).json()
    assert {b["category"] for b in listed} == {"Food", "Transportation"}
    with SessionLocal() as s:
        ev = s.scalars(select(AuditEvent).where(AuditEvent.action == "budget.import")).one()
        assert (ev.actor, ev.result, ev.details) == (f"user:{uid}", "success", "4 rows")


# --- Headers ---------------------------------------------------------------------------------------------

@pytest.mark.parametrize("header,expected", [
    ("category,month,year", "missing required column(s): amount"),
    ("category,month,year,budget_amount", "unknown column 'budget_amount' (use 'amount')"),
    (HEADER + ",notes", "unknown column 'notes'"),
    ("category,month,month,year,amount", "duplicate column(s): month"),
    ("Category,month,year,amount", "unknown column 'Category'"),
    (HEADER + ",user_id", "'user_id' cannot be imported (it is set by the server)"),
    ("id," + HEADER, "'id' cannot be imported"),
    (HEADER + ",created_at", "'created_at' cannot be imported"),
    (HEADER + ",updated_at", "'updated_at' cannot be imported"),
])
def test_header_must_match_exactly(client, auth, header, expected):
    r = upload(client, auth, PREVIEW, header + "\n")
    assert r.status_code == 422 and expected in r.json()["error"]["message"], r.text


# --- Rows: the manual-budget rules ------------------------------------------------------------------------

@pytest.mark.parametrize("content,field,message", [
    (row(year=""), "year", "A value is required"),
    (row(year="26"), "year", "four-digit year"),
    (row(year="1999"), "year", "greater than or equal to 2000"),
    (row(year="2101"), "year", "less than or equal to 2100"),
    (row(year="20x6"), "year", "four-digit year"),
    (row(month=""), "month", "A value is required"),
    (row(month="0"), "month", "greater than or equal to 1"),
    (row(month="13"), "month", "less than or equal to 12"),
    (row(month="July"), "month", "month number"),
    (row(month="7.5"), "month", "month number"),
    (row(cat=""), "category", "A value is required"),
    (row(cat="Groceries"), "category", "Input should be"),
    (row(cat="Utilities"), "category", "Input should be"),
    (row(cat="Personal Care"), "category", "Input should be"),
    (row(cat="food"), "category", "Input should be"),
    (row(cat="Salary"), "category", "Salary is income"),
    (row(cat='"<script>alert(1)</script>"'), "category", "Input should be"),
    (row(cat="\"' OR 1=1 --\""), "category", "Input should be"),
    (row(amount=""), "amount", "A value is required"),
    (row(amount="-100"), "amount", "greater than 0"),
    (row(amount="0"), "amount", "greater than 0"),
    (row(amount="10000000000"), "amount", "no more than 10 digits before the decimal point"),
    (row(amount="12.345"), "amount", "no more than 2 decimal places"),
    (row(amount="abc"), "amount", "plain number"),
    (row(amount="₹4500"), "amount", "plain number"),
    (row(amount="null"), "amount", "plain number"),
    (f"{HEADER}\nFood,7,2026\n", "row", "Expected 4 values, found 3"),
    (f"{HEADER}\nFood,7,2026,4500,extra\n", "row", "Expected 4 values, found 5"),
])
def test_invalid_rows_are_reported(client, auth, content, field, message):
    p = preview(client, auth, content)
    assert (p["invalid_rows"], p["can_import"]) == (1, False)
    err = p["errors"][0]
    assert (err["row"], err["field"]) == (2, field) and message in err["message"], err


def test_same_rules_as_manual_entry(client, auth):
    # every value the CSV rejects above, the manual API rejects too (spot checks)
    for body in ({"category": "Groceries", "month": 7, "year": 2026, "budget_amount": 1},
                 {"category": "Salary", "month": 7, "year": 2026, "budget_amount": 1},
                 {"category": "Food", "month": 13, "year": 2026, "budget_amount": 1},
                 {"category": "Food", "month": 7, "year": 2026, "budget_amount": 0}):
        assert client.post("/api/budgets", headers=auth, json=body).status_code == 422


# --- Existing rule: one budget per category and month -------------------------------------------------------

def test_duplicates_inside_the_file_are_rejected(client, auth):
    p = preview(client, auth, f"{HEADER}\nFood,7,2026,4500\nRent,7,2026,7000\nFood,07,2026,5000\n")
    assert (p["invalid_rows"], p["valid_rows"]) == (1, 2)
    assert p["errors"][0]["row"] == 4 and "first on row 2" in p["errors"][0]["message"]


def test_existing_budgets_are_never_overwritten(client, auth):
    client.post("/api/budgets", headers=auth, json={"category": "Food", "month": 7, "year": 2026, "budget_amount": 999})
    p = preview(client, auth, GOOD)
    assert p["can_import"] is False and p["invalid_rows"] == 1
    assert p["errors"][0] == {"row": 2, "field": "category",
                              "message": "A budget already exists for Food / July 2026. Edit it on the Budgets page instead"}
    r = upload(client, auth, CONFIRM, GOOD, data={"file_sha256": p["file_sha256"]})
    assert r.status_code == 422
    assert [b[4] for b in budgets()] == [Decimal("999.00")]        # untouched, nothing else imported


def test_reimporting_the_same_file_is_blocked_by_the_budget_rule(client, auth):
    assert do_import(client, auth, GOOD).status_code == 201
    p = preview(client, auth, GOOD)
    assert (p["invalid_rows"], p["can_import"]) == (4, False)
    assert len(budgets()) == 4


def test_another_users_budgets_do_not_conflict(client, auth, make_user):
    do_import(client, auth, GOOD)
    bob = make_user("bob@example.com")
    assert do_import(client, bob, GOOD).status_code == 201
    assert len(client.get("/api/budgets", headers=bob).json()) == 4


# --- Atomicity ---------------------------------------------------------------------------------------------

def test_mixed_valid_and_invalid_rows_import_nothing(client, auth):
    content = GOOD + "Groceries,8,2026,5000\n"
    p = preview(client, auth, content)
    assert (p["valid_rows"], p["invalid_rows"], p["can_import"]) == (4, 1, False)
    r = upload(client, auth, CONFIRM, content, data={"file_sha256": p["file_sha256"]})
    assert r.status_code == 422 and "Nothing was imported" in r.json()["error"]["message"]
    assert budgets() == []


def test_database_failure_rolls_back(client, auth, monkeypatch, caplog):
    real = csv_import_service.budget_service.build
    calls = {"n": 0}

    def breaking(uid, data):
        calls["n"] += 1
        b = real(uid, data)
        if calls["n"] == 3:
            b.budget_amount = Decimal("-1")          # violates the DB check constraint mid-insert
        return b

    monkeypatch.setattr(csv_import_service.budget_service, "build", breaking)
    with caplog.at_level(logging.INFO):
        r = do_import(client, auth, GOOD)
    assert r.status_code == 503 and "nothing was imported" in r.json()["error"]["message"]
    assert budgets() == []
    assert "4500" not in caplog.text and "Transportation" not in caplog.text


def test_budget_created_between_preview_and_confirm(client, auth):
    sha = preview(client, auth, GOOD)["file_sha256"]
    client.post("/api/budgets", headers=auth, json={"category": "Rent", "month": 8, "year": 2026, "budget_amount": 1})
    r = upload(client, auth, CONFIRM, GOOD, data={"file_sha256": sha})
    assert r.status_code == 422                                        # re-validated on the server
    assert len(budgets()) == 1


# --- Security ------------------------------------------------------------------------------------------------

def test_requires_authentication(client):
    for path in (PREVIEW, CONFIRM):
        assert upload(client, {}, path, GOOD).status_code == 401
    assert client.get(FORMAT).status_code == 401


def test_owner_comes_from_the_token_only(client, auth, make_user):
    bob = make_user("bob@example.com")
    sha = preview(client, auth, GOOD)["file_sha256"]
    r = upload(client, auth, CONFIRM, GOOD, data={"file_sha256": sha, "user_id": str(user_id(client, bob))})
    assert r.status_code == 201
    assert client.get("/api/budgets", headers=bob).json() == []
    alice_budget = client.get("/api/budgets", headers=auth).json()[0]["id"]
    assert client.get(f"/api/budgets/{alice_budget}", headers=bob).status_code == 404
    assert {b[0] for b in budgets()} == {user_id(client, auth)}


def test_confirm_does_not_trust_the_browser(client, auth):
    p = preview(client, auth, GOOD)
    assert upload(client, auth, CONFIRM, GOOD).status_code == 422                                     # no hash
    assert upload(client, auth, CONFIRM, GOOD, data={"file_sha256": "valid=true"}).status_code == 422
    r = upload(client, auth, CONFIRM, GOOD.replace("4500.00", "1.00"), data={"file_sha256": p["file_sha256"]})
    assert r.status_code == 409
    assert client.post(PREVIEW, headers=auth, json={"valid": True, "rows": []}).status_code == 415
    assert budgets() == []


@pytest.mark.parametrize("name,ctype,content,code", [
    ("budgets.xlsx", "application/vnd.ms-excel", GOOD, 415),
    ("budgets.csv", "image/png", GOOD, 415),
    ("budgets.csv", "text/csv", b"\x00\x01binary", 422),
    ("budgets.csv", "text/csv", (HEADER + "\nFood,7,2026,4500\n").encode("utf-16"), 422),
    ("budgets.csv", "text/csv", HEADER + '\n"Food,7,2026,4500\n', 422),
    ("budgets.csv", "text/csv", "", 422),
])
def test_bad_files_are_rejected(client, auth, name, ctype, content, code):
    assert upload(client, auth, PREVIEW, content, name=name, ctype=ctype).status_code == code
    assert budgets() == []


def test_size_and_row_limits(client, auth, monkeypatch):
    huge = HEADER + "\n" + "Food,7,2026,4500\n" * 400_000                       # ~6.8 MB
    r = upload(client, auth, PREVIEW, huge)
    assert r.status_code == 413 and r.json()["error"]["code"] == "payload_too_large"
    monkeypatch.setattr(get_settings(), "CSV_MAX_ROWS", 3)
    r = upload(client, auth, PREVIEW, GOOD)
    assert r.status_code == 422 and "more than 3 data rows" in r.json()["error"]["message"]


def test_path_like_filename(client, auth):
    r = do_import(client, auth, GOOD, name="..\\..\\Windows\\budgets.csv")
    assert r.status_code == 201 and r.json()["filename"] == "budgets.csv"


def test_rate_limit_is_shared_with_transaction_imports(client, auth, monkeypatch):
    monkeypatch.setattr(get_settings(), "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(get_settings(), "RATE_LIMIT_IMPORT_PREVIEW_PER_MINUTE", 2)
    tx = "date,description,amount,type,category\n2026-07-01,x,1,expense,Food\n"
    assert upload(client, auth, "/api/transactions/import/preview", tx).status_code == 200
    assert upload(client, auth, PREVIEW, GOOD).status_code == 200
    r = upload(client, auth, PREVIEW, GOOD)                                     # 3rd import preview overall
    assert r.status_code == 429 and int(r.headers["Retry-After"]) >= 1
    limiter.reset()


# --- Integration: imported budgets are ordinary budgets --------------------------------------------------------

def test_imported_budgets_drive_status_history_and_forecast_variance(client, auth, db):
    from tests.monitoring_helpers import store_forecast

    now, last = month_ago(0), month_ago(1)
    content = (f"{HEADER}\nFood,{now[1]},{now[0]},1000\nBills,{now[1]},{now[0]},2000\n"
               f"Food,{last[1]},{last[0]},500\n")
    assert do_import(client, auth, content).status_code == 201
    for d, amt, cat in ((TODAY.isoformat(), 400, "Food"), (TODAY.isoformat(), 2500, "Bills"), (day_in(last), 800, "Food")):
        client.post("/api/transactions", headers=auth, json={"date": d, "description": "x", "amount": amt,
                                                              "transaction_type": "expense", "category": cat})
    store_forecast(db, user_id(client, auth), now, {"Food": 1300, "Bills": 1500, "Total": 2800})

    st = client.get("/api/budgets/status", headers=auth).json()
    rows = {c["category"]: c for c in st["categories"]}
    # hand calculation: variance = actual - budget; forecast variance = forecast - budget
    assert (rows["Food"]["spent"], rows["Food"]["variance"], rows["Food"]["status"]) == (400, -600, "normal")
    assert (rows["Bills"]["variance"], rows["Bills"]["status"]) == (500, "exceeded")
    assert (rows["Food"]["forecast_variance"], rows["Bills"]["forecast_variance"]) == (300, -500)
    assert (st["totals"]["budget"], st["totals"]["spent"], st["totals"]["variance"]) == (3000, 2900, -100)
    hist = {(h["year"], h["month"]): h for h in client.get("/api/analytics/budget-history?months=2", headers=auth).json()}
    assert (hist[last]["budget"], hist[last]["actual"], hist[last]["variance"]) == (500, 800, 300)
    assert client.get("/api/analytics/summary", headers=auth).json()["current_month_budget"] == 3000


# --- The provided files in data/ ------------------------------------------------------------------------------

@pytest.mark.parametrize("month", [7, 8, 9])
def test_provided_budget_files(client, auth, month):
    name = f"Budgets_{calendar.month_name[month]}_2026.csv"     # the provided files' names, e.g. Budgets_July_2026.csv
    raw = (DATA / name).read_bytes()
    # The provided files hold only expense-category budgets, so each imports as is.
    p = preview(client, auth, raw, name=name)
    assert (p["total_rows"], p["valid_rows"], p["invalid_rows"], p["can_import"]) == (10, 10, 0, True)
    assert do_import(client, auth, raw.decode(), name=name).json()["imported"] == 10
    assert {(b[2], b[3]) for b in budgets()} == {(month, 2026)} and len(budgets()) == 10


@pytest.mark.parametrize("month", [7, 8, 9])
def test_provided_transaction_files_import(client, auth, month):
    name = f"Transactions_{calendar.month_name[month]}_2026.csv"
    raw = (DATA / name).read_bytes()
    r = upload(client, auth, "/api/transactions/import/preview", raw, name=name)
    p = r.json()
    assert r.status_code == 200 and p["invalid_rows"] == 0 and p["can_import"], p
    r = upload(client, auth, "/api/transactions/import/confirm", raw, name=name, data={"file_sha256": p["file_sha256"]})
    assert r.status_code == 201 and r.json()["imported"] == p["total_rows"]
    dates = {t["date"][:7] for t in client.get("/api/transactions?limit=500", headers=auth).json()}
    assert dates == {f"2026-{month:02d}"}

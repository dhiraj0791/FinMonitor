from datetime import date
from decimal import Decimal

import pytest
from pydantic import ValidationError

from app.core.config import Settings, get_settings
from app.models import Budget, Transaction, User
from app.services import budget_monitoring_service as monitoring
from tests.monitoring_helpers import TODAY, day_in, month_ago, spend, store_forecast, user_id

STATUS = "/api/budgets/status"
NOW, NEXT = month_ago(0), month_ago(-1)


def budget(client, headers, category, amount, ym=NOW):
    r = client.post("/api/budgets", headers=headers, json={
        "category": category, "month": ym[1], "year": ym[0], "budget_amount": amount})
    assert r.status_code == 201, r.text


def row(body, category):
    return next(c for c in body["categories"] if c["category"] == category)


# --- Thresholds ----------------------------------------------------------------------------

@pytest.mark.parametrize("pct,expected", [
    ("0", "normal"), ("69.99", "normal"), ("70", "warning"), ("89.99", "warning"),
    ("90", "near_limit"), ("99.99", "near_limit"), ("100", "exceeded"), ("112", "exceeded"),
])
def test_threshold_boundaries(pct, expected):
    assert monitoring.budget_state(Decimal(pct), get_settings()) == expected


def test_thresholds_are_configurable(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "BUDGET_WARNING_PCT", 50)
    assert monitoring.budget_state(Decimal("55"), s) == "warning"
    with pytest.raises(ValidationError, match="WARNING < NEAR_LIMIT < EXCEEDED"):
        Settings(BUDGET_WARNING_PCT=95, BUDGET_NEAR_LIMIT_PCT=90)


def test_forecast_state():
    assert monitoring.forecast_state(None, Decimal(10)) == "no_forecast"
    assert monitoring.forecast_state(Decimal("10.01"), Decimal(10)) == "forecast_above_budget"
    assert monitoring.forecast_state(Decimal(10), Decimal(10)) == "forecast_within_budget"


# --- Status API ----------------------------------------------------------------------------

def test_status_per_category(client, auth):
    budget(client, auth, "Food", 8000)
    budget(client, auth, "Shopping", 10000)
    budget(client, auth, "Bills", 5000)
    today = TODAY.isoformat()
    spend(client, auth, today, 7200, "Food")
    spend(client, auth, today, 11200, "Shopping")
    spend(client, auth, today, 2500, "Transportation")          # no budget: never listed
    spend(client, auth, today, 90000, "Salary", "income")         # income: ignored
    spend(client, auth, day_in(month_ago(1)), 999, "Food")        # last month: ignored
    body = client.get(STATUS, headers=auth).json()
    assert (body["month"], body["year"], body["period_status"]) == (NOW[1], NOW[0], "in_progress")
    assert body["thresholds"] == {"warning": 70, "near_limit": 90, "exceeded": 100}
    assert [c["category"] for c in body["categories"]] == ["Bills", "Food", "Shopping"]
    food = row(body, "Food")
    assert (food["budget"], food["spent"], food["remaining"], food["utilization_percentage"], food["status"]) == \
        (8000, 7200, 800, 90.0, "near_limit")
    shop = row(body, "Shopping")
    assert shop["status"] == "exceeded" and shop["remaining"] == -1200 and shop["utilization_percentage"] == 112.0
    bills = row(body, "Bills")
    assert bills["spent"] == 0 and bills["status"] == "normal"
    t = body["totals"]
    assert (t["budget"], t["spent"], t["remaining"]) == (23000, 18400, 4600)   # budgeted categories only
    assert t["utilization_percentage"] == pytest.approx(80.0) and t["status"] == "warning"


def test_category_filter_and_explicit_month(client, auth):
    budget(client, auth, "Food", 100, ym=month_ago(1))
    budget(client, auth, "Bills", 100, ym=month_ago(1))
    spend(client, auth, day_in(month_ago(1)), 75, "Food")
    ym = month_ago(1)
    body = client.get(STATUS, params={"month": ym[1], "year": ym[0], "category": "Food"}, headers=auth).json()
    assert body["period_status"] == "complete"
    assert [c["category"] for c in body["categories"]] == ["Food"] and body["categories"][0]["status"] == "warning"


def test_no_budgets_means_no_alerts(client, auth):
    spend(client, auth, TODAY.isoformat(), 5000, "Food")
    body = client.get(STATUS, headers=auth).json()
    assert body["categories"] == [] and body["totals"] is None


def test_future_month_and_future_dated_spending(client, auth):
    budget(client, auth, "Food", 1000, ym=NEXT)
    spend(client, auth, day_in(NEXT, 2), 5000, "Food")             # dated in the future
    body = client.get(STATUS, params={"month": NEXT[1], "year": NEXT[0]}, headers=auth).json()
    assert body["period_status"] == "future"
    assert row(body, "Food")["spent"] == 0 and row(body, "Food")["status"] == "normal"


def test_salary_budgets_are_rejected(client, auth):
    r = client.post("/api/budgets", headers=auth, json={"category": "Salary", "month": 1, "year": 2027,
                                                        "budget_amount": 1})
    assert r.status_code == 422


def test_forecast_vs_budget_is_separate_from_actual(client, auth, db):
    uid = user_id(client, auth)
    budget(client, auth, "Food", 8000)
    budget(client, auth, "Rent", 20000)
    spend(client, auth, TODAY.isoformat(), 6200, "Food")
    from datetime import datetime, timedelta, timezone
    store_forecast(db, uid, NOW, {"Food": 1, "Rent": 1}, created=datetime.now(timezone.utc) - timedelta(hours=5))
    store_forecast(db, uid, NOW, {"Food": 8700, "Rent": 19000, "Total": 30000}, version="1.2.0")  # latest run
    body = client.get(STATUS, headers=auth).json()
    food = row(body, "Food")
    assert food["status"] == "warning"                          # actual: 77.5% used
    assert food["forecast_status"] == "forecast_above_budget"   # forecast: 8,700 > 8,000
    assert food["predicted"] == 8700 and food["forecast_model_version"] == "1.2.0"
    assert row(body, "Rent")["forecast_status"] == "forecast_within_budget"
    assert body["totals"]["predicted"] == 27700 and body["totals"]["forecast_status"] == "forecast_within_budget"
    budgets = client.get("/api/budgets", headers=auth).json()
    assert {b["category"]: b["budget_amount"] for b in budgets} == {"Food": 8000, "Rent": 20000}   # unchanged


def test_totals_forecast_needs_every_budgeted_category(client, auth, db):
    uid = user_id(client, auth)
    budget(client, auth, "Food", 8000)
    budget(client, auth, "Bills", 3000)
    store_forecast(db, uid, NOW, {"Food": 9000})
    body = client.get(STATUS, headers=auth).json()
    assert row(body, "Bills")["forecast_status"] == "no_forecast"
    assert body["totals"]["predicted"] is None and body["totals"]["forecast_status"] == "no_forecast"


@pytest.mark.parametrize("params", [{"month": 13}, {"month": 0}, {"year": 1999}, {"category": "Salary"},
                                    {"category": "Nope"}, {"month": "x"}])
def test_invalid_status_queries(client, auth, params):
    r = client.get(STATUS, params=params, headers=auth)
    assert r.status_code == 422 and r.json()["error"]["code"] == "validation_error"


def test_status_requires_login(client):
    assert client.get(STATUS).status_code == 401


def test_users_never_see_each_others_budgets_or_spending(client, auth, make_user):
    budget(client, auth, "Food", 8000)
    spend(client, auth, TODAY.isoformat(), 7900, "Food")
    bob = make_user("bob@example.com")
    assert client.get(STATUS, headers=bob).json()["categories"] == []
    budget(client, bob, "Food", 100)
    assert row(client.get(STATUS, headers=bob).json(), "Food")["spent"] == 0      # Alice's spending invisible
    spend(client, bob, TODAY.isoformat(), 50000, "Food")
    assert row(client.get(STATUS, headers=auth).json(), "Food")["spent"] == 7900   # Bob's invisible to Alice


def test_december_january_budgets(db):
    u = User(name="x", email="ny@x.com", password_hash="x")
    db.add(u)
    db.commit()
    db.add_all([Budget(user_id=u.id, category="Food", month=12, year=2026, budget_amount=Decimal(100)),
                Budget(user_id=u.id, category="Food", month=1, year=2027, budget_amount=Decimal(100)),
                Transaction(user_id=u.id, date=date(2026, 12, 31), description="x", amount=Decimal(95),
                            transaction_type="expense", category="Food"),
                Transaction(user_id=u.id, date=date(2027, 1, 1), description="x", amount=Decimal(20),
                            transaction_type="expense", category="Food")])
    db.commit()
    dec = monitoring.status(db, u.id, 12, 2026, today=date(2027, 1, 5))
    jan = monitoring.status(db, u.id, 1, 2027, today=date(2027, 1, 5))
    assert dec.period_status == "complete" and dec.categories[0].spent == 95 and dec.categories[0].status == "near_limit"
    assert jan.period_status == "in_progress" and jan.categories[0].spent == 20 and jan.categories[0].status == "normal"

"""Advanced financial analytics endpoints and services (Phase 6)."""

from datetime import date
from decimal import Decimal

import pytest

from app.models import Budget, Transaction, User
from app.services import insights_service as insights
from tests.monitoring_helpers import TODAY, day_in, month_ago, spend, store_forecast, user_id

NOW, LAST, PREV = month_ago(0), month_ago(1), month_ago(2)


def _user(db, email="u@x.com"):
    u = User(name="x", email=email, password_hash="x")
    db.add(u)
    db.commit()
    return u.id


def _tx(db, uid, d, amount, category, ttype="expense", desc="x"):
    db.add(Transaction(user_id=uid, date=d, description=desc, amount=Decimal(str(amount)), transaction_type=ttype,
                       category=category))
    db.commit()


# --- Overview ------------------------------------------------------------------------------------

def test_overview_income_expenses_savings_and_changes(db):
    uid = _user(db)
    for m, food in ((7, 5000), (8, 6000), (9, 7000)):
        _tx(db, uid, date(2026, m, 1), 50000, "Salary", "income")
        _tx(db, uid, date(2026, m, 10), food, "Food")
        _tx(db, uid, date(2026, m, 12), 2000, "Bills")
    o = insights.overview(db, uid, 2026, 9, today=date(2026, 10, 5))
    assert (o.income, o.expenses, o.savings) == (50000, 9000, 41000)
    assert o.savings_rate_pct == 82.0 and o.period_status == "complete"
    assert o.expense_transactions == 2 and o.average_transaction_amount == 4500
    assert o.days_counted == 30 and o.average_daily_spending == Decimal("300.00")
    assert [(c.category, c.amount) for c in o.top_categories] == [("Food", 7000), ("Bills", 2000)]
    ch = o.expenses_vs_previous_month
    assert (ch.previous, ch.current, ch.change, ch.change_pct) == (8000, 9000, 1000, 12.5)
    assert o.monthly_average_expenses == Decimal("8000.00")    # Jul + Aug + Sep (every logged month)
    food = next(c for c in o.category_changes if c.category == "Food")
    assert (food.change, food.change_pct) == (1000, 16.67)
    assert o.savings_summary.previous == 42000 and o.savings_summary.average == Decimal("42000.00") and o.savings_summary.total == 126000


def test_overview_zero_income_and_zero_expenses(db):
    uid = _user(db)
    _tx(db, uid, date(2026, 9, 3), 800, "Food")
    o = insights.overview(db, uid, 2026, 9, today=date(2026, 9, 10))
    assert o.income == 0 and o.savings == -800 and o.savings_rate_pct is None   # no division by zero
    assert o.period_status == "in_progress" and o.days_counted == 10 and o.average_daily_spending == 80
    assert o.expenses_vs_previous_month.change_pct is None                       # previous month 0
    empty = insights.overview(db, uid, 2026, 8, today=date(2026, 9, 10))
    assert empty.expenses == 0 and empty.average_transaction_amount is None and empty.top_categories == []


def test_overview_december_to_january(db):
    uid = _user(db)
    _tx(db, uid, date(2026, 12, 31), 3000, "Food")
    _tx(db, uid, date(2027, 1, 1), 4500, "Food")
    o = insights.overview(db, uid, 2027, 1, today=date(2027, 1, 20))
    ch = o.expenses_vs_previous_month
    assert (ch.previous, ch.current, ch.change_pct) == (3000, 4500, 50.0)


# --- Trends ----------------------------------------------------------------------------------------

def test_trends_monthly_average_skips_unlogged_months(db):
    uid = _user(db)
    for m, amount in ((5, 1000), (6, 2000), (8, 4000)):   # July not logged
        _tx(db, uid, date(2026, m, 10), amount, "Food")
    pts = {(p.year, p.month): p for p in insights.trends(db, uid, 6, today=date(2026, 9, 15))}
    assert pts[(2026, 7)].logged is False
    aug = pts[(2026, 8)]
    assert aug.monthly_average_expenses == Decimal("2333.33")    # (May + Jun + Aug) / 3: Jul unknown, not 0
    assert aug.expenses_change is None                           # previous month unlogged
    assert pts[(2026, 6)].expenses_change == 1000 and pts[(2026, 6)].expenses_change_pct == 100.0
    assert pts[(2026, 9)].complete is False


# --- Budgets: variance and forecast variance -------------------------------------------------------

def test_budget_variance_and_forecast_variance(client, auth, db):
    uid = user_id(client, auth)
    client.post("/api/budgets", headers=auth, json={"category": "Food", "month": NOW[1], "year": NOW[0], "budget_amount": 8000})
    client.post("/api/budgets", headers=auth, json={"category": "Bills", "month": NOW[1], "year": NOW[0], "budget_amount": 1000})
    spend(client, auth, TODAY.isoformat(), 5900, "Food")
    spend(client, auth, TODAY.isoformat(), 1200, "Bills")
    store_forecast(db, uid, NOW, {"Food": 8700, "Bills": 900})
    body = client.get("/api/budgets/status", headers=auth).json()
    food = next(c for c in body["categories"] if c["category"] == "Food")
    assert (food["budget"], food["spent"], food["remaining"], food["variance"]) == (8000, 5900, 2100, -2100)
    assert food["predicted"] == 8700 and food["forecast_variance"] == 700
    bills = next(c for c in body["categories"] if c["category"] == "Bills")
    assert bills["variance"] == 200 and bills["forecast_variance"] == -100   # over budget; forecast under
    assert body["totals"]["variance"] == -1900 and body["totals"]["forecast_variance"] == 600


def test_budget_history(db):
    uid = _user(db)
    for m, spent in ((8, 9000), (9, 6000)):
        db.add(Budget(user_id=uid, category="Food", month=m, year=2026, budget_amount=Decimal(8000)))
        _tx(db, uid, date(2026, m, 5), spent, "Food")
    db.commit()
    hist = insights.budget_history(db, uid, 6, today=date(2026, 10, 2))
    assert [(h.month, h.actual, h.variance, h.categories_exceeded) for h in hist] == [(8, 9000, 1000, 1), (9, 6000, -2000, 0)]


# --- Recurring & anomalies endpoints ---------------------------------------------------------------

def test_recurring_endpoint(client, auth):
    for k in (1, 2, 3):
        y, m = month_ago(k)
        spend(client, auth, f"{y}-{m:02d}-05", 649, "Entertainment")   # description "Entertainment item"
    spend(client, auth, day_in(LAST, 20), 120, "Food")
    (r,) = client.get("/api/analytics/recurring", headers=auth).json()
    assert r["category"] == "Entertainment" and r["occurrences"] == 3 and r["label"] == "Potential recurring expense"


def test_anomaly_endpoint_groups_flags(client, auth):
    for k, food in ((1, 6400), (2, 6600), (3, 6500)):
        spend(client, auth, day_in(month_ago(k)), food, "Food")
        spend(client, auth, day_in(month_ago(k), 11), 2000, "Bills")
    spend(client, auth, TODAY.isoformat(), 10200, "Food")
    spend(client, auth, TODAY.isoformat(), 2100, "Bills")
    spend(client, auth, TODAY.isoformat(), 300, "Healthcare")       # new category: no baseline
    a = client.get("/api/analytics/anomalies", headers=auth).json()
    assert a["flagged_count"] == 1 and a["summary"].startswith("1 category shows unusually high spending")
    st = {c["category"]: c["status"] for c in a["categories"]}
    assert st == {"Food": "unusually_high", "Bills": "within_usual_range", "Healthcare": "insufficient_history"}
    assert "fraud" not in a["summary"].lower()


# --- Filters, validation, isolation ----------------------------------------------------------------

def test_monthly_and_category_filters(client, auth):
    spend(client, auth, day_in(LAST), 500, "Food")
    spend(client, auth, day_in(LAST), 300, "Bills")
    spend(client, auth, day_in(LAST), 9000, "Salary", "income")
    food = client.get("/api/analytics/monthly", params={"category": "Food"}, headers=auth).json()
    assert [(p["income"], p["expenses"]) for p in food] == [(0, 500)]
    inc = client.get("/api/analytics/monthly", params={"transaction_type": "income"}, headers=auth).json()
    assert [(p["income"], p["expenses"]) for p in inc] == [(9000, 0)]
    cats = client.get("/api/analytics/categories", params={"transaction_type": "income"}, headers=auth).json()
    assert cats == [{"category": "Salary", "total": 9000}]


@pytest.mark.parametrize("path,params", [
    ("/api/analytics/overview", {"month": 13}), ("/api/analytics/overview", {"year": 1999}),
    ("/api/analytics/anomalies", {"month": 0}), ("/api/analytics/trends", {"months": 1}),
    ("/api/analytics/trends", {"months": 100}), ("/api/analytics/budget-history", {"months": "x"}),
    ("/api/analytics/monthly", {"category": "Nope"}), ("/api/analytics/categories", {"transaction_type": "transfer"}),
])
def test_invalid_params(client, auth, path, params):
    assert client.get(path, params=params, headers=auth).status_code == 422


@pytest.mark.parametrize("path", ["/api/analytics/overview", "/api/analytics/trends", "/api/analytics/recurring",
                                  "/api/analytics/anomalies", "/api/analytics/budget-history", "/api/predictions/model"])
def test_requires_login(client, path):
    assert client.get(path).status_code == 401


def test_users_see_only_their_own_analytics(client, auth, make_user):
    for k in (1, 2, 3):
        spend(client, auth, day_in(month_ago(k), 5), 649, "Entertainment")
    spend(client, auth, TODAY.isoformat(), 99999, "Food")
    bob = make_user("bob@example.com")
    o = client.get("/api/analytics/overview", headers=bob).json()
    assert o["expenses"] == 0 and o["top_categories"] == []
    assert client.get("/api/analytics/recurring", headers=bob).json() == []
    assert client.get("/api/analytics/anomalies", headers=bob).json()["categories"] == []
    assert all(p["expenses"] == 0 for p in client.get("/api/analytics/trends", headers=bob).json())
    assert client.get("/api/analytics/budget-history", headers=bob).json() == []


def test_model_info_labels_offline_result_as_synthetic(client, auth, budget_model):
    info = client.get("/api/predictions/model", headers=auth).json()
    assert info["display_name"] == "Budget Predictor 1.0.0"
    assert "NOT your real forecast accuracy" in info["offline_evaluation"]["note"]
    assert info["inputs"].startswith("Your own")

"""Phase 9 release validation: whole workflows through the HTTP API, financial figures checked
against hand calculations, edge cases, and two-user isolation across every list endpoint.
Uses the project's existing definitions; nothing here changes business rules."""

import pandas as pd
import pytest

from app.core.database import SessionLocal
from app.models import AuditEvent
from app.services import prediction_service
from tests.monitoring_helpers import TODAY, day_in, month_ago, spend, store_forecast, user_id

FB, QUEUE = "/api/classification-feedback", "/api/review/classification-feedback"


def tx(client, h, when, amount, category, ttype="expense", desc=None):
    r = client.post("/api/transactions", headers=h, json={
        "date": when, "description": desc or f"{category} item", "amount": amount,
        "transaction_type": ttype, "category": category})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def ym_q(ym):
    return f"month={ym[1]}&year={ym[0]}"


# --- 1. Complete user + reviewer workflow ------------------------------------------------------------

def test_complete_workflow_register_to_review(client, make_user, make_reviewer, classifier_model, budget_model):
    alice, rev = make_user("alice@example.com"), make_reviewer("rev@example.com")
    assert client.get("/api/auth/me", headers=alice).json()["email"] == "alice@example.com"

    # Classification suggestion -> accepted
    s = client.post("/api/transactions/classify", headers=alice, json={"description": "swiggy dinner"}).json()
    assert s["category"] == "Food" and 0 < s["confidence"] <= 1
    assert s["alternatives"][0]["category"] == "Food" and len(s["alternatives"]) >= 2
    assert isinstance(s["requires_confirmation"], bool)
    assert (s["model_name"], s["model_version"]) == ("expense_classifier", "1.0.0")
    accepted = tx(client, alice, day_in(month_ago(0), 1), 450, s["category"], desc="swiggy dinner")
    fa = client.post(FB, headers=alice, json={"transaction_id": accepted, "final_category": "Food",
                                               "feedback_type": "accepted"}).json()

    # Classification suggestion -> overridden by the user
    s2 = client.post("/api/transactions/classify", headers=alice, json={"description": "uber ride"}).json()
    assert s2["category"] == "Transportation"
    overridden = tx(client, alice, day_in(month_ago(0), 1), 300, "Shopping", desc="uber ride")
    fo = client.post(FB, headers=alice, json={"transaction_id": overridden, "final_category": "Shopping",
                                               "feedback_type": "overridden"}).json()
    assert (fa["status"], fo["status"]) == ("pending", "pending")
    assert (fo["predicted_category"], fo["final_category"]) == ("Transportation", "Shopping")
    assert {f["id"] for f in client.get(FB, headers=alice).json()} == {fa["id"], fo["id"]}

    # History for a forecast: 3 complete months before the current one
    for k in (1, 2, 3):
        tx(client, alice, day_in(month_ago(k), 1), 50000, "Salary", "income")
        tx(client, alice, day_in(month_ago(k)), 4000 + 100 * k, "Food")
        tx(client, alice, day_in(month_ago(k), 12), 1500, "Bills")

    # Dashboard / analytics read the saved data
    summary = client.get("/api/analytics/summary", headers=alice).json()
    assert summary["total_income"] == 150000 and summary["total_expenses"] == 4100 + 4200 + 4300 + 4500 + 750
    assert summary["total_savings"] == summary["total_income"] - summary["total_expenses"]
    assert len(client.get("/api/analytics/monthly", headers=alice).json()) == 4

    # Budget -> status
    b = client.post("/api/budgets", headers=alice, json={"category": "Food", "month": TODAY.month, "year": TODAY.year,
                                                          "budget_amount": 5000})
    assert b.status_code == 201
    st = client.get("/api/budgets/status", headers=alice).json()
    food = next(c for c in st["categories"] if c["category"] == "Food")
    assert food["spent"] == 450 and food["variance"] == -4550 and food["forecast_status"] == "no_forecast"

    # The prediction model needs 4 complete months (3 lags + 1 to learn from): add the fourth
    tx(client, alice, day_in(month_ago(4)), 4000, "Food")

    # Forecast -> stored -> listed -> history -> monitoring uses it
    g = client.post("/api/predictions/generate", headers=alice).json()
    assert g["status"] == "completed" and g["model_version"] == "1.0.0" and g["history_months"] == 4
    stored = client.get("/api/predictions", headers=alice).json()
    assert {p["category"] for p in stored} >= {"Food", "Bills", "Total"}
    assert all(p["model_version"] == "1.0.0" for p in stored)
    ev = client.get("/api/predictions/evaluation", headers=alice).json()
    assert {r["status"] for r in ev["results"]} == {"pending"}       # current month not complete yet
    food = next(c for c in client.get("/api/budgets/status", headers=alice).json()["categories"]
                if c["category"] == "Food")
    assert food["predicted"] is not None and food["forecast_variance"] == pytest.approx(food["predicted"] - 5000)

    # Reviewer: sees pending, decides, decisions audited; nothing is trained
    pending = {f["id"] for f in client.get(QUEUE, headers=rev).json() if f["status"] == "pending"}
    assert {fa["id"], fo["id"]} <= pending
    assert client.get(QUEUE, headers=alice).status_code == 403
    r1 = client.post(f"{QUEUE}/{fa['id']}", headers=rev, json={"decision": "approved"}).json()
    r2 = client.post(f"{QUEUE}/{fo['id']}", headers=rev, json={"decision": "rejected", "note": "not a cab"}).json()
    assert (r1["status"], r2["status"]) == ("approved", "rejected")
    assert client.post(f"{QUEUE}/{fa['id']}", headers=rev, json={"decision": "rejected"}).status_code == 409
    with SessionLocal() as s:
        audited = {(e.target, e.result) for e in s.query(AuditEvent).filter(AuditEvent.action == "feedback.review")}
    assert {(f"feedback:{fa['id']}", "approved"), (f"feedback:{fo['id']}", "rejected")} <= audited
    model = client.get("/api/review/models", headers=rev).json()
    assert "1.0.0" in str(model)                                      # production version unchanged


# --- 2. Financial figures vs hand calculation -------------------------------------------------------

def test_financial_figures_match_hand_calculation(client, auth, db):
    ym = month_ago(2)                                    # a complete month
    tx(client, auth, day_in(ym, 1), 50000, "Salary", "income")
    tx(client, auth, day_in(ym, 5), 6000, "Food")
    tx(client, auth, day_in(ym, 6), 2500, "Bills")
    tx(client, auth, day_in(ym, 7), 1500, "Transportation")
    for cat, amount in (("Food", 5000), ("Bills", 2600), ("Transportation", 3000)):
        client.post("/api/budgets", headers=auth, json={"category": cat, "month": ym[1], "year": ym[0],
                                                         "budget_amount": amount})
    store_forecast(db, user_id(client, auth), ym, {"Food": 5500, "Bills": 2000, "Total": 9800})

    # Hand calculation: income 50 000, expenses 10 000, savings 40 000, rate 80 %
    o = client.get(f"/api/analytics/overview?{ym_q(ym)}", headers=auth).json()
    assert (o["income"], o["expenses"], o["savings"], o["savings_rate_pct"]) == (50000, 10000, 40000, 80.0)
    assert o["expense_transactions"] == 3 and o["average_transaction_amount"] == pytest.approx(3333.33)

    st = client.get(f"/api/budgets/status?{ym_q(ym)}", headers=auth).json()
    rows = {c["category"]: c for c in st["categories"]}
    # Budget variance = actual - budget; utilisation = actual / budget * 100
    assert (rows["Food"]["variance"], rows["Food"]["utilization_percentage"], rows["Food"]["status"]) == (1000, 120.0, "exceeded")
    assert (rows["Bills"]["variance"], rows["Bills"]["status"]) == (-100, "near_limit")
    assert rows["Bills"]["utilization_percentage"] == pytest.approx(96.15, abs=0.01)
    assert (rows["Transportation"]["variance"], rows["Transportation"]["status"]) == (-1500, "normal")
    # Forecast variance = forecast - budget
    assert (rows["Food"]["forecast_variance"], rows["Food"]["forecast_status"]) == (500, "forecast_above_budget")
    assert (rows["Bills"]["forecast_variance"], rows["Bills"]["forecast_status"]) == (-600, "forecast_within_budget")
    assert rows["Transportation"]["forecast_status"] == "no_forecast"
    t = st["totals"]
    assert (t["budget"], t["spent"], t["variance"]) == (10600, 10000, -600)

    # Forecast error = actual - predicted; % error = |error| / actual * 100
    ev = {r["category"]: r for r in client.get("/api/predictions/evaluation", headers=auth).json()["results"]}
    assert (ev["Food"]["actual_amount"], ev["Food"]["error"], ev["Food"]["absolute_error"]) == (6000, 500, 500)
    assert ev["Food"]["percentage_error"] == pytest.approx(8.33, abs=0.01)
    assert (ev["Total"]["actual_amount"], ev["Total"]["error"]) == (10000, 200)

    # Zero income: savings rate undefined, not a division error
    z = month_ago(4)
    tx(client, auth, day_in(z), 700, "Food")
    oz = client.get(f"/api/analytics/overview?{ym_q(z)}", headers=auth).json()
    assert (oz["income"], oz["savings"], oz["savings_rate_pct"]) == (0, -700, None)


# --- 3. Edge cases ----------------------------------------------------------------------------------

@pytest.mark.parametrize("amount,code", [(0, 422), (-5, 422), (0.001, 422), (0.01, 201), (9_999_999_999.99, 201),
                                         (10_000_000_000, 422)])
def test_transaction_amount_bounds(client, auth, amount, code):
    r = client.post("/api/transactions", headers=auth, json={"date": "2026-01-15", "description": "x", "amount": amount,
                                                              "transaction_type": "expense", "category": "Food"})
    assert r.status_code == code, r.text


@pytest.mark.parametrize("when,code", [("2024-02-29", 201), ("2023-02-29", 422), ("2025-12-31", 201),
                                       ("2026-01-01", 201), ("1999-01-01", 201), ("2030-06-01", 201)])
def test_transaction_dates(client, auth, when, code):
    r = client.post("/api/transactions", headers=auth, json={"date": when, "description": "x", "amount": 10,
                                                              "transaction_type": "expense", "category": "Food"})
    assert r.status_code == code, r.text


def test_descriptions_and_budgets_follow_schema(client, auth):
    for desc in ("", "   "):
        r = client.post("/api/transactions", headers=auth, json={"date": "2026-01-15", "description": desc,
                                                                  "amount": 10, "transaction_type": "expense", "category": "Food"})
        assert r.status_code == 422
    r = client.post("/api/budgets", headers=auth, json={"category": "Food", "month": 1, "year": 2026, "budget_amount": 0})
    assert r.status_code == 422                          # budgets must be positive (existing rule)
    st = client.get("/api/budgets/status?month=1&year=2026", headers=auth).json()
    assert st["categories"] == [] and st["totals"] is None   # no budget


def test_year_boundary_and_same_day_transactions(client, auth):
    tx(client, auth, "2025-12-31", 100, "Food")
    tx(client, auth, "2025-12-31", 50, "Food")
    tx(client, auth, "2026-01-01", 70, "Food")
    months = {(m["year"], m["month"]): m["expenses"]
              for m in client.get("/api/analytics/monthly?start_date=2025-12-01&end_date=2026-01-31", headers=auth).json()}
    assert months == {(2025, 12): 150, (2026, 1): 70}


def test_forecast_history_rules(client, auth, budget_model, db):
    uid = user_id(client, auth)
    gen = lambda: client.post("/api/predictions/generate", headers=auth).json()  # noqa: E731
    assert gen()["status"] == "insufficient_history"                    # no transactions
    spend(client, auth, day_in(month_ago(3)), 900, "Food")
    assert gen()["status"] == "insufficient_history"                    # last month not logged: not consecutive
    spend(client, auth, day_in(month_ago(1)), 900, "Food")
    assert gen()["status"] == "completed"                               # one logged month right before is enough
    spend(client, auth, day_in(month_ago(2)), 50000, "Salary", "income")   # income-only month is logged
    assert gen()["status"] == "completed"

    series = prediction_service.user_category_series(db, uid, pd.Period(TODAY, freq="M"))
    food = series[series["category"] == "Food"].set_index("period")["amount"]
    assert food[pd.Period(f"{month_ago(2)[0]}-{month_ago(2)[1]:02d}")] == 0   # active month, no Food = 0
    spend(client, auth, day_in(month_ago(6)), 900, "Food")
    series = prediction_service.user_category_series(db, uid, pd.Period(TODAY, freq="M"))
    food = series[series["category"] == "Food"].set_index("period")["amount"]
    assert pd.isna(food[pd.Period(f"{month_ago(5)[0]}-{month_ago(5)[1]:02d}")])  # unlogged month = NaN, not 0


# --- 4. Two users, every list endpoint ---------------------------------------------------------------

def test_two_users_see_only_their_own_data(client, make_user, db, classifier_model):
    a, b = make_user("a@example.com"), make_user("b@example.com")
    ids = {}
    for h, amount in ((a, 111), (b, 222)):
        uid = user_id(client, h)
        tid = tx(client, h, day_in(month_ago(1)), amount, "Food", desc="swiggy dinner")
        bid = client.post("/api/budgets", headers=h, json={"category": "Food", "month": TODAY.month,
                                                            "year": TODAY.year, "budget_amount": amount}).json()["id"]
        client.post(FB, headers=h, json={"transaction_id": tid, "final_category": "Food", "feedback_type": "accepted"})
        store_forecast(db, uid, month_ago(0), {"Food": amount, "Total": amount})
        ids[uid] = (tid, bid)
    (ua, (ta, ba)), (ub, (tb, bb)) = ids.items()

    def only(headers, path, uid=None, field="user_id"):
        rows = client.get(path, headers=headers).json()
        return rows and all(r[field] == uid for r in rows) if field else rows

    assert only(a, "/api/transactions", ua) and only(b, "/api/transactions", ub)
    assert only(a, "/api/budgets", ua) and only(b, "/api/budgets", ub)
    assert {p["predicted_amount"] for p in client.get("/api/predictions", headers=a).json()} == {111}
    assert [f["transaction_id"] for f in client.get(FB, headers=a).json()] == [ta]
    assert client.get("/api/analytics/summary", headers=a).json()["total_expenses"] == 111
    assert client.get("/api/analytics/summary", headers=b).json()["total_expenses"] == 222
    assert [c["budget"] for c in client.get("/api/budgets/status", headers=a).json()["categories"]] == [111]
    # direct URLs to the other user's records
    assert client.get(f"/api/transactions/{tb}", headers=a).status_code == 404
    assert client.put(f"/api/budgets/{bb}", headers=a, json={"category": "Food", "month": TODAY.month,
                                                             "year": TODAY.year, "budget_amount": 1}).status_code == 404
    assert client.delete(f"/api/transactions/{tb}", headers=a).status_code == 404
    assert client.get(f"/api/transactions/{tb}", headers=b).json()["amount"] == 222   # untouched

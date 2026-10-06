from datetime import date


def _txn(client, headers, d, amount, ttype, category):
    r = client.post("/api/transactions", headers=headers, json={
        "date": d, "description": "x", "amount": amount, "transaction_type": ttype, "category": category,
    })
    assert r.status_code == 201, r.text


def test_analytics_empty(client, auth):
    s = client.get("/api/analytics/summary", headers=auth).json()
    assert s == {"total_income": 0, "total_expenses": 0, "total_savings": 0,
                 "current_month_budget": 0, "top_spending_category": None}
    assert client.get("/api/analytics/monthly", headers=auth).json() == []
    assert client.get("/api/analytics/categories", headers=auth).json() == []


def test_analytics_aggregates_only_own_data(client, auth, make_user):
    _txn(client, auth, "2026-08-01", 3000, "income", "Salary")
    _txn(client, auth, "2026-08-10", 100.10, "expense", "Food")
    _txn(client, auth, "2026-09-05", 800, "expense", "Rent")
    _txn(client, auth, "2026-09-06", 20.20, "expense", "Food")
    bob = make_user("bob@example.com")
    _txn(client, bob, "2026-09-01", 99999, "expense", "Shopping")
    today = date.today()
    client.post("/api/budgets", headers=auth, json={
        "category": "Food", "month": today.month, "year": today.year, "budget_amount": 400})

    s = client.get("/api/analytics/summary", headers=auth).json()
    assert s["total_income"] == 3000
    assert s["total_expenses"] == 920.30
    assert s["total_savings"] == 2079.70
    assert s["current_month_budget"] == 400
    assert s["top_spending_category"] == "Rent"

    monthly = client.get("/api/analytics/monthly", headers=auth).json()
    assert monthly == [
        {"year": 2026, "month": 8, "income": 3000, "expenses": 100.10},
        {"year": 2026, "month": 9, "income": 0, "expenses": 820.20},
    ]

    cats = client.get("/api/analytics/categories", headers=auth).json()
    assert cats == [{"category": "Rent", "total": 800}, {"category": "Food", "total": 120.30}]

    sept = client.get("/api/analytics/summary", params={"start_date": "2026-09-01"}, headers=auth).json()
    assert sept["total_income"] == 0 and sept["total_expenses"] == 820.20


def test_predictions_never_fabricated_without_history(client, auth, budget_model):
    # Phase 1 returned a placeholder; with a real model, a user without history still gets no
    # numbers (no zero placeholders) and nothing is stored.
    assert client.get("/api/predictions", headers=auth).json() == []
    r = client.post("/api/predictions/generate", headers=auth)
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "insufficient_history"
    assert body["predictions"] == [] and body["total_predicted_amount"] is None
    assert client.get("/api/predictions", headers=auth).json() == []


def test_analytics_and_predictions_require_auth(client):
    for path in ("/api/analytics/summary", "/api/analytics/monthly", "/api/analytics/categories", "/api/predictions"):
        assert client.get(path).status_code == 401
    assert client.post("/api/predictions/generate").status_code == 401

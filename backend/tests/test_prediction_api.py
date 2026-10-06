from datetime import date

import pandas as pd
import pytest

from app.services import prediction_service

GEN, LIST = "/api/predictions/generate", "/api/predictions"
THIS_MONTH = pd.Period(date.today(), "M")


def add(client, headers, months_back, amount, category, ttype="expense"):
    p = THIS_MONTH - months_back
    r = client.post("/api/transactions", headers=headers, json={
        "date": f"{p.year}-{p.month:02d}-10", "description": f"{category} spend", "amount": amount,
        "transaction_type": ttype, "category": category})
    assert r.status_code == 201, r.text


def add_history(client, headers, months: int, scale: float = 1.0):
    for k in range(1, months + 1):
        add(client, headers, k, 5000 * scale, "Food")
        add(client, headers, k, 2000 * scale, "Transportation")
        add(client, headers, k, 50000, "Salary", "income")


def test_generate_and_persist(client, auth, budget_model):
    add_history(client, auth, 4)
    r = client.post(GEN, headers=auth)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "completed"
    assert (body["prediction_month"], body["prediction_year"]) == (THIS_MONTH.month, THIS_MONTH.year)
    assert {p["category"] for p in body["predictions"]} == {"Food", "Transportation"}   # never Salary
    assert all(p["predicted_amount"] >= 0 for p in body["predictions"])
    assert body["total_predicted_amount"] > 0
    assert body["model_name"] == "budget_predictor" and body["model_version"] == "1.0.0"
    assert body["model_type"] == "random_forest_per_category"      # trained here, on this user's data
    assert body["history_months"] == 4 and body["min_history_months"] == 1

    stored = client.get(LIST, headers=auth).json()
    assert {p["category"] for p in stored} == {"Food", "Transportation", "Total"}
    assert len({p["created_at"] for p in stored}) == 1       # one run
    total = next(p for p in stored if p["category"] == "Total")
    assert total["predicted_amount"] == body["total_predicted_amount"]


def test_runs_are_appended_not_overwritten(client, auth, budget_model):
    add_history(client, auth, 4)
    client.post(GEN, headers=auth)
    client.post(GEN, headers=auth)
    stored = client.get(LIST, headers=auth).json()
    assert len(stored) == 6 and len({p["created_at"] for p in stored}) == 2


def test_insufficient_history_returns_no_numbers_and_stores_nothing(client, auth, budget_model):
    add(client, auth, 2, 5000, "Food")     # last month is missing: not consecutive
    add(client, auth, 0, 9999, "Food")     # the in-progress month never counts as history
    body = client.post(GEN, headers=auth).json()
    assert body["status"] == "insufficient_history"
    assert body["predictions"] == [] and body["total_predicted_amount"] is None
    assert body["history_months"] == 1 and body["min_history_months"] == 1
    assert "Not enough historical data" in body["message"]
    assert client.get(LIST, headers=auth).json() == []


def test_new_user_gets_insufficient_history(client, auth, budget_model):
    body = client.post(GEN, headers=auth).json()
    assert body["status"] == "insufficient_history" and body["history_months"] == 0


def test_min_history_is_configurable(client, auth, budget_model, monkeypatch):
    from app.core.config import get_settings

    add_history(client, auth, 4)
    monkeypatch.setattr(get_settings(), "PREDICTION_MIN_HISTORY_MONTHS", 6)
    body = client.post(GEN, headers=auth).json()
    assert body["status"] == "insufficient_history" and body["min_history_months"] == 6


def test_model_unavailable_is_distinct_from_insufficient_data(client, auth, no_budget_model):
    add_history(client, auth, 4)
    r = client.post(GEN, headers=auth)
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "service_unavailable"
    assert client.get(LIST, headers=auth).status_code == 200   # history still readable


def test_prediction_failure_is_contained(client, auth, budget_model, monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("internal detail")

    from app.ml.prediction.per_category_predictor import PerCategoryPredictor
    monkeypatch.setattr(PerCategoryPredictor, "predict", boom)
    add_history(client, auth, 4)
    r = client.post(GEN, headers=auth)
    assert r.status_code == 503 and "internal detail" not in r.text


def test_user_isolation(client, auth, make_user, budget_model):
    add_history(client, auth, 4)
    alone = client.post(GEN, headers=auth).json()
    bob = make_user("bob@example.com")
    add_history(client, bob, 6, scale=50)                       # huge spender
    with_bob = client.post(GEN, headers=auth).json()
    strip = lambda b: [(p["category"], p["predicted_amount"]) for p in b["predictions"]]  # noqa: E731
    assert strip(alone) == strip(with_bob)                       # Bob's data never reaches Alice's forecast
    assert alone["total_predicted_amount"] == with_bob["total_predicted_amount"]
    assert client.get(LIST, headers=bob).json() == []            # and Bob can't see Alice's forecasts


def test_list_filters(client, auth, budget_model):
    add_history(client, auth, 4)
    client.post(GEN, headers=auth)
    m, y = THIS_MONTH.month, THIS_MONTH.year
    assert len(client.get(LIST, params={"month": m, "year": y}, headers=auth).json()) == 3
    assert [p["category"] for p in client.get(LIST, params={"category": "Total"}, headers=auth).json()] == ["Total"]
    assert client.get(LIST, params={"year": y + 1}, headers=auth).json() == []


@pytest.mark.parametrize("params", [{"month": 13}, {"month": 0}, {"year": 1999}, {"category": "x" * 51}, {"month": "abc"}])
def test_invalid_list_queries(client, auth, params):
    r = client.get(LIST, params=params, headers=auth)
    assert r.status_code == 422 and r.json()["error"]["code"] == "validation_error"


def test_requires_login(client):
    assert client.post(GEN).status_code == 401
    assert client.get(LIST).status_code == 401

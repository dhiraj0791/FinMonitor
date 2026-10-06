from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pandas as pd
import pytest

from app.ml.preprocessing.feature_engineering import monthly_category_series
from app.models import Prediction, Transaction, User
from app.repositories.transaction_repository import monthly_actuals
from app.services import forecast_evaluation_service as evaluation
from app.services import prediction_service
from app.utils.periods import month_bounds, month_status, shift_month
from tests.monitoring_helpers import TODAY, day_in, month_ago, spend, store_forecast, user_id

EVAL, SUMMARY = "/api/predictions/evaluation", "/api/predictions/evaluation/summary"
LAST, PREV, NOW = month_ago(1), month_ago(2), month_ago(0)


def by_cat(body, category):
    return next(r for r in body["results"] if r["category"] == category)


# --- Month rules -----------------------------------------------------------------------------

def test_month_arithmetic_across_year_boundary():
    assert shift_month(2026, 12, 1) == (2027, 1)
    assert shift_month(2027, 1, -1) == (2026, 12)
    assert shift_month(2026, 1, -13) == (2024, 12)
    assert month_bounds(2026, 12) == (date(2026, 12, 1), date(2027, 1, 1))


def test_month_is_complete_only_after_its_last_day():
    assert month_status(2026, 10, date(2026, 10, 20)) == "in_progress"
    assert month_status(2026, 10, date(2026, 10, 31)) == "in_progress"   # last day: still running
    assert month_status(2026, 10, date(2026, 11, 1)) == "complete"
    assert month_status(2026, 12, date(2027, 1, 1)) == "complete"
    assert month_status(2027, 1, date(2026, 12, 31)) == "future"


# --- Actual spending -----------------------------------------------------------------------------

def _user(db, email):
    u = User(name="x", email=email, password_hash="x")
    db.add(u)
    db.commit()
    return u.id


def _tx(db, uid, d, amount, category, ttype="expense"):
    db.add(Transaction(user_id=uid, date=d, description="x", amount=Decimal(str(amount)),
                       transaction_type=ttype, category=category))
    db.commit()


def test_actual_spending_rules(db):
    a, b = _user(db, "a@x.com"), _user(db, "b@x.com")
    _tx(db, a, date(2026, 8, 5), 100.10, "Food")
    _tx(db, a, date(2026, 8, 20), 50, "Food")
    _tx(db, a, date(2026, 8, 1), 90000, "Salary", "income")      # income: excluded
    _tx(db, a, date(2026, 8, 2), 10, "Salary")                   # Salary labelled expense: excluded
    _tx(db, a, date(2026, 8, 3), 500, "Investment", "income")    # investment income: excluded
    _tx(db, a, date(2026, 9, 1), 40, "Food")                     # other month
    _tx(db, a, date(2026, 10, 1), 1, "Food")                     # income-only month check below
    _tx(db, a, date(2026, 11, 2), 7, "Salary", "income")
    _tx(db, b, date(2026, 8, 5), 9999, "Food")                   # other user
    act = monthly_actuals(db, a, date(2026, 8, 1), date(2026, 12, 1), as_of=date(2026, 12, 1))
    assert act.spending[(2026, 8, "Food")] == Decimal("150.10")
    assert act.total(2026, 8) == Decimal("150.10")
    assert (2026, 8, "Salary") not in act.spending and (2026, 8, "Investment") not in act.spending
    assert (2026, 11) in act.logged_months           # income-only month is still a logged month
    future = monthly_actuals(db, a, date(2026, 8, 1), date(2026, 12, 1), as_of=date(2026, 8, 10))
    assert future.spending[(2026, 8, "Food")] == Decimal("100.10")   # future-dated entries ignored


def test_actual_spending_matches_phase3_series(db):
    """Forecasts are scored on exactly what Phase 3 modelled."""
    uid = _user(db, "c@x.com")
    rows = [(date(2026, 1, 3), 120, "Food", "expense"), (date(2026, 1, 9), 30, "Bills", "expense"),
            (date(2026, 2, 1), 5000, "Salary", "income"), (date(2026, 3, 4), 70, "Food", "expense")]
    for d, a, c, t in rows:
        _tx(db, uid, d, a, c, t)
    series = monthly_category_series(pd.DataFrame(
        [{"date": pd.Timestamp(d), "amount": a, "category": c, "transaction_type": t} for d, a, c, t in rows]))
    act = monthly_actuals(db, uid, date(2026, 1, 1), date(2026, 4, 1), as_of=date(2026, 4, 1))
    for r in series.itertuples():
        assert float(act.spending.get((r.period.year, r.period.month, r.category), 0)) == r.amount


# --- Matching and errors (API) -------------------------------------------------------------

def test_matching_requires_same_user_category_month_year(client, auth, make_user, db):
    uid = user_id(client, auth)
    store_forecast(db, uid, LAST, {"Food": 7200, "Total": 9000})
    spend(client, auth, day_in(LAST), 7600, "Food")
    spend(client, auth, day_in(LAST, 11), 300, "Shopping")        # other category, same month
    spend(client, auth, day_in(PREV), 5000, "Food")               # same category, other month
    other = make_user("bob@example.com")
    spend(client, other, day_in(LAST), 9999, "Food")              # same category+month, other user
    r = client.get(EVAL, headers=auth).json()
    food = by_cat(r, "Food")
    assert food["status"] == "evaluated"
    assert (food["predicted_amount"], food["actual_amount"]) == (7200, 7600)
    assert food["error"] == 400 and food["absolute_error"] == 400   # positive: spent more than forecast
    assert food["percentage_error"] == pytest.approx(5.26, abs=0.01)
    total = by_cat(r, "Total")
    assert total["actual_amount"] == 7900          # Food + Shopping; Bob excluded; no double counting
    assert total["error"] == -1100                 # negative: spent less than forecast


@pytest.mark.parametrize("predicted,actual,error,pct", [
    (100, 150, 50, 33.33),     # positive
    (150, 100, -50, 50.0),     # negative
    (100, 100, 0, 0.0),        # zero
    (80, 0, -80, None),        # actual 0: no division by zero
    (0, 60, 60, 100.0),        # predicted 0
])
def test_error_cases(client, auth, db, predicted, actual, error, pct):
    uid = user_id(client, auth)
    store_forecast(db, uid, LAST, {"Food": predicted})
    spend(client, auth, day_in(LAST), 5, "Bills")      # month is logged
    if actual:
        spend(client, auth, day_in(LAST), actual, "Food")
    food = by_cat(client.get(EVAL, headers=auth).json(), "Food")
    assert food["actual_amount"] == actual and food["error"] == error and food["absolute_error"] == abs(error)
    assert food["percentage_error"] == (pytest.approx(pct, abs=0.01) if pct is not None else None)


def test_unfinished_month_is_pending_without_actual(client, auth, db):
    uid = user_id(client, auth)
    store_forecast(db, uid, NOW, {"Food": 7000, "Total": 9000})
    spend(client, auth, TODAY.isoformat(), 3000, "Food")
    for row in client.get(EVAL, headers=auth).json()["results"]:
        assert row["status"] == "pending"
        assert row["actual_amount"] is None and row["error"] is None
    assert client.get(SUMMARY, headers=auth).json()["forecasts_considered"] == 0


def test_completed_month_without_any_transactions_is_no_data(client, auth, db):
    uid = user_id(client, auth)
    store_forecast(db, uid, LAST, {"Food": 7000})
    row = client.get(EVAL, headers=auth).json()["results"][0]
    assert row["status"] == "no_data" and row["actual_amount"] is None


def test_historical_model_version_is_preserved(client, auth, db, budget_model, monkeypatch):
    uid = user_id(client, auth)
    store_forecast(db, uid, LAST, {"Food": 100}, version="1.0.0")
    spend(client, auth, day_in(LAST), 120, "Food")
    # A newer production model is now serving (the in-memory copy the service loaded).
    monkeypatch.setattr(prediction_service.current_predictor(), "version", "1.1.0")
    for k in (1, 2, 3, 4):
        spend(client, auth, day_in(month_ago(k), 12), 50, "Bills")
    assert client.post("/api/predictions/generate", headers=auth).json()["model_version"] == "1.1.0"
    rows = client.get(EVAL, params={"month": LAST[1], "year": LAST[0]}, headers=auth).json()["results"]
    assert [r["model_version"] for r in rows] == ["1.0.0"]
    assert {r["model_version"] for r in client.get(EVAL, headers=auth).json()["results"]} == {"1.0.0", "1.1.0"}
    only_old = client.get(EVAL, params={"model_version": "1.0.0"}, headers=auth).json()["results"]
    assert len(only_old) == 1


def test_real_generated_forecast_is_evaluated_after_the_month_ends(db, budget_model):
    """Integration: Phase 3 generate (as if run last month) -> month ends -> evaluated."""
    uid = _user(db, "real@x.com")
    for k in range(2, 6):                               # history before last month
        _tx(db, uid, date(*month_ago(k), 10), 5000 + 100 * k, "Food")
    resp = prediction_service.generate(db, uid, today=date(*LAST, 5))
    assert resp.status == "completed"
    _tx(db, uid, date(*LAST, 15), 5300, "Food")         # what actually happened last month
    rows = {r.category: r for r in evaluation.evaluate(db, uid).results}
    assert rows["Food"].status == "evaluated" and rows["Food"].actual_amount == Decimal("5300")
    assert rows["Food"].error == Decimal("5300") - rows["Food"].predicted_amount
    assert rows["Food"].model_version == budget_model.version


def test_year_boundary_forecast_and_evaluation(db, budget_model):
    uid = _user(db, "ny@x.com")
    for m in (8, 9, 10, 11):
        _tx(db, uid, date(2026, m, 10), 4000, "Food")
    resp = prediction_service.generate(db, uid, today=date(2026, 12, 2))
    assert (resp.prediction_year, resp.prediction_month) == (2026, 12)
    _tx(db, uid, date(2026, 12, 31), 4100, "Food")
    _tx(db, uid, date(2027, 1, 1), 9999, "Food")        # must not leak into December
    store_forecast(db, uid, (2027, 1), {"Food": 4000})
    rows = evaluation.evaluate(db, uid, today=date(2027, 1, 15)).results
    dec = next(r for r in rows if (r.prediction_year, r.prediction_month, r.category) == (2026, 12, "Food"))
    jan = next(r for r in rows if (r.prediction_year, r.prediction_month) == (2027, 1))
    assert dec.status == "evaluated" and dec.actual_amount == Decimal("4100")
    assert jan.status == "pending"
    nxt = prediction_service.generate(db, uid, today=date(2027, 1, 3))
    assert (nxt.prediction_year, nxt.prediction_month) == (2027, 1)


# --- Summary -------------------------------------------------------------------------------

def test_summary_metrics_latest_run_and_level_separation(client, auth, db):
    uid = user_id(client, auth)
    old = datetime.now(timezone.utc) - timedelta(days=40)
    store_forecast(db, uid, PREV, {"Food": 1, "Total": 1}, created=old)            # superseded run
    store_forecast(db, uid, PREV, {"Food": 100, "Total": 300})
    store_forecast(db, uid, LAST, {"Food": 200, "Bills": 50, "Total": 260})
    store_forecast(db, uid, NOW, {"Food": 999, "Total": 999})                       # pending: ignored
    spend(client, auth, day_in(PREV), 130, "Food")      # +30
    spend(client, auth, day_in(PREV), 170, "Bills")     # Total actual 300 -> 0
    spend(client, auth, day_in(LAST), 160, "Food")      # -40
    spend(client, auth, day_in(LAST), 50, "Bills")      # 0 ; Total actual 210 -> -50
    s = client.get(SUMMARY, headers=auth).json()
    assert s["source"] == "stored_forecasts_vs_actual_spending" and "synthetic" in s["note"]
    assert s["forecasts_considered"] == 5
    cat, tot = s["category_level"], s["total_level"]
    assert cat["n"] == 3 and cat["mae"] == pytest.approx(70 / 3, abs=0.01)
    assert cat["rmse"] == pytest.approx(((30**2 + 40**2 + 0) / 3) ** 0.5, abs=0.01)
    assert cat["mean_error"] == pytest.approx(-10 / 3, abs=0.01)
    assert tot["n"] == 2 and tot["mae"] == 25 and tot["mean_error"] == -25
    assert s["model_versions"] == ["1.0.0"]


def test_summary_empty(client, auth):
    s = client.get(SUMMARY, headers=auth).json()
    assert s["forecasts_considered"] == 0 and s["category_level"] is None and s["total_level"] is None
    assert client.get(EVAL, headers=auth).json()["results"] == []


# --- API validation and isolation ------------------------------------------------------------

@pytest.mark.parametrize("params", [{"month": 13}, {"month": 0}, {"year": 1999}, {"year": 2101},
                                    {"category": "Salary"}, {"category": "Groceries"},
                                    {"model_version": "latest"}, {"model_version": "../1"}])
def test_invalid_evaluation_queries(client, auth, params):
    r = client.get(EVAL, params=params, headers=auth)
    assert r.status_code == 422 and r.json()["error"]["code"] == "validation_error"


def test_filters(client, auth, db):
    uid = user_id(client, auth)
    store_forecast(db, uid, LAST, {"Food": 1, "Bills": 2, "Total": 3})
    store_forecast(db, uid, PREV, {"Food": 1, "Total": 1})
    assert len(client.get(EVAL, params={"month": LAST[1], "year": LAST[0]}, headers=auth).json()["results"]) == 3
    assert [r["category"] for r in client.get(EVAL, params={"category": "Total"}, headers=auth).json()["results"]] == ["Total", "Total"]


def test_requires_login(client):
    assert client.get(EVAL).status_code == 401
    assert client.get(SUMMARY).status_code == 401


def test_users_never_see_each_others_evaluations(client, auth, make_user, db):
    uid = user_id(client, auth)
    store_forecast(db, uid, LAST, {"Food": 7200})
    spend(client, auth, day_in(LAST), 7600, "Food")
    bob = make_user("bob@example.com")
    assert client.get(EVAL, headers=bob).json()["results"] == []
    assert client.get(SUMMARY, headers=bob).json()["forecasts_considered"] == 0
    assert client.get("/api/predictions", headers=bob).json() == []

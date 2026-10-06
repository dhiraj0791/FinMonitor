"""Phase 8: performance guarantees that are deterministic (no timing assertions).

* Query counts do not grow with the amount of data (no N+1).
* Each optimisation returns exactly what the code it replaced returned.
* Optimised paths still read only the requesting user's data.
* List responses stay bounded.
"""

import copy
import random
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

import pandas as pd
import pytest
from sqlalchemy import event

from app.core.database import engine
from app.insights import recurring
from app.ml.preprocessing.feature_engineering import monthly_category_series
from app.models import Budget, Transaction
from app.repositories import prediction_repository, transaction_repository
from app.services import budget_monitoring_service, insights_service, prediction_service
from app.utils.periods import shift_month
from tests.ml_fixtures import synthetic_series, trained_predictor
from tests.monitoring_helpers import TODAY, store_forecast, user_id

CATS = ["Food", "Transportation", "Bills", "Shopping", "Entertainment"]


@contextmanager
def count_queries():
    n = [0]

    def before(*_):
        n[0] += 1

    event.listen(engine, "before_cursor_execute", before)
    try:
        yield n
    finally:
        event.remove(engine, "before_cursor_execute", before)


def seed(db, uid: int, n: int, months: int = 14, seed: int = 0) -> None:
    """n random expenses over the last `months` months, a monthly salary, a skipped (unlogged) month."""
    rng = random.Random(seed)
    skipped = shift_month(TODAY.year, TODAY.month, -5)
    rows = []
    for k in range(months):
        y, m = shift_month(TODAY.year, TODAY.month, -k)
        if (y, m) != skipped:
            rows.append(Transaction(user_id=uid, date=date(y, m, 1), description="salary", amount=Decimal("50000"),
                                    transaction_type="income", category="Salary"))
    for i in range(n):
        y, m = shift_month(TODAY.year, TODAY.month, -rng.randrange(months))
        if (y, m) == skipped:
            continue
        rows.append(Transaction(user_id=uid, date=date(y, m, rng.randint(1, 28)), description=f"shop {i % 7}",
                                amount=Decimal(f"{rng.uniform(10, 900):.2f}"), transaction_type="expense",
                                category=rng.choice(CATS)))
    db.add_all(rows)
    db.commit()


def seed_budgets(db, uid: int, months: int) -> None:
    for k in range(months):
        y, m = shift_month(TODAY.year, TODAY.month, -k)
        db.add_all([Budget(user_id=uid, category=c, month=m, year=y, budget_amount=Decimal("3000")) for c in CATS[:3]])
    db.commit()


# --- Query counts do not grow with data --------------------------------------------------------------

DATA_ENDPOINTS = [
    "/api/transactions", "/api/analytics/summary", "/api/analytics/monthly", "/api/analytics/categories",
    "/api/analytics/overview", "/api/analytics/trends?months=12", "/api/analytics/recurring",
    "/api/analytics/anomalies", "/api/analytics/budget-history?months=12", "/api/budgets/status", "/api/budgets",
    "/api/predictions", "/api/predictions/evaluation", "/api/predictions/evaluation/summary",
]


def _queries(client, headers, path) -> int:
    with count_queries() as n:
        r = client.get(path, headers=headers)
    assert r.status_code == 200, (path, r.text)
    return n[0]


def test_query_counts_do_not_grow_with_data_volume(client, make_user, db):
    small, large = make_user("small@example.com"), make_user("large@example.com")
    for headers, n in ((small, 20), (large, 600)):
        uid = user_id(client, headers)
        seed(db, uid, n)
        seed_budgets(db, uid, 12)
        for k in range(1, 7):
            store_forecast(db, uid, shift_month(TODAY.year, TODAY.month, -k), {"Food": 1000, "Total": 5000})
    for path in DATA_ENDPOINTS:
        assert _queries(client, small, path) == _queries(client, large, path), path


def test_budget_history_query_count_is_constant_in_months(client, auth, db):
    uid = user_id(client, auth)
    seed(db, uid, 200, months=24)
    seed_budgets(db, uid, 24)
    counts = {m: _queries(client, auth, f"/api/analytics/budget-history?months={m}") for m in (1, 6, 24)}
    assert counts[1] == counts[6] == counts[24], counts      # was 4 queries per month before Phase 8


def test_transaction_list_is_bounded(client, auth):
    assert client.get("/api/transactions?limit=501", headers=auth).status_code == 422
    assert client.get("/api/analytics/budget-history?months=25", headers=auth).status_code == 422
    assert client.get("/api/analytics/trends?months=37", headers=auth).status_code == 422


# --- Optimisations return exactly the previous results ----------------------------------------------

def _raw_series(db, uid: int, target: pd.Period) -> pd.DataFrame:
    """The pre-Phase-8 path: every transaction loaded, then aggregated in pandas."""
    rows = transaction_repository.history_before(db, uid, target.start_time.date())
    df = pd.DataFrame(rows, columns=["date", "amount", "transaction_type", "category"])
    df = df.assign(date=pd.to_datetime(df["date"]), amount=df["amount"].astype(float), user_id=uid)
    return monthly_category_series(df, end_period=target - 1)


def test_sql_aggregated_series_equals_raw_transaction_series(db, client, auth):
    uid = user_id(client, auth)
    seed(db, uid, 800)
    for back in (0, 1, 4, 6):    # includes a target right after the unlogged month
        target = pd.Period(TODAY, freq="M") - back
        fast = prediction_service.user_category_series(db, uid, target)
        pd.testing.assert_frame_equal(fast.reset_index(drop=True), _raw_series(db, uid, target).reset_index(drop=True))


def test_aggregated_series_for_user_without_transactions(db, client, auth):
    series = prediction_service.user_category_series(db, user_id(client, auth), pd.Period(TODAY, freq="M"))
    assert series.empty


def test_single_threaded_prediction_is_identical():
    parallel = copy.deepcopy(trained_predictor())
    single = copy.deepcopy(parallel)
    single.use_single_thread()
    history = synthetic_series()
    history = history[history["user_id"] == 1]
    a, b = parallel.predict(history, pd.Period("2026-01")), single.predict(history, pd.Period("2026-01"))
    assert a.categories.keys() == b.categories.keys()
    assert all(round(a.categories[c], 2) == round(b.categories[c], 2) for c in a.categories)
    assert round(a.total, 2) == round(b.total, 2)


def test_budget_history_equals_per_month_status(db, client, auth):
    uid = user_id(client, auth)
    seed(db, uid, 300, months=12)
    seed_budgets(db, uid, 12)
    old = datetime.now(timezone.utc) - timedelta(days=3)
    for k in range(0, 12, 2):    # two runs for some months: only the latest may count
        ym = shift_month(TODAY.year, TODAY.month, -k)
        store_forecast(db, uid, ym, {"Food": 900, "Bills": 100, "Total": 4000}, created=old)
        store_forecast(db, uid, ym, {"Food": 1200, "Total": 5000})
    history = insights_service.budget_history(db, uid, months=12, today=TODAY)
    assert len(history) == 12
    for h in history:
        st = budget_monitoring_service.status(db, uid, h.month, h.year, today=TODAY)
        assert (h.budget, h.actual, h.utilization_percentage, h.period_status) == (
            st.totals.budget, st.totals.spent, st.totals.utilization_percentage, st.period_status)
        assert h.categories_exceeded == sum(1 for c in st.categories if c.status == "exceeded")


def test_latest_runs_in_window_matches_latest_run(db, client, auth):
    uid = user_id(client, auth)
    old = datetime.now(timezone.utc) - timedelta(days=1)
    for k in range(4):
        ym = shift_month(TODAY.year, TODAY.month, -k)
        store_forecast(db, uid, ym, {"Food": 1, "Total": 2}, created=old)
        if k % 2:
            store_forecast(db, uid, ym, {"Food": 3, "Bills": 4, "Total": 7})
    first, last = shift_month(TODAY.year, TODAY.month, -3), (TODAY.year, TODAY.month)
    runs = prediction_repository.latest_runs_in_window(db, uid, first, last)
    for k in range(4):
        y, m = shift_month(TODAY.year, TODAY.month, -k)
        expected = prediction_repository.latest_run(db, uid, m, y)
        assert sorted(p.id for p in runs[(y, m)]) == sorted(p.id for p in expected)


def test_recurring_memo_does_not_change_detection():
    expenses = [recurring.Expense(date(2026, m, 5), desc, Decimal("649"), "Entertainment")
                for m in range(1, 7) for desc in (f"NETFLIX.COM {m:02d}", "Netflix subscription")]
    first, second = recurring.detect(expenses), recurring.detect(list(reversed(expenses)))
    assert [r.__dict__ for r in first] == [r.__dict__ for r in second]


# --- Optimised paths stay per-user --------------------------------------------------------------------

def test_optimised_paths_ignore_other_users(db, client, make_user):
    me, other = make_user("me@example.com"), make_user("other@example.com")
    uid, oid = user_id(client, me), user_id(client, other)
    seed(db, uid, 150, seed=1)
    seed_budgets(db, uid, 6)
    target = pd.Period(TODAY, freq="M")
    before_series = prediction_service.user_category_series(db, uid, target)
    before_history = insights_service.budget_history(db, uid, months=6, today=TODAY)

    seed(db, oid, 500, seed=2)
    seed_budgets(db, oid, 6)
    for k in range(6):
        store_forecast(db, oid, shift_month(TODAY.year, TODAY.month, -k), {"Food": 99999, "Total": 99999})

    pd.testing.assert_frame_equal(prediction_service.user_category_series(db, uid, target), before_series)
    assert insights_service.budget_history(db, uid, months=6, today=TODAY) == before_history
    assert (prediction_repository.latest_runs_in_window(db, uid, shift_month(TODAY.year, TODAY.month, -5),
                                                        (TODAY.year, TODAY.month)) == {})


@pytest.mark.parametrize("path", ["/api/analytics/budget-history?months=24", "/api/analytics/recurring"])
def test_other_users_data_never_appears(client, make_user, db, path):
    me, other = make_user("me@example.com"), make_user("other@example.com")
    seed(db, user_id(client, other), 300)
    seed_budgets(db, user_id(client, other), 24)
    assert client.get(path, headers=me).json() == []

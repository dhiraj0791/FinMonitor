"""Unit tests for the deterministic analytics rules: recurring expenses, anomalies, percentages."""

from datetime import date, timedelta
from decimal import Decimal

import pytest

from app.insights.anomalies import assess
from app.insights.recurring import Expense, detect
from app.services.insights_service import pct_change, savings_rate

D = Decimal


def monthly(desc, amount, start=date(2026, 1, 5), n=4, category="Entertainment", step=30):
    return [Expense(start + timedelta(days=step * i), desc, D(str(amount)), category) for i in range(n)]


# --- Recurring ---------------------------------------------------------------------------------

def test_same_amount_monthly_is_potential_recurring():
    (r,) = detect(monthly("Netflix subscription", 649))
    assert r.label == "Potential recurring expense"
    assert (r.category, r.typical_amount, r.occurrences, r.skipped_months) == ("Entertainment", D("649.00"), 4, 0)
    assert r.typical_interval_days == 30 and r.next_expected == r.last_date + timedelta(days=30)


def test_similar_descriptions_and_amounts_group_together():
    items = [Expense(date(2026, 1, 3), "NETFLIX.COM 88231234", D("649"), "Entertainment"),
             Expense(date(2026, 2, 2), "netflix com", D("649"), "Entertainment"),
             Expense(date(2026, 3, 4), "Netflix.com 77001234", D("699"), "Entertainment")]
    (r,) = detect(items)
    assert r.occurrences == 3 and r.typical_amount == D("649.00")


def test_irregular_dates_or_amounts_are_not_recurring():
    irregular = [Expense(date(2026, 1, 1) + timedelta(days=d), "gym", D("1000"), "Healthcare") for d in (0, 12, 70, 81)]
    assert detect(irregular) == []
    varying = [Expense(date(2026, m, 5), "electricity bill", D(a), "Bills") for m, a in ((1, "900"), (2, "2400"), (3, "1300"))]
    assert detect(varying) == []


def test_one_missed_month_is_tolerated_but_not_two():
    one_gap = [Expense(date(2026, m, 5), "house rent", D("20000"), "Rent") for m in (1, 2, 4, 5)]
    (r,) = detect(one_gap)
    assert r.skipped_months == 1 and r.typical_interval_days in range(28, 32)
    two_gaps = [Expense(date(2026, m, 5), "house rent", D("20000"), "Rent") for m in (1, 3, 5)]
    assert detect(two_gaps) == []


def test_different_categories_are_separate_and_few_occurrences_ignored():
    mixed = monthly("amazon prime", 299, n=2, category="Entertainment") + \
        [Expense(date(2026, 3, 6), "amazon prime", D("299"), "Shopping")]
    assert detect(mixed) == []                                      # 2 + 1, never 3 in one category
    assert detect(monthly("spotify", 119, n=1)) == []               # never from a single occurrence
    assert detect(monthly("spotify", 119, n=2)) == []


# --- Anomalies -----------------------------------------------------------------------------------

def test_spike_is_flagged_and_normal_is_not():
    history = [D(x) for x in ("6400", "6600", "6500", "6450", "6550")]
    spike = assess("Food", D("10200"), history, k=2, min_relative=0.25, min_history=3)
    assert spike.status == "unusually_high" and spike.z_score > 2
    assert spike.typical_mean == D("6500.00") and spike.threshold == D("8125.00")
    assert assess("Food", D("6900"), history, 2, 0.25, 3).status == "within_usual_range"


def test_small_sample_and_zero_history_are_not_assessed():
    assert assess("Food", D("99999"), [D("100"), D("120")], 2, 0.25, 3).status == "insufficient_history"
    zero = assess("Education", D("5000"), [D("0")] * 6, 2, 0.25, 3)
    assert zero.status == "insufficient_history" and zero.typical_mean is None


def test_zero_standard_deviation_uses_relative_floor_without_dividing_by_zero():
    flat = [D("1000")] * 5
    small = assess("Bills", D("1100"), flat, 2, 0.25, 3)
    assert small.status == "within_usual_range" and small.z_score is None   # +10% < +25% floor
    big = assess("Bills", D("1300"), flat, 2, 0.25, 3)
    assert big.status == "unusually_high" and big.z_score is None


# --- Percentages -----------------------------------------------------------------------------------

@pytest.mark.parametrize("prev,cur,expected", [("21000", "23000", 9.52), ("100", "50", -50.0), ("0", "500", None), ("0", "0", None)])
def test_pct_change(prev, cur, expected):
    assert pct_change(D(prev), D(cur)) == expected


@pytest.mark.parametrize("income,expenses,expected", [("50000", "40000", 20.0), ("50000", "60000", -20.0),
                                                      ("0", "300", None), ("40000", "0", 100.0)])
def test_savings_rate(income, expenses, expected):
    assert savings_rate(D(income), D(expenses)) == expected

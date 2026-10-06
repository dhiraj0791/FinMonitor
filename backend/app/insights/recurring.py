"""Deterministic detection of POTENTIAL recurring expenses (no ML).

A group of expenses is reported as a potential recurring expense when ALL hold:
  1. same category and the same normalized words in the description (near_duplicate_key,
     so "Netflix.com 0423" and "NETFLIX COM" group together; standalone 4+ digit refs are ignored)
  2. at least MIN_OCCURRENCES occurrences (never from one or two transactions)
  3. roughly monthly: every gap is 25-36 days, or 55-66 days (one month skipped), and at most
     one gap is a skipped month
  4. similar amounts: (max - min) / median <= MAX_AMOUNT_SPREAD

It is labelled "Potential recurring expense": a pattern in the user's own history, not a
confirmed obligation.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from statistics import median

from app.ml.preprocessing.data_cleaner import near_duplicate_key

MIN_OCCURRENCES = 3
MONTHLY_GAP = (25, 36)
SKIPPED_MONTH_GAP = (55, 66)
MAX_AMOUNT_SPREAD = 0.20
LABEL = "Potential recurring expense"


@dataclass(frozen=True)
class Expense:
    date: date
    description: str
    amount: Decimal
    category: str


@dataclass(frozen=True)
class RecurringExpense:
    description: str            # most recent description of the group
    category: str
    typical_amount: Decimal     # median
    occurrences: int
    first_date: date
    last_date: date
    typical_interval_days: int  # median gap
    skipped_months: int
    next_expected: date
    label: str = LABEL


def _gap_ok(days: int) -> str | None:
    if MONTHLY_GAP[0] <= days <= MONTHLY_GAP[1]:
        return "monthly"
    if SKIPPED_MONTH_GAP[0] <= days <= SKIPPED_MONTH_GAP[1]:
        return "skipped"
    return None


def detect(expenses: list[Expense]) -> list[RecurringExpense]:
    groups: dict[tuple[str, str], list[Expense]] = {}
    # Normalize each DISTINCT description once (descriptions repeat heavily: 27k rows had ~40
    # distinct texts in the benchmark). Local to this call: no user text outlives the request.
    keys: dict[str, str] = {}
    for e in expenses:
        key = keys.get(e.description)
        if key is None:
            key = keys[e.description] = near_duplicate_key(e.description)
        if key:
            groups.setdefault((e.category, key), []).append(e)

    found = []
    for (category, _), items in groups.items():
        items.sort(key=lambda e: e.date)
        if len(items) < MIN_OCCURRENCES:
            continue
        gaps = [(b.date - a.date).days for a, b in zip(items, items[1:])]
        kinds = [_gap_ok(g) for g in gaps]
        if None in kinds or kinds.count("skipped") > 1:
            continue
        amounts = [e.amount for e in items]
        mid = median(amounts)
        if mid <= 0 or (max(amounts) - min(amounts)) / mid > Decimal(str(MAX_AMOUNT_SPREAD)):
            continue
        monthly_gaps = [g for g, k in zip(gaps, kinds) if k == "monthly"] or [round(g / 2) for g in gaps]
        interval = int(median(monthly_gaps))
        found.append(RecurringExpense(
            description=items[-1].description, category=category, typical_amount=Decimal(mid).quantize(Decimal("0.01")),
            occurrences=len(items), first_date=items[0].date, last_date=items[-1].date,
            typical_interval_days=interval, skipped_months=kinds.count("skipped"),
            next_expected=items[-1].date + timedelta(days=interval),
        ))
    return sorted(found, key=lambda r: r.typical_amount, reverse=True)

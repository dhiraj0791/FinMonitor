"""Calendar-month helpers. One place for month arithmetic so December -> January is handled once."""

from datetime import date
from typing import Literal

MonthStatus = Literal["complete", "in_progress", "future"]


def shift_month(year: int, month: int, delta: int) -> tuple[int, int]:
    """(2026, 12) + 1 -> (2027, 1);  (2027, 1) - 1 -> (2026, 12)."""
    index = year * 12 + (month - 1) + delta
    return index // 12, index % 12 + 1


def month_bounds(year: int, month: int) -> tuple[date, date]:
    """[first day of the month, first day of the next month)."""
    ny, nm = shift_month(year, month, 1)
    return date(year, month, 1), date(ny, nm, 1)


def month_status(year: int, month: int, today: date) -> MonthStatus:
    """A month is complete only once it has fully ended: its last day is before `today`.
    On 31 October, October is still in progress; on 1 November it is complete."""
    start, end = month_bounds(year, month)
    if end <= today:
        return "complete"
    return "in_progress" if start <= today else "future"

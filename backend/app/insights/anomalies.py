"""Unusual-spending detection: a transparent statistical rule over the user's OWN history (no ML).

For each expense category, compare the target month's spending with that category's recent
history (up to `history_months` previous months in which the user logged anything):

    mean, std = mean and population std of the history
    threshold = max(mean + K * std, mean * (1 + R))
    flag "unusually_high" when history has >= min_history months and current > threshold

* The relative floor R stops near-constant histories (std ~ 0) from flagging tiny increases.
* Fewer than `min_history` months, or no spending in the category at all during the history
  (no baseline) -> "insufficient_history"; nothing is flagged.
* Only HIGH spending is flagged. This is about spending patterns, not fraud detection.
"""

from dataclasses import dataclass
from decimal import Decimal
from statistics import fmean, pstdev
from typing import Literal

Status = Literal["unusually_high", "within_usual_range", "insufficient_history"]


@dataclass(frozen=True)
class CategoryAnomaly:
    category: str
    current: Decimal
    history_months: int
    typical_mean: Decimal | None
    typical_std: Decimal | None
    threshold: Decimal | None
    z_score: float | None   # None when std is 0 (undefined)
    status: Status


def _d(x: float) -> Decimal:
    return Decimal(str(round(x, 2)))


def assess(category: str, current: Decimal, history: list[Decimal], k: float, min_relative: float,
           min_history: int) -> CategoryAnomaly:
    # Too few months, or a category never used before: there is no baseline to compare against.
    if len(history) < min_history or sum(history) == 0:
        return CategoryAnomaly(category, current, len(history), None, None, None, None, "insufficient_history")
    values = [float(v) for v in history]
    mean, std = fmean(values), pstdev(values)
    threshold = max(mean + k * std, mean * (1 + min_relative))
    z = (float(current) - mean) / std if std > 0 else None
    status: Status = "unusually_high" if float(current) > threshold else "within_usual_range"
    return CategoryAnomaly(category, current, len(history), _d(mean), _d(std), _d(threshold),
                           round(z, 2) if z is not None else None, status)

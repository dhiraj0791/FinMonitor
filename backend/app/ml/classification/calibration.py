"""Calibration measurement for classifier confidence (measurement only; nothing is recalibrated).

Phase 2 states that confidence values are raw model probabilities, NOT calibrated. That stays
true until this measurement, run on enough reviewed real labels, says otherwise.

    Brier score (top label) = mean((confidence - correct)^2)      0 = perfect, lower is better
    Reliability table: per confidence bin, mean confidence vs observed accuracy
"""

from collections.abc import Sequence

MIN_CALIBRATION_SAMPLES = 200
BINS = [(0.0, 0.5), (0.5, 0.7), (0.7, 0.9), (0.9, 1.0)]


def bin_label(lo: float, hi: float) -> str:
    """Bins are [lo, hi) except the last, which includes 1.0: labelled 0.00-0.49 ... 0.90-1.00."""
    return f"{lo:.2f}-{hi:.2f}" if hi == 1.0 else f"{lo:.2f}-{hi - 0.01:.2f}"


def in_bin(confidence: float, lo: float, hi: float) -> bool:
    return lo <= confidence < hi or (hi == 1.0 and confidence == 1.0)


def brier_score(confidences: Sequence[float], correct: Sequence[bool]) -> float:
    return sum((c - float(ok)) ** 2 for c, ok in zip(confidences, correct)) / len(confidences)


def reliability_table(confidences: Sequence[float], correct: Sequence[bool]) -> list[dict]:
    rows = []
    for lo, hi in BINS:
        idx = [i for i, c in enumerate(confidences) if in_bin(c, lo, hi)]
        rows.append({
            "bin": bin_label(lo, hi), "n": len(idx),
            "mean_confidence": round(sum(confidences[i] for i in idx) / len(idx), 4) if idx else None,
            "observed_accuracy": round(sum(correct[i] for i in idx) / len(idx), 4) if idx else None,
        })
    return rows


def calibration_report(confidences: Sequence[float], correct: Sequence[bool], min_samples: int | None = None) -> dict:
    """Refuses to report numbers below `min_samples` (setting EVIDENCE_MIN_CALIBRATION_SAMPLES,
    default MIN_CALIBRATION_SAMPLES): small samples would look precise without being reliable."""
    from app.core.config import get_settings

    need = min_samples or get_settings().EVIDENCE_MIN_CALIBRATION_SAMPLES
    n = len(confidences)
    if n < need:
        return {"n": n, "sufficient": False, "min_samples": need,
                "message": f"Insufficient reviewed data for calibration analysis ({n} of {need} labelled predictions)."}
    return {"n": n, "sufficient": True, "min_samples": need,
            "brier_score": round(brier_score(confidences, correct), 4),
            "reliability": reliability_table(confidences, correct)}

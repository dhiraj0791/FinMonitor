"""Classification metrics. Macro averages weigh every category equally (a weak minority class
pulls them down); weighted averages follow class frequency."""

from collections.abc import Sequence
from typing import Any

import pandas as pd
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix, precision_recall_fscore_support


def evaluate(y_true: Sequence[str], y_pred: Sequence[str], labels: Sequence[str]) -> dict[str, Any]:
    labels = list(labels)
    metrics: dict[str, Any] = {"accuracy": float(accuracy_score(y_true, y_pred)), "test_rows": len(y_true)}
    for avg in ("macro", "weighted"):
        p, r, f, _ = precision_recall_fscore_support(y_true, y_pred, labels=labels, average=avg, zero_division=0)
        metrics |= {f"precision_{avg}": float(p), f"recall_{avg}": float(r), f"f1_{avg}": float(f)}
    report = classification_report(y_true, y_pred, labels=labels, output_dict=True, zero_division=0)
    metrics["per_class"] = {
        label: {"precision": report[label]["precision"], "recall": report[label]["recall"],
                "f1": report[label]["f1-score"], "support": int(report[label]["support"])}
        for label in labels
    }
    metrics["confusion_matrix"] = {
        "labels": labels,  # rows = actual, columns = predicted
        "matrix": confusion_matrix(y_true, y_pred, labels=labels).tolist(),
    }
    return metrics


def confusion_matrix_frame(metrics: dict[str, Any]) -> pd.DataFrame:
    cm = metrics["confusion_matrix"]
    return pd.DataFrame(cm["matrix"], index=[f"actual:{l}" for l in cm["labels"]], columns=cm["labels"])


def most_confused_pairs(metrics: dict[str, Any], n: int = 5) -> list[tuple[str, str, int]]:
    """(actual, predicted, count) for the largest off-diagonal confusion-matrix cells."""
    cm = metrics["confusion_matrix"]
    labels, matrix = cm["labels"], cm["matrix"]
    pairs = [(labels[i], labels[j], matrix[i][j])
             for i in range(len(labels)) for j in range(len(labels)) if i != j and matrix[i][j]]
    return sorted(pairs, key=lambda p: -p[2])[:n]

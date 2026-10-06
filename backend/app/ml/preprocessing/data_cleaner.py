import re
from collections.abc import Collection
from dataclasses import asdict, dataclass, field

import pandas as pd

from app.ml.preprocessing.data_loader import REQUIRED_COLUMNS

_NON_ALNUM = re.compile(r"[^a-z0-9\s]")
_LONG_NUMBER = re.compile(r"\b\d{4,}\b")
_SPACES = re.compile(r"\s+")

MIN_DESCRIPTION_CHARS = 3


def normalize_description(text: str) -> str:
    """Canonical text form used for training AND inference (it is baked into the model pipeline).

    'UPI/402912345678/SWIGGY*Order' -> 'upi swiggy order'
    'UBER *TRIP 8823 Help.Uber.com' -> 'uber trip help uber com'
    'Tata 1mg - medicines'          -> 'tata 1mg medicines'

    Lowercases, turns punctuation into spaces and collapses whitespace. Standalone numbers of
    4+ digits (UPI refs, card/account numbers, years) are dropped as noise; short numbers and
    mixed tokens such as '1mg' or '24x7' are kept because they can identify a merchant.
    """
    text = _NON_ALNUM.sub(" ", str(text).lower())
    return _SPACES.sub(" ", _LONG_NUMBER.sub(" ", text)).strip()


def near_duplicate_key(text: str) -> str:
    """Group key for near-duplicates: the normalized words, de-duplicated and sorted.
    'Swiggy order' / 'ORDER swiggy!!' / 'swiggy swiggy order' all map to 'order swiggy'."""
    return " ".join(sorted(set(normalize_description(text).split())))


def clean_transactions(df: pd.DataFrame) -> pd.DataFrame:
    """Drop unusable rows and add `clean_description` for the classifier."""
    out = df.dropna(subset=REQUIRED_COLUMNS).copy()
    out["amount"] = pd.to_numeric(out["amount"], errors="coerce")
    out = out[out["amount"] > 0]
    out["transaction_type"] = out["transaction_type"].str.strip().str.lower()
    out = out[out["transaction_type"].isin(["income", "expense"])]
    out["clean_description"] = out["description"].map(normalize_description)
    out = out[out["clean_description"] != ""]
    # Identical rows from *different* users are separate transactions, so user_id is part of the key.
    key = REQUIRED_COLUMNS + (["user_id"] if "user_id" in out else [])
    return out.drop_duplicates(subset=key).reset_index(drop=True)


# --- Labelled description datasets (classifier training) --------------------------------------

class DatasetValidationError(ValueError):
    pass


@dataclass
class DatasetReport:
    total_rows: int = 0
    valid_rows: int = 0
    removed_rows: int = 0
    missing_descriptions: int = 0
    missing_categories: int = 0
    too_short_descriptions: int = 0
    duplicate_rows: int = 0
    conflicting_label_rows: int = 0
    class_distribution: dict[str, int] = field(default_factory=dict)

    def to_dict(self) -> dict:
        return asdict(self)


def clean_labelled_descriptions(
    df: pd.DataFrame,
    allowed_categories: Collection[str],
    max_drop_fraction: float = 0.2,
) -> tuple[pd.DataFrame, DatasetReport]:
    """Validate and clean a description,category dataset. Returns (clean rows, report).

    Hard errors (training must stop):
      - any label not in `allowed_categories` (case-sensitive: 'food' is not 'Food')
      - more than `max_drop_fraction` of rows removed for any reason
    Removed and counted:
      - missing/empty descriptions, missing labels
      - descriptions shorter than MIN_DESCRIPTION_CHARS after normalization
      - exact duplicates (same normalized description + label; first kept)
      - conflicts (same normalized description with different labels; all copies removed)
    Duplicates are removed *before* splitting, so the same text can't sit in both train and test.
    When rows come from several sources, the first copy wins: put the source whose provenance
    should be kept first.
    """
    report = DatasetReport(total_rows=len(df))
    out = df.copy()  # extra columns (e.g. provenance, feedback_id) travel with their rows
    out["description"] = out["description"].str.strip()
    out["category"] = out["category"].str.strip()

    missing_desc = out["description"].isna() | (out["description"] == "")
    missing_cat = out["category"].isna() | (out["category"] == "")
    report.missing_descriptions = int(missing_desc.sum())
    report.missing_categories = int((missing_cat & ~missing_desc).sum())
    out = out[~missing_desc & ~missing_cat]

    unknown = out[~out["category"].isin(allowed_categories)]
    if not unknown.empty:
        rows = ", ".join(f"line {i + 2}: {c!r}" for i, c in unknown["category"].head(10).items())
        raise DatasetValidationError(
            f"{len(unknown)} rows have unknown categories ({rows}). Allowed: {sorted(allowed_categories)}"
        )

    out["clean_description"] = out["description"].map(normalize_description)
    too_short = out["clean_description"].str.len() < MIN_DESCRIPTION_CHARS
    report.too_short_descriptions = int(too_short.sum())
    out = out[~too_short]

    dupes = out.duplicated(subset=["clean_description", "category"])
    report.duplicate_rows = int(dupes.sum())
    out = out[~dupes]

    conflicts = out.groupby("clean_description")["category"].transform("nunique") > 1
    report.conflicting_label_rows = int(conflicts.sum())
    out = out[~conflicts].reset_index(drop=True)

    report.valid_rows = len(out)
    report.removed_rows = report.total_rows - report.valid_rows
    report.class_distribution = out["category"].value_counts().sort_index().to_dict()

    if report.total_rows == 0 or report.valid_rows == 0:
        raise DatasetValidationError("Dataset has no valid rows")
    if report.removed_rows / report.total_rows > max_drop_fraction:
        raise DatasetValidationError(
            f"{report.removed_rows} of {report.total_rows} rows were invalid "
            f"(limit {max_drop_fraction:.0%}). Fix the dataset. Report: {report.to_dict()}"
        )
    return out, report

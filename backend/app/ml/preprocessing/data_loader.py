from pathlib import Path

import pandas as pd

REQUIRED_COLUMNS = ["date", "description", "amount", "transaction_type", "category"]
LABELLED_COLUMNS = ["description", "category"]


def load_transactions_csv(path: str | Path) -> pd.DataFrame:
    """Load a transactions CSV (schema documented in data/README.md) with parsed dates."""
    df = pd.read_csv(path)
    missing = set(REQUIRED_COLUMNS) - set(df.columns)
    if missing:
        raise ValueError(f"{path} is missing columns: {sorted(missing)}")
    df["date"] = pd.to_datetime(df["date"], errors="coerce")
    return df


def load_labelled_descriptions_csv(path: str | Path) -> pd.DataFrame:
    """Load the classifier training CSV (description,category).

    Everything is read as text and only truly empty cells become missing, so a description
    like "NA" or "null" is kept as text instead of silently turning into NaN.
    """
    df = pd.read_csv(path, dtype=str, keep_default_na=False, na_values=[""])
    missing = set(LABELLED_COLUMNS) - set(df.columns)
    if missing:
        raise ValueError(f"{path} is missing columns: {sorted(missing)}")
    return df

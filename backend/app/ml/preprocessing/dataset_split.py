import pandas as pd
from sklearn.model_selection import StratifiedGroupKFold, train_test_split


def _check_fraction(test_fraction: float) -> None:
    if not 0 < test_fraction < 1:
        raise ValueError("test_fraction must be between 0 and 1")


def chronological_split(
    df: pd.DataFrame, time_col: str, test_fraction: float = 0.2
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Train on the past, test on the future. Never shuffles. Use for time series (budget prediction).

    Splits on distinct time values so rows from the same date/period never land on both
    sides (that would leak future information into training).
    """
    _check_fraction(test_fraction)
    times = sorted(df[time_col].unique())
    if len(times) < 2:
        raise ValueError("Need at least two distinct time values to split")
    n_test = max(1, round(len(times) * test_fraction))
    cutoff = times[-n_test]
    ordered = df.sort_values(time_col, kind="stable")
    return (
        ordered[ordered[time_col] < cutoff].reset_index(drop=True),
        ordered[ordered[time_col] >= cutoff].reset_index(drop=True),
    )


def rolling_origin_splits(
    df: pd.DataFrame, time_col: str, n_folds: int
) -> list[tuple[pd.DataFrame, pd.DataFrame]]:
    """Walk-forward evaluation for time series: for each of the last `n_folds` time values t,
    train = every row before t, test = rows at t. Each fold is a chronological_split cut at t.

        fold 1: train ..Jun -> test Jul;  fold 2: train ..Jul -> test Aug;  ...
    """
    times = sorted(df[time_col].unique())
    if n_folds < 1 or len(times) < n_folds + 1:
        raise ValueError(f"Need at least {n_folds + 1} distinct time values for {n_folds} folds, got {len(times)}")
    folds = []
    for i, t in enumerate(times[-n_folds:]):
        upto = df[df[time_col] <= t]
        n_times = len(times) - n_folds + i + 1  # >= 2, so exactly the last time value is held out
        folds.append(chronological_split(upto, time_col, test_fraction=1 / n_times))
    return folds


def stratified_split(
    df: pd.DataFrame, label_col: str, test_fraction: float = 0.2, seed: int = 42
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Reproducible shuffled split that keeps each label's share equal in train and test.

    For non-temporal data only (classifier training). Deduplicate *before* calling this,
    otherwise copies of one row can land on both sides and inflate test scores.
    """
    _check_fraction(test_fraction)
    counts = df[label_col].value_counts()
    too_small = counts[counts < 2]
    if not too_small.empty:
        raise ValueError(f"Labels need at least 2 rows to stratify: {too_small.to_dict()}")
    train, test = train_test_split(df, test_size=test_fraction, stratify=df[label_col], random_state=seed)
    return train.reset_index(drop=True), test.reset_index(drop=True)


def stratified_group_split(
    df: pd.DataFrame, label_col: str, group_col: str, test_fraction: float = 0.2, seed: int = 42
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Like stratified_split, but every row of a group (e.g. near-duplicate descriptions) lands
    on the same side, so the test set never contains a reworded copy of a training row.
    Uses the first fold of StratifiedGroupKFold with round(1 / test_fraction) folds, so the test
    share is approximately `test_fraction`."""
    _check_fraction(test_fraction)
    n_splits = max(2, round(1 / test_fraction))
    folds = StratifiedGroupKFold(n_splits=n_splits, shuffle=True, random_state=seed)
    train_idx, test_idx = next(folds.split(df, df[label_col], df[group_col]))
    return df.iloc[train_idx].reset_index(drop=True), df.iloc[test_idx].reset_index(drop=True)

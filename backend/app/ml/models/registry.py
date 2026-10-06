"""Model management: where trained artifacts live and how they are (de)serialized.

Artifacts are stored as  backend/artifacts/<model_name>/<version>.joblib, so the
training code and the API load from the same place.
"""

import logging
from pathlib import Path
from typing import TypeVar

import joblib
import sklearn

log = logging.getLogger(__name__)

ARTIFACTS_DIR = Path(__file__).resolve().parents[3] / "artifacts"

T = TypeVar("T")


def artifact_path(model_name: str, version: str, artifacts_dir: Path = ARTIFACTS_DIR) -> Path:
    return artifacts_dir / model_name / f"{version}.joblib"


def parse_version(v: str) -> tuple[int, int, int] | None:
    parts = v.split(".")
    if len(parts) == 3 and all(p.isdigit() for p in parts):
        return int(parts[0]), int(parts[1]), int(parts[2])
    return None


def list_versions(model_name: str, artifacts_dir: Path = ARTIFACTS_DIR) -> list[str]:
    """Saved MAJOR.MINOR.PATCH versions, oldest first (numeric order, so 1.10.0 > 1.9.0)."""
    found = [(p, f.stem) for f in (artifacts_dir / model_name).glob("*.joblib") if (p := parse_version(f.stem))]
    return [v for _, v in sorted(found)]


def latest_version(model_name: str, artifacts_dir: Path = ARTIFACTS_DIR) -> str | None:
    versions = list_versions(model_name, artifacts_dir)
    return versions[-1] if versions else None


def next_version(model_name: str, artifacts_dir: Path = ARTIFACTS_DIR) -> str:
    """1.0.0 for the first model, then bump MINOR: each training run gets a new version."""
    latest = latest_version(model_name, artifacts_dir)
    if latest is None:
        return "1.0.0"
    major, minor, _ = parse_version(latest)  # type: ignore[misc]
    return f"{major}.{minor + 1}.0"


def save_model(obj: object, path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(obj, path)
    return path


def load_model(path: Path, expected_type: type[T]) -> T:
    # joblib uses pickle: only load artifacts this project produced, never user uploads.
    obj = joblib.load(path)
    if not isinstance(obj, expected_type):
        raise TypeError(f"{path} contains {type(obj).__name__}, expected {expected_type.__name__}")
    return obj


def load_configured(cls: type[T], version_setting: str, artifacts_dir: Path = ARTIFACTS_DIR) -> T | None:
    """Load `cls.name` at `version_setting` ("latest" or "X.Y.Z") for serving. Never raises:
    a missing, corrupted, untrained or incompatible artifact is logged and returns None, so the
    caller can disable just that feature instead of crashing the app."""
    name = cls.name  # type: ignore[attr-defined]
    version = latest_version(name, artifacts_dir) if version_setting == "latest" else version_setting
    if version is None:
        log.warning("No trained %s found in %s", name, artifacts_dir / name)
        return None
    try:
        obj = load_model(artifact_path(name, version, artifacts_dir), cls)
        if not obj.is_trained:  # type: ignore[attr-defined]
            raise ValueError("artifact contains an untrained model")
        trained_with = obj.metadata.get("sklearn_version")  # type: ignore[attr-defined]
        if trained_with and trained_with != sklearn.__version__:
            log.warning("%s %s was trained with scikit-learn %s but %s is installed; retrain or pin "
                        "the version", name, version, trained_with, sklearn.__version__)
        log.info("Loaded %s %s", name, version)
        return obj
    except Exception:
        log.exception("Could not load %s %s", name, version)
        return None

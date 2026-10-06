"""Server-side administration. These are the ONLY ways to grant reviewer access or change which
model version serves users; there is no HTTP endpoint for either. Every role change and
activation attempt is written to the audit trail (audit_events) with the OS account as actor.

    python -m app.manage set-role <email> reviewer|user
    python -m app.manage models                          # production vs candidate versions
    python -m app.manage activate expense_classifier 1.1.0
    python -m app.manage activate budget_predictor 1.0.0  # rollback = activate the old version
    python -m app.manage audit [--limit 50]              # recent security-sensitive actions
    python -m app.manage backup <file>                   # consistent online SQLite backup
    python -m app.manage restore <file>                  # STOP the backend first

`activate` verifies the artifact exists and loads as a trained model, then writes the version
to backend/.env. The running backend keeps serving the old version until it is restarted.
"""

import argparse
import getpass
import re
import shutil
import sqlite3
import sys
from pathlib import Path

from app.core.config import BACKEND_DIR, get_settings
from app.core.database import SessionLocal, init_db
from app.ml.classification.expense_classifier import ExpenseClassifier
from app.ml.models.registry import ARTIFACTS_DIR, artifact_path, list_versions, load_model, parse_version
from app.ml.prediction.budget_predictor import BudgetPredictor
from app.models import User
from app.models.enums import UserRole
from app.repositories import audit_repository

MODELS = {"expense_classifier": (ExpenseClassifier, "CLASSIFIER_VERSION"),
          "budget_predictor": (BudgetPredictor, "BUDGET_PREDICTOR_VERSION")}


def _actor() -> str:
    try:
        return f"os:{getpass.getuser()}"[:100]
    except Exception:
        return "os:unknown"


def _audit(action: str, target: str, result: str, details: str | None = None) -> None:
    init_db()
    with SessionLocal() as db:
        audit_repository.add(db, _actor(), action, target[:100], result, details[:300] if details else None)


def set_role(email: str, role: str) -> str:
    init_db()
    with SessionLocal() as db:
        user = db.query(User).filter(User.email == email.lower()).one_or_none()
        if user is None:
            raise SystemExit(f"No user with email {email}")
        previous = user.role
        user.role = UserRole(role)
        audit_repository.add(db, _actor(), "user.role_change", f"user:{user.id}", "success",
                             f"{previous} -> {role}", commit=False)
        db.commit()  # role change and its audit event together
    return f"{email} is now '{role}'"


def set_env_value(env_file: Path, key: str, value: str) -> None:
    """Replace `KEY=...` in the .env file, or append it. Other lines are left untouched."""
    lines = env_file.read_text(encoding="utf-8").splitlines() if env_file.exists() else []
    pattern = re.compile(rf"^\s*{re.escape(key)}\s*=")
    replaced = False
    for i, line in enumerate(lines):
        if pattern.match(line):
            lines[i], replaced = f"{key}={value}", True
    if not replaced:
        lines.append(f"{key}={value}")
    env_file.write_text("\n".join(lines) + "\n", encoding="utf-8")


def activate(model: str, version: str, artifacts_dir: Path = ARTIFACTS_DIR, env_file: Path = BACKEND_DIR / ".env") -> str:
    if model not in MODELS:
        raise SystemExit(f"Unknown model {model!r}; choose from {sorted(MODELS)}")
    if parse_version(version) is None:
        _audit("model.activate", model, "failed", "invalid version format")
        raise SystemExit("Version must look like X.Y.Z")
    cls, key = MODELS[model]
    path = artifact_path(model, version, artifacts_dir)
    if not path.exists():
        _audit("model.activate", model, "failed", f"no artifact for {version}")
        raise SystemExit(f"No artifact {path}. Available: {list_versions(model, artifacts_dir)}")
    try:
        obj = load_model(path, cls)  # raises if corrupted or the wrong type
        if not obj.is_trained:
            raise ValueError("not a trained model")
    except Exception:
        _audit("model.activate", model, "failed", f"{version} failed to load")
        raise
    previous = getattr(get_settings(), key)
    set_env_value(env_file, key, version)
    _audit("model.activate", model, "success", f"{previous} -> {version}")
    return (f"{model}: production {previous} -> {version} (written to {env_file}). "
            f"Restart the backend to serve it. Rollback: python -m app.manage activate {model} {previous}")


def models(artifacts_dir: Path = ARTIFACTS_DIR) -> str:
    s = get_settings()
    lines = []
    for name, (_, key) in MODELS.items():
        prod = getattr(s, key)
        tags = [f"{v} ({'production' if v == prod else 'candidate'})" for v in list_versions(name, artifacts_dir)]
        lines.append(f"{name}: {', '.join(tags) or 'no artifacts'}  [{key}={prod}]")
    return "\n".join(lines)


def audit_log(limit: int = 50) -> str:
    init_db()
    with SessionLocal() as db:
        rows = audit_repository.recent(db, limit)
    return "\n".join(f"{e.created_at:%Y-%m-%d %H:%M:%S}  {e.actor:<20} {e.action:<18} {e.target:<22} {e.result:<9} {e.details or ''}"
                     for e in rows) or "(no audit events)"


# --- Backup & restore (SQLite) --------------------------------------------------------------

def _db_path() -> Path:
    url = get_settings().DATABASE_URL
    if not url.startswith("sqlite:///"):
        raise SystemExit("backup/restore support SQLite databases only")
    return Path(url.removeprefix("sqlite:///"))


def _integrity_ok(path: Path) -> bool:
    try:
        with sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True) as conn:
            return conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    except sqlite3.DatabaseError:  # not a database / truncated file: a failed check, not a crash
        return False


def backup(dest: Path) -> str:
    """Consistent snapshot via SQLite's online backup API (includes WAL contents; safe while the
    backend runs). Refuses to overwrite an existing file. The backup contains all financial data:
    store it encrypted / access-restricted."""
    dest = Path(dest)
    if dest.exists():
        raise SystemExit(f"{dest} exists; backups are never overwritten")
    src_path = _db_path()
    with sqlite3.connect(f"file:{src_path.as_posix()}?mode=ro", uri=True) as src, sqlite3.connect(dest) as dst:
        src.backup(dst)
    if not _integrity_ok(dest):
        raise SystemExit("Backup failed its integrity check")
    return f"Backup written to {dest} (integrity ok)"


def restore(source: Path) -> str:
    """Replace the database with a backup. STOP THE BACKEND FIRST. The current database is kept
    as <db>.before-restore so the restore itself can be undone."""
    source, target = Path(source), _db_path()
    if not source.exists() or not _integrity_ok(source):
        raise SystemExit("Backup file is missing or fails its integrity check; nothing changed")
    keep = target.with_name(target.name + ".before-restore")
    if target.exists():
        if keep.exists():
            raise SystemExit(f"{keep} exists from an earlier restore; move it away first")
        shutil.copy2(target, keep)
    try:
        for suffix in ("-wal", "-shm"):  # stale WAL/SHM from the replaced database must not be replayed
            Path(str(target) + suffix).unlink(missing_ok=True)
        shutil.copy2(source, target)
    except OSError:  # e.g. Windows: the backend still has the database (and its WAL) open
        keep.unlink(missing_ok=True)
        raise SystemExit("The database is in use (is the backend still running?). Stop it and restore again; "
                         "nothing changed") from None
    # Bring an older backup up to the current schema (migrations never drop data).
    from sqlalchemy import create_engine

    eng = create_engine(f"sqlite:///{target.as_posix()}")
    try:
        init_db(eng)
    finally:
        eng.dispose()
    return f"Restored {source} -> {target}; previous database kept at {keep}"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("set-role")
    r.add_argument("email")
    r.add_argument("role", choices=[x.value for x in UserRole])
    a = sub.add_parser("activate")
    a.add_argument("model", choices=sorted(MODELS))
    a.add_argument("version")
    sub.add_parser("models")
    au = sub.add_parser("audit")
    au.add_argument("--limit", type=int, default=50)
    b = sub.add_parser("backup")
    b.add_argument("dest", type=Path)
    rs = sub.add_parser("restore")
    rs.add_argument("source", type=Path)
    args = ap.parse_args(argv)
    if args.cmd == "set-role":
        print(set_role(args.email, args.role))
    elif args.cmd == "activate":
        print(activate(args.model, args.version))
    elif args.cmd == "audit":
        print(audit_log(args.limit))
    elif args.cmd == "backup":
        print(backup(args.dest))
    elif args.cmd == "restore":
        print(restore(args.source))
    else:
        print(models())
    return 0


if __name__ == "__main__":
    sys.exit(main())

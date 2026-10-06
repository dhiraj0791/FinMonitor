from collections.abc import Iterator
from datetime import datetime, timezone

from sqlalchemy import DateTime, Engine, create_engine, event
from sqlalchemy.pool import NullPool
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker

from app.core.config import get_settings


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False
    )


# SQLite. FastAPI runs sync routes in a threadpool, so connections must be usable across threads.
_url = get_settings().DATABASE_URL
# No connection pool for a SQLite file: a pooled connection stays checked out until FastAPI runs the session
# cleanup on a worker thread, so with ~100 simultaneous requests (slow password checks holding all 40 threads)
# every pooled connection was taken and requests failed after the 30 s pool timeout. Opening a SQLite file
# connection costs well under a millisecond. Found by the 100-user load test (e2e/load_testing).
_pool = {} if ":memory:" in _url or not _url.startswith("sqlite") else {"poolclass": NullPool}
engine = create_engine(_url, connect_args={"check_same_thread": False}, **_pool)


@event.listens_for(engine, "connect")
def _sqlite_pragmas(dbapi_conn, _record) -> None:  # type: ignore[no-untyped-def]
    dbapi_conn.execute("PRAGMA foreign_keys=ON")  # SQLite ignores FKs (and cascades) unless asked
    dbapi_conn.execute("PRAGMA journal_mode=WAL")  # readers don't block the writer

SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    """FastAPI dependency: one session per request."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


BASELINE_REVISION = "0001"  # the schema Phase 1-4 created with create_all()


def init_db(bind: Engine | None = None) -> None:
    """Bring the database schema to the latest Alembic revision. Never drops data.

    - fresh database: runs every migration
    - database created before migrations existed (tables, no alembic_version): stamped at the
      baseline it already matches, then upgraded
    - migrated database: upgraded to head (a no-op when current)
    """
    from alembic import command
    from sqlalchemy import inspect

    cfg = _alembic_config()
    with (bind or engine).begin() as connection:
        cfg.attributes["connection"] = connection
        tables = set(inspect(connection).get_table_names())
        if "users" in tables and "alembic_version" not in tables:
            command.stamp(cfg, BASELINE_REVISION)
        command.upgrade(cfg, "head")
    _restrict_db_file_permissions()


def _restrict_db_file_permissions() -> None:
    """On POSIX, make the SQLite file (and WAL/SHM) readable by the service account only."""
    import os

    url = get_settings().DATABASE_URL
    if os.name != "posix" or not url.startswith("sqlite:///"):
        return
    path = url.removeprefix("sqlite:///")
    for p in (path, path + "-wal", path + "-shm"):
        if os.path.exists(p):
            os.chmod(p, 0o600)


def _alembic_config():  # type: ignore[no-untyped-def]
    from alembic.config import Config

    from app.core.config import BACKEND_DIR

    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


def readiness_checks(bind: Engine | None = None) -> dict[str, str]:
    """{"database": ok|unavailable, "schema": ok|outdated|unknown}. No error text is returned."""
    from alembic.script import ScriptDirectory
    from sqlalchemy import text

    try:
        with (bind or engine).connect() as conn:
            conn.execute(text("SELECT 1"))
            current = conn.execute(text("SELECT version_num FROM alembic_version")).scalar()
    except Exception:
        return {"database": "unavailable", "schema": "unknown"}
    head = ScriptDirectory.from_config(_alembic_config()).get_current_head()
    return {"database": "ok", "schema": "ok" if current == head else "outdated"}

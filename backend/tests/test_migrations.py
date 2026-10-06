"""Alembic migrations: fresh database, pre-migration (create_all era) database, upgrade/downgrade."""

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from sqlalchemy import create_engine, event, inspect, text

from app.core.config import BACKEND_DIR
from app.core.database import Base, init_db

HEAD = "0005"  # latest migration (Phase 7 added audit_events; Phase 9 added transaction_imports; then registration codes)


def _engine(path):
    eng = create_engine(f"sqlite:///{path.as_posix()}")
    event.listen(eng, "connect", lambda c, _: c.execute("PRAGMA foreign_keys=ON"))
    return eng


def _alembic(eng, *cmd):
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    with eng.begin() as conn:
        cfg.attributes["connection"] = conn
        getattr(command, cmd[0])(cfg, *cmd[1:])


def _version(eng):
    with eng.connect() as c:
        return c.execute(text("select version_num from alembic_version")).scalar()


def test_fresh_database_matches_models(tmp_path):
    eng = _engine(tmp_path / "fresh.db")
    init_db(eng)
    assert _version(eng) == HEAD
    with eng.connect() as conn:
        diff = compare_metadata(MigrationContext.configure(conn), Base.metadata)
    assert diff == []  # migrations produce exactly the schema the models describe


def test_existing_pre_migration_database_keeps_its_data(tmp_path):
    """A Phase 1-4 database (made by create_all, no alembic_version) is stamped, then upgraded."""
    eng = _engine(tmp_path / "legacy.db")
    _alembic(eng, "upgrade", "0001")
    with eng.begin() as c:
        c.execute(text("DROP TABLE alembic_version"))  # what create_all() left behind
        c.execute(text("INSERT INTO users (id, name, email, password_hash, created_at, updated_at) "
                       "VALUES (1, 'A', 'a@x.com', 'h', '2026-01-01', '2026-01-01')"))
        c.execute(text("INSERT INTO transactions (user_id, date, description, amount, transaction_type, category, "
                       "created_at, updated_at) VALUES (1, '2026-01-02', 'swiggy', 120.50, 'expense', 'Food', "
                       "'2026-01-02', '2026-01-02')"))
        c.execute(text("INSERT INTO predictions (user_id, category, prediction_month, prediction_year, "
                       "predicted_amount, model_name, model_version, created_at) "
                       "VALUES (1, 'Food', 1, 2026, 100, 'budget_predictor', '1.0.0', '2026-01-01')"))
    init_db(eng)
    init_db(eng)  # idempotent
    assert _version(eng) == HEAD
    with eng.connect() as c:
        assert c.execute(text("select role from users")).scalar() == "user"
        assert c.execute(text("select amount from transactions")).scalar() == 120.5
        assert c.execute(text("select model_version from predictions")).scalar() == "1.0.0"
        assert c.execute(text("select count(*) from classification_feedback")).scalar() == 0
    assert "classification_feedback" in inspect(eng).get_table_names()


def test_downgrade_and_upgrade_round_trip(tmp_path):
    eng = _engine(tmp_path / "rt.db")
    init_db(eng)
    with eng.begin() as c:
        c.execute(text("INSERT INTO users (name, email, password_hash, role, created_at, updated_at) "
                       "VALUES ('R', 'r@x.com', 'h', 'reviewer', '2026-01-01', '2026-01-01')"))
    _alembic(eng, "downgrade", "0001")
    assert "classification_feedback" not in inspect(eng).get_table_names()
    _alembic(eng, "upgrade", "head")
    with eng.connect() as c:
        assert c.execute(text("select email, role from users")).one() == ("r@x.com", "user")  # role re-added as default

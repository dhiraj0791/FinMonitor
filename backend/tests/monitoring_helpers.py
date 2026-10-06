"""Helpers for Phase 4 tests: dated transactions, stored forecasts and month arithmetic."""

from datetime import date, datetime, timezone
from decimal import Decimal

from app.models import Prediction
from app.utils.periods import shift_month

TODAY = date.today()


def month_ago(k: int) -> tuple[int, int]:
    return shift_month(TODAY.year, TODAY.month, -k)


def day_in(ym: tuple[int, int], day: int = 10) -> str:
    return f"{ym[0]}-{ym[1]:02d}-{day:02d}"


def user_id(client, headers) -> int:
    return client.get("/api/auth/me", headers=headers).json()["id"]


def spend(client, headers, when: str, amount: float, category: str, ttype: str = "expense") -> None:
    r = client.post("/api/transactions", headers=headers, json={
        "date": when, "description": f"{category} item", "amount": amount, "transaction_type": ttype,
        "category": category})
    assert r.status_code == 201, r.text


def store_forecast(db, uid: int, ym: tuple[int, int], amounts: dict[str, float], version: str = "1.0.0",
                   created: datetime | None = None) -> None:
    """Insert one forecast run directly, as Phase 3's generate would have stored it."""
    created = created or datetime.now(timezone.utc)
    db.add_all([Prediction(user_id=uid, category=c, prediction_year=ym[0], prediction_month=ym[1],
                           predicted_amount=Decimal(str(a)), model_name="budget_predictor",
                           model_version=version, created_at=created) for c, a in amounts.items()])
    db.commit()

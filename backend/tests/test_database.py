from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy.exc import IntegrityError

from app.models import Budget, Prediction, Transaction, User


def _user(db, email="a@example.com") -> User:
    u = User(name="A", email=email, password_hash="x")
    db.add(u)
    db.commit()
    return u


def _txn(user_id, **kw) -> Transaction:
    base = dict(user_id=user_id, date=date(2026, 9, 1), description="x", amount=Decimal("1.00"),
                transaction_type="expense", category="Food")
    return Transaction(**{**base, **kw})


def test_email_unique(db):
    _user(db)
    db.add(User(name="B", email="a@example.com", password_hash="x"))
    with pytest.raises(IntegrityError):
        db.commit()


def test_transaction_requires_existing_user(db):
    db.add(_txn(user_id=999))
    with pytest.raises(IntegrityError):
        db.commit()


def test_transaction_amount_must_be_positive(db):
    u = _user(db)
    db.add(_txn(u.id, amount=Decimal("-1")))
    with pytest.raises(IntegrityError):
        db.commit()


def test_budget_unique_per_user_category_period(db):
    u = _user(db)
    db.add(Budget(user_id=u.id, category="Food", month=9, year=2026, budget_amount=Decimal("100")))
    db.commit()
    db.add(Budget(user_id=u.id, category="Food", month=9, year=2026, budget_amount=Decimal("200")))
    with pytest.raises(IntegrityError):
        db.commit()


def test_budget_month_range(db):
    u = _user(db)
    db.add(Budget(user_id=u.id, category="Food", month=13, year=2026, budget_amount=Decimal("100")))
    with pytest.raises(IntegrityError):
        db.commit()


def test_relationships_and_cascade_delete(db):
    u = _user(db)
    db.add_all([
        _txn(u.id),
        Budget(user_id=u.id, category="Food", month=9, year=2026, budget_amount=Decimal("100")),
        Prediction(user_id=u.id, category="Food", prediction_month=10, prediction_year=2026,
                   predicted_amount=Decimal("90"), model_name="m", model_version="v"),
    ])
    db.commit()
    db.refresh(u)
    assert len(u.transactions) == len(u.budgets) == len(u.predictions) == 1
    assert u.transactions[0].user is u

    db.delete(u)
    db.commit()
    assert db.query(Transaction).count() == db.query(Budget).count() == db.query(Prediction).count() == 0

"""Per-user models: trained in the background from the user's own data, saved, then reused."""

import pandas as pd
import pytest

from app.core.config import get_settings
from app.services import prediction_service, user_model_service
from tests.test_prediction_api import GEN, add_history


@pytest.fixture
def background(monkeypatch, tmp_path):
    monkeypatch.setattr(get_settings(), "PREDICTION_TRAINING", "background")
    monkeypatch.setattr(get_settings(), "USER_MODELS_DIR", str(tmp_path))
    calls = []
    monkeypatch.setattr(user_model_service, "schedule_training", calls.append)   # no real thread in tests
    prediction_service.load_predictor()
    return calls


def uid(client, auth):
    return client.get("/api/auth/me", headers=auth).json()["id"]


def test_no_model_at_start_and_changes_schedule_training(client, auth, background):
    me = uid(client, auth)
    assert user_model_service.load(me) is None                     # nothing pre-trained
    add_history(client, auth, 1)                                   # 3 transactions created
    assert background == [me, me, me]                              # every change asks for a (re)training run


def test_enough_history_but_no_model_trains_in_background(client, auth, background):
    add_history(client, auth, 4)
    body = client.post(GEN, headers=auth).json()
    assert body["status"] == "training" and body["predictions"] == []
    assert background[-1] == uid(client, auth)                     # training was scheduled


def test_one_month_predicts_from_its_average_but_trains_no_model(client, auth, background):
    me = uid(client, auth)
    add_history(client, auth, 1)
    scheduled = len(background)
    body = client.post(GEN, headers=auth).json()
    assert body["status"] == "completed" and body["history_months"] == 1
    assert next(p for p in body["predictions"] if p["category"] == "Food")["predicted_amount"] == 5000
    assert len(background) == scheduled                            # nothing to train from one month
    assert user_model_service.train_now(me) is False and not user_model_service.model_path(me).exists()


def test_two_months_are_enough_to_train_a_model(client, auth, background):
    me = uid(client, auth)
    add_history(client, auth, 2)
    body = client.post(GEN, headers=auth).json()
    assert body["status"] == "training" and background[-1] == me   # enough data: trains in the background
    assert user_model_service.train_now(me) is True
    body = client.post(GEN, headers=auth).json()
    assert body["status"] == "completed" and body["history_months"] == 2
    assert {p["category"] for p in body["predictions"]} == {"Food", "Transportation"}



def test_trained_model_is_saved_and_used(client, auth, background):
    me = uid(client, auth)
    add_history(client, auth, 5)
    assert user_model_service.train_now(me) is True
    assert user_model_service.model_path(me).exists()
    body = client.post(GEN, headers=auth).json()
    assert body["status"] == "completed" and body["model_type"] == "random_forest_per_category"
    assert {p["category"] for p in body["predictions"]} == {"Food", "Transportation"}


def test_training_with_too_little_data_leaves_no_model(client, auth, background):
    me = uid(client, auth)
    add_history(client, auth, 1)
    assert user_model_service.train_now(me) is False and not user_model_service.model_path(me).exists()


def test_model_goes_stale_when_a_month_completes(client, auth, background):
    me = uid(client, auth)
    add_history(client, auth, 5)
    user_model_service.train_now(me)
    model = user_model_service.load(me)
    assert not user_model_service.is_stale(model)
    assert user_model_service.is_stale(model, today=(pd.Period.now("M") + 1).to_timestamp().date())


def test_users_have_separate_models(client, auth, make_user, background):
    bob = make_user("bob2@example.com")
    add_history(client, auth, 5)
    me = uid(client, auth)
    user_model_service.train_now(me)
    assert user_model_service.load(me) is not None
    assert user_model_service.load(me + 1000) is None


def test_runs_for_one_user_never_overlap(monkeypatch):
    started = []
    monkeypatch.setattr(get_settings(), "PREDICTION_TRAINING", "background")
    monkeypatch.setattr(user_model_service, "_train_safely", lambda u: started.append(u))
    monkeypatch.setattr(user_model_service.threading, "Thread", lambda target, args, **k: type("T", (), {"start": lambda s: None})())
    user_model_service._running.clear(); user_model_service._dirty.clear()
    user_model_service.schedule_training(7)
    user_model_service.schedule_training(7)                        # arrives while the first run is "running"
    assert user_model_service._running == {7} and user_model_service._dirty == {7}
    user_model_service._running.clear(); user_model_service._dirty.clear()

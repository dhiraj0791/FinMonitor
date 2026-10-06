import pytest

from app.ml.classification.expense_classifier import ExpenseClassifier
from app.ml.models.registry import artifact_path
from app.services import classification_service
from tests.ml_fixtures import tiny_xy

URL = "/api/transactions/classify"


@pytest.fixture
def model_dir(client, tmp_path):
    """A trained model saved through the registry and loaded the way the app loads it.
    Depends on `client` so it runs after app startup (which loads the real model)."""
    clf = ExpenseClassifier(version="1.0.0")
    clf.train(*tiny_xy())
    clf.save(artifact_path(clf.name, clf.version, tmp_path))
    assert classification_service.load_classifier(tmp_path) is not None
    return tmp_path


@pytest.fixture
def no_model(client, tmp_path):
    assert classification_service.load_classifier(tmp_path) is None  # empty dir


def test_classify_end_to_end(client, auth, model_dir):
    r = client.post(URL, json={"description": "Swiggy dinner order"}, headers=auth)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["category"] == "Food"
    assert 0 < body["confidence"] <= 1
    assert body["model_name"] == "expense_classifier" and body["model_version"] == "1.0.0"
    assert body["confidence_threshold"] == 0.7
    assert body["requires_confirmation"] == (body["confidence"] < 0.7)
    assert body["alternatives"][0] == {"category": "Food", "probability": body["confidence"]}
    probs = [a["probability"] for a in body["alternatives"]]
    assert probs == sorted(probs, reverse=True)


def test_low_confidence_requires_confirmation(client, auth, model_dir, monkeypatch):
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "CLASSIFIER_CONFIDENCE_THRESHOLD", 0.999)
    body = client.post(URL, json={"description": "uber ride"}, headers=auth).json()
    assert body["requires_confirmation"] is True


@pytest.mark.parametrize("payload", [{}, {"description": ""}, {"description": "   "},
                                     {"description": "x" * 256}, {"description": 123}, {"text": "uber"}])
def test_invalid_requests(client, auth, model_dir, payload):
    r = client.post(URL, json=payload, headers=auth)
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "validation_error"


def test_description_without_usable_text(client, auth, model_dir):
    r = client.post(URL, json={"description": "#4021 9988"}, headers=auth)
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "unprocessable"


def test_requires_login(client, model_dir):
    assert client.post(URL, json={"description": "uber"}).status_code == 401


def test_model_unavailable_returns_503(client, auth, no_model):
    r = client.post(URL, json={"description": "uber ride"}, headers=auth)
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "service_unavailable"


def test_transactions_still_work_without_model(client, auth, no_model):
    r = client.post("/api/transactions", headers=auth, json={
        "date": "2026-09-01", "description": "uber ride", "amount": 10,
        "transaction_type": "expense", "category": "Other"})
    assert r.status_code == 201


def test_corrupted_artifact_disables_suggestions_without_crashing(client, auth, tmp_path):
    bad = artifact_path("expense_classifier", "1.0.0", tmp_path)
    bad.parent.mkdir(parents=True)
    bad.write_bytes(b"not a model")
    assert classification_service.load_classifier(tmp_path) is None
    assert client.post(URL, json={"description": "uber"}, headers=auth).status_code == 503


def test_inference_error_is_contained(client, auth, model_dir, monkeypatch):
    def boom(*_):
        raise RuntimeError("broken")

    monkeypatch.setattr(classification_service.current_classifier(), "predict_proba", boom)
    r = client.post(URL, json={"description": "uber ride"}, headers=auth)
    assert r.status_code == 503
    assert "broken" not in r.text


def test_model_is_cached_not_loaded_per_request(client, auth, model_dir, monkeypatch):
    calls = []
    monkeypatch.setattr(ExpenseClassifier, "load", classmethod(lambda cls, p: calls.append(p)))
    for _ in range(3):
        assert client.post(URL, json={"description": "uber ride"}, headers=auth).status_code == 200
    assert calls == []


def test_only_the_configured_version_is_served(client, model_dir, monkeypatch):
    """Phase 5: a newer candidate artifact is NOT served until explicitly activated."""
    from app.core.config import get_settings

    clf = ExpenseClassifier(version="1.1.0")
    clf.train(*tiny_xy())
    clf.save(artifact_path(clf.name, "1.1.0", model_dir))
    assert classification_service.load_classifier(model_dir).version == "1.0.0"  # candidate ignored
    monkeypatch.setattr(get_settings(), "CLASSIFIER_VERSION", "1.1.0")            # activation
    assert classification_service.load_classifier(model_dir).version == "1.1.0"
    monkeypatch.setattr(get_settings(), "CLASSIFIER_VERSION", "1.0.0")            # rollback
    assert classification_service.load_classifier(model_dir).version == "1.0.0"

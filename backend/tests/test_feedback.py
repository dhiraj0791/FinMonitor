import pytest

from app.ml.models.registry import ARTIFACTS_DIR
from app.ml.preprocessing.data_cleaner import normalize_description
from app.services import classification_service
from app.services.feedback_service import redact

FB, QUEUE, ANALYTICS, MODELS = ("/api/classification-feedback", "/api/review/classification-feedback",
                                "/api/review/feedback-analytics", "/api/review/models")


def txn(client, headers, description, category, ttype="expense"):
    r = client.post("/api/transactions", headers=headers, json={
        "date": "2026-09-10", "description": description, "amount": 100, "transaction_type": ttype,
        "category": category})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def feedback(client, headers, tid, category, ftype):
    return client.post(FB, headers=headers, json={"transaction_id": tid, "final_category": category, "feedback_type": ftype})


# --- Recording ---------------------------------------------------------------------------------

def test_accepted_feedback_derives_prediction_on_server(client, auth, classifier_model):
    tid = txn(client, auth, "swiggy dinner", "Food")
    r = feedback(client, auth, tid, "Food", "accepted")
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["predicted_category"] == "Food" and body["final_category"] == "Food"
    assert 0 < body["confidence"] <= 1
    assert (body["model_name"], body["model_version"]) == ("expense_classifier", "1.0.0")
    assert body["status"] == "pending" and body["description"] == "swiggy dinner"


def test_override_preserves_original_prediction(client, auth, classifier_model):
    tid = txn(client, auth, "swiggy dinner", "Shopping")
    body = feedback(client, auth, tid, "Shopping", "overridden").json()
    assert body["predicted_category"] == "Food"        # what the model said, never overwritten
    assert body["final_category"] == "Shopping"
    assert body["feedback_type"] == "overridden"


@pytest.mark.parametrize("saved,claimed", [("Shopping", "accepted"), ("Food", "overridden")])
def test_feedback_type_must_match_the_model(client, auth, classifier_model, saved, claimed):
    tid = txn(client, auth, "swiggy dinner", saved)
    r = feedback(client, auth, tid, saved, claimed)
    assert r.status_code == 422 and "contradicts" in r.json()["error"]["message"]


def test_manual_feedback_with_and_without_model(client, auth, tmp_path):
    classification_service.load_classifier(tmp_path)          # no model available
    tid = txn(client, auth, "local shop", "Shopping")
    body = feedback(client, auth, tid, "Shopping", "manual").json()
    assert body["predicted_category"] is None and body["model_version"] is None
    tid2 = txn(client, auth, "uber ride", "Transportation")
    assert feedback(client, auth, tid2, "Transportation", "accepted").status_code == 503


def test_final_category_must_be_the_saved_category(client, auth, classifier_model):
    tid = txn(client, auth, "swiggy dinner", "Food")
    assert feedback(client, auth, tid, "Bills", "overridden").status_code == 422


def test_salary_cannot_label_an_expense(client, auth, classifier_model):
    tid = txn(client, auth, "office party", "Salary")          # saved as an expense labelled Salary
    r = feedback(client, auth, tid, "Salary", "overridden")
    assert r.status_code == 422 and "income" in r.json()["error"]["message"]


def test_duplicate_feedback_rejected(client, auth, classifier_model):
    tid = txn(client, auth, "uber ride", "Transportation")
    assert feedback(client, auth, tid, "Transportation", "accepted").status_code == 201
    assert feedback(client, auth, tid, "Transportation", "accepted").status_code == 409


def test_cannot_give_feedback_on_another_users_transaction(client, auth, make_user, classifier_model):
    tid = txn(client, auth, "uber ride", "Transportation")
    bob = make_user("bob@example.com")
    assert feedback(client, bob, tid, "Transportation", "accepted").status_code == 404
    assert client.get(FB, headers=bob).json() == []


@pytest.mark.parametrize("body", [
    {"transaction_id": 1, "final_category": "Food", "feedback_type": "accepted", "user_id": 99},  # smuggled identity
    {"transaction_id": 1, "final_category": "../../etc/passwd", "feedback_type": "accepted"},
    {"transaction_id": 1, "final_category": "<script>alert(1)</script>", "feedback_type": "accepted"},
    {"transaction_id": 1, "final_category": "Food", "feedback_type": "approved"},
    {"transaction_id": "1; DROP TABLE users", "final_category": "Food", "feedback_type": "accepted"},
    {"transaction_id": -1, "final_category": "Food", "feedback_type": "accepted"},
    {"transaction_id": 1, "final_category": ["Food"], "feedback_type": "accepted"},
    {"final_category": "Food" * 10_000, "transaction_id": 1, "feedback_type": "accepted"},
])
def test_malicious_or_malformed_input_rejected(client, auth, body):
    r = client.post(FB, headers=auth, json=body)
    assert r.status_code == 422 and r.json()["error"]["code"] == "validation_error"


def test_feedback_requires_login(client):
    assert client.post(FB, json={"transaction_id": 1, "final_category": "Food", "feedback_type": "accepted"}).status_code == 401
    assert client.get(FB).status_code == 401


def test_long_numbers_are_masked_without_changing_model_input(client, auth, classifier_model):
    raw = "UPI 402912345678 swiggy card 4111111111111111 ref1234567 order 12"
    tid = txn(client, auth, raw, "Food")
    body = feedback(client, auth, tid, "Food", "accepted").json()
    assert "402912345678" not in body["description"] and "4111111111111111" not in body["description"]
    assert body["description"] == "UPI #### swiggy card #### ref1234567 order 12"
    assert normalize_description(redact(raw)) == normalize_description(raw)


def test_recording_feedback_never_trains_or_switches_models(client, auth, classifier_model):
    before = sorted(p.name for p in ARTIFACTS_DIR.rglob("*"))
    for d, c in [("uber ride", "Transportation"), ("swiggy lunch", "Shopping"), ("water bill", "Bills")]:
        tid = txn(client, auth, d, c)
        feedback(client, auth, tid, c, "accepted" if c != "Shopping" else "overridden")
    assert sorted(p.name for p in ARTIFACTS_DIR.rglob("*")) == before
    assert classification_service.current_classifier().version == "1.0.0"


def test_deleting_transaction_deletes_its_feedback(client, auth, classifier_model):
    tid = txn(client, auth, "uber ride", "Transportation")
    feedback(client, auth, tid, "Transportation", "accepted")
    assert client.delete(f"/api/transactions/{tid}", headers=auth).status_code == 204
    assert client.get(FB, headers=auth).json() == []


# --- Review ------------------------------------------------------------------------------------

def _pending(client, auth, n=1):
    ids = []
    for i in range(n):
        tid = txn(client, auth, f"uber ride {i}", "Transportation")
        ids.append(feedback(client, auth, tid, "Transportation", "accepted").json()["id"])
    return ids


def test_reviewer_approves_and_rejects_with_audit(client, auth, make_reviewer, classifier_model):
    a, b = _pending(client, auth, 2)
    rev = make_reviewer()
    queue = client.get(QUEUE, headers=rev).json()
    assert [f["id"] for f in queue] == [a, b] and all(f["status"] == "pending" for f in queue)
    ok = client.post(f"{QUEUE}/{a}", headers=rev, json={"decision": "approved"}).json()
    assert ok["status"] == "approved" and ok["reviewed_at"] and ok["reviewed_by"] is not None
    no = client.post(f"{QUEUE}/{b}", headers=rev, json={"decision": "rejected", "note": "ambiguous"}).json()
    assert no["status"] == "rejected" and no["review_notes"] == "ambiguous"
    assert client.get(QUEUE, headers=rev).json() == []                                    # nothing pending
    assert {f["status"] for f in client.get(QUEUE, params={"status": "rejected"}, headers=rev).json()} == {"rejected"}
    assert client.post(f"{QUEUE}/{a}", headers=rev, json={"decision": "rejected"}).status_code == 409  # final


def test_regular_users_cannot_review_or_see_admin_data(client, auth, make_user, classifier_model):
    (fid,) = _pending(client, auth)
    bob = make_user("bob@example.com")
    for h in (auth, bob):
        assert client.get(QUEUE, headers=h).status_code == 403
        assert client.post(f"{QUEUE}/{fid}", headers=h, json={"decision": "approved"}).status_code == 403
        assert client.get(ANALYTICS, headers=h).status_code == 403
        assert client.get(MODELS, headers=h).status_code == 403
    assert client.get(FB, headers=auth).json()[0]["status"] == "pending"


def test_role_cannot_be_set_from_the_browser(client):
    client.post("/api/auth/register", json={"first_name": "M", "last_name": "N", "username": "m_n", "email": "m@example.com", "password": "pass-word-1", "role": "reviewer"})
    tok = client.post("/api/auth/login", json={"email": "m@example.com", "password": "pass-word-1"}).json()["access_token"]
    h = {"Authorization": f"Bearer {tok}"}
    assert client.get("/api/auth/me", headers=h).json()["role"] == "user"
    assert client.get(QUEUE, headers=h).status_code == 403


def test_reviewer_cannot_review_own_feedback(client, make_reviewer, classifier_model):
    rev = make_reviewer()
    (fid,) = _pending(client, rev)
    assert client.post(f"{QUEUE}/{fid}", headers=rev, json={"decision": "approved"}).status_code == 403


@pytest.mark.parametrize("body", [{"decision": "approve"}, {"decision": "approved", "note": "x" * 501},
                                  {"decision": "approved", "status": "approved"}, {}])
def test_invalid_review_bodies(client, auth, make_reviewer, classifier_model, body):
    (fid,) = _pending(client, auth)
    assert client.post(f"{QUEUE}/{fid}", headers=make_reviewer(), json=body).status_code == 422


def test_review_unknown_feedback(client, make_reviewer):
    assert client.post(f"{QUEUE}/999", headers=make_reviewer(), json={"decision": "approved"}).status_code == 404


def test_review_requires_login(client):
    assert client.get(QUEUE).status_code == 401
    assert client.get(MODELS).status_code == 401


# --- Analytics ---------------------------------------------------------------------------------

def test_feedback_analytics(client, auth, make_reviewer, classifier_model):
    for d, c in [("uber ride", "Transportation"), ("water bill", "Bills"), ("swiggy dinner", "Food")]:
        feedback(client, auth, txn(client, auth, d, c), c, "accepted")
    for d, c in [("swiggy lunch", "Shopping"), ("electricity bill", "Other")]:
        feedback(client, auth, txn(client, auth, d, c), c, "overridden")
    feedback(client, auth, txn(client, auth, "random thing", "Other"), "Other", "manual")
    a = client.get(ANALYTICS, headers=make_reviewer()).json()
    assert (a["total_feedback"], a["with_suggestion"], a["accepted"], a["overridden"], a["manual"]) == (6, 5, 3, 2, 1)
    assert a["override_rate"] == 0.4
    assert a["overrides_by_predicted_category"] == {"Food": 1, "Bills": 1}
    assert a["overrides_by_model_version"]["1.0.0"] == {"accepted": 3, "overridden": 2, "override_rate": 0.4}
    assert sum(b["accepted"] + b["overridden"] for b in a["confidence_bins"]) == 5
    assert a["by_status"] == {"pending": 6}
    assert a["calibration"]["sufficient"] is False and "Insufficient" in a["calibration"]["message"]


# --- Model status (read-only) ------------------------------------------------------------------

def test_model_status_is_read_only_for_reviewers(client, make_reviewer):
    rev = make_reviewer()
    body = client.get(MODELS, headers=rev).json()
    assert body["models"]["expense_classifier"]["production_version"] == "1.0.0"
    assert body["models"]["budget_predictor"]["production_version"] == "1.0.0"
    assert "manage activate" in body["activation"]
    for path in (MODELS, f"{MODELS}/activate", "/api/review/models/expense_classifier/activate"):
        assert client.post(path, headers=rev, json={"version": "9.9.9"}).status_code in (404, 405)

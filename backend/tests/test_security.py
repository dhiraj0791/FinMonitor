"""Phase 7 security tests. Each test names the threat it covers. A passing test shows that this
specific attack is blocked; it is not proof that the application is secure."""

import json
import logging
import subprocess
import sys
from datetime import timedelta

import jwt
import pytest
from pydantic import ValidationError

from app.core import security
from app.core.config import BACKEND_DIR, Settings, get_settings
from app.core.database import SessionLocal, utcnow
from app.core.rate_limit import RateLimitedError, SlidingWindowLimiter, limiter
from app.main import app
from app.models import AuditEvent, User

PUBLIC = {("POST", "/api/auth/register"), ("POST", "/api/auth/register/start"), ("POST", "/api/auth/register/verify"), ("POST", "/api/auth/login"), ("POST", "/api/auth/forgot-password/start"), ("POST", "/api/auth/forgot-password/verify"), ("POST", "/api/auth/forgot-password/reset"), ("GET", "/api/health"), ("GET", "/api/ready")}
SECRET = "test-secret-key-that-is-at-least-32-characters-long"


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


def me(client, token):
    return client.get("/api/auth/me", headers=bearer(token))


def _uid(client, headers):
    return client.get("/api/auth/me", headers=headers).json()["id"]


def _txn(client, h, **kw):
    body = {"date": "2026-09-10", "description": "item", "amount": 100, "transaction_type": "expense", "category": "Food"} | kw
    return client.post("/api/transactions", headers=h, json=body)


# --- Authentication -------------------------------------------------------------------------------

@pytest.mark.parametrize("claims_or_token", [
    {"sub": "1", "type": "access", "iat": 1},                                     # no exp: would never expire
    {"sub": "1", "type": "access", "exp": 9_999_999_999},                         # no iat
    {"sub": "1", "iat": 1, "exp": 9_999_999_999},                                 # no type
    {"sub": "1", "type": "refresh", "iat": 1, "exp": 9_999_999_999},              # wrong type
    {"sub": "abc", "type": "access", "iat": 1, "exp": 9_999_999_999},             # non-numeric subject
    {"sub": "1", "type": "access", "iat": 1, "exp": 1},                           # expired
    "not.a.jwt", "", "Bearer", "x" * 5000,
])
def test_invalid_tokens_are_rejected_uniformly(client, auth, claims_or_token):
    token = jwt.encode(claims_or_token, SECRET, algorithm="HS256") if isinstance(claims_or_token, dict) else claims_or_token
    r = me(client, token)
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "unauthorized" and "Traceback" not in r.text


def test_forged_signature_and_alg_none_rejected(client, auth):
    claims = {"sub": "1", "type": "access", "iat": 1, "exp": 9_999_999_999}
    assert me(client, jwt.encode(claims, "another-key-another-key-another-key!!", algorithm="HS256")).status_code == 401
    assert me(client, jwt.encode(claims, None, algorithm="none")).status_code == 401
    assert me(client, jwt.encode(claims, SECRET, algorithm="HS512")).status_code == 401  # algorithm pinned


def test_issued_tokens_carry_required_claims_and_expire(client, auth):
    payload = jwt.decode(auth["Authorization"].split()[1], SECRET, algorithms=["HS256"])
    assert payload["type"] == "access" and {"sub", "iat", "exp"} <= payload.keys()
    assert payload["exp"] - payload["iat"] == get_settings().ACCESS_TOKEN_EXPIRE_MINUTES * 60
    just_expired = jwt.encode({**payload, "exp": utcnow() - timedelta(seconds=1)}, SECRET, algorithm="HS256")
    assert me(client, just_expired).status_code == 401


def test_token_of_deleted_user_is_rejected(client, auth):
    with SessionLocal() as s:
        s.delete(s.query(User).one())
        s.commit()
    assert client.get("/api/auth/me", headers=auth).status_code == 401


def test_passwords_are_hashed_never_returned_and_bounded(client, auth):
    with SessionLocal() as s:
        stored = s.query(User).one().password_hash
    assert stored.startswith("scrypt$") and "s3cret-pass" not in stored
    assert "password" not in json.dumps(client.get("/api/auth/me", headers=auth).json())
    r = client.post("/api/auth/login", json={"email": "alice@example.com", "password": "x" * 129})
    assert r.status_code == 422  # an unbounded password would make one request hash megabytes


def test_login_does_the_same_hashing_work_for_unknown_emails(client, auth, monkeypatch):
    calls = []
    real = security._scrypt
    monkeypatch.setattr(security, "_scrypt", lambda *a, **k: calls.append(1) or real(*a, **k))
    for email in ("alice@example.com", "nobody@example.com"):
        calls.clear()
        r = client.post("/api/auth/login", json={"email": email, "password": "wrong-password"})
        assert r.status_code == 401 and r.json()["error"]["message"] == "Invalid email or password"
        assert len(calls) == 1  # one scrypt either way: timing doesn't reveal registered emails


def test_production_hash_defaults_and_rehash_on_login(client, auth, monkeypatch):
    defaults = {k: Settings.model_fields[k].default for k in ("PASSWORD_SCRYPT_N", "PASSWORD_SCRYPT_R", "PASSWORD_SCRYPT_P")}
    # Default (N=2^14, r=8, p=5) is one of the OWASP-listed scrypt configurations.
    assert defaults == {"PASSWORD_SCRYPT_N": 2**14, "PASSWORD_SCRYPT_R": 8, "PASSWORD_SCRYPT_P": 5}
    monkeypatch.setattr(get_settings(), "PASSWORD_SCRYPT_P", 2)
    assert client.post("/api/auth/login", json={"email": "alice@example.com", "password": "s3cret-pass"}).status_code == 200
    with SessionLocal() as s:
        assert s.query(User).one().password_hash.split("$")[3] == "2"   # upgraded transparently


@pytest.mark.parametrize("overrides,problem", [
    ({"SECRET_KEY": "change-me-to-a-long-random-string-at-least-32-chars"}, "SECRET_KEY"),
    ({"SECRET_KEY": "a" * 40}, "SECRET_KEY"),
    ({"CORS_ORIGINS": "*"}, "CORS_ORIGINS"),
    ({"CORS_ORIGINS": "http://app.example.com"}, "CORS_ORIGINS"),
    ({"PASSWORD_SCRYPT_P": 1}, "SCRYPT_REFERENCE_CONFIGS"),
    ({"PASSWORD_SCRYPT_N": 2**12, "PASSWORD_SCRYPT_P": 40}, "SCRYPT_REFERENCE_CONFIGS"),   # big p can't offset small N
    ({"PASSWORD_SCRYPT_R": 4}, "SCRYPT_REFERENCE_CONFIGS"),
    ({"RATE_LIMIT_ENABLED": False}, "RATE_LIMIT_ENABLED"),
    ({"SMTP_HOST": ""}, "SMTP_HOST"),                        # registration sends codes by email: SMTP is required
])
def test_production_refuses_unsafe_configuration(overrides, problem):
    good = {"ENVIRONMENT": "production", "SECRET_KEY": "Zq8vT3nW-kP2sYb7_LmR4cXe9HdJ6aUf1GiN0oQz5tVw",
            "CORS_ORIGINS": "https://app.example.com", "PASSWORD_SCRYPT_P": 5, "RATE_LIMIT_ENABLED": True,
            "SMTP_HOST": "smtp.example.com", "EMAIL_VERIFICATION_REQUIRED": True}
    Settings(**good)  # a safe production configuration starts
    with pytest.raises(ValidationError, match=problem):
        Settings(**(good | overrides))
    with pytest.raises(ValidationError):
        Settings(SECRET_KEY="short")  # every environment needs >= 32 characters


def test_production_hides_docs_and_openapi_schema():
    code = ("from app.main import app; print(app.docs_url, app.openapi_url)")
    env = {"ENVIRONMENT": "production", "SECRET_KEY": "Zq8vT3nW-kP2sYb7_LmR4cXe9HdJ6aUf1GiN0oQz5tVw",
           "CORS_ORIGINS": "https://app.example.com", "DATABASE_URL": "sqlite://", "SMTP_HOST": "smtp.example.com", "SYSTEMROOT": __import__("os").environ.get("SYSTEMROOT", "")}
    out = subprocess.run([sys.executable, "-c", code], cwd=BACKEND_DIR, env=env, capture_output=True, text=True, timeout=120)
    assert out.stdout.strip() == "None None", out.stderr[-500:]


# --- Authorization: every endpoint, IDOR, privilege escalation --------------------------------------

def _routes():
    """Every endpoint the app actually serves (from its OpenAPI schema, so new routes are covered)."""
    for path, ops in app.openapi()["paths"].items():
        for method in ops:
            yield method.upper(), path


def test_every_non_public_endpoint_requires_authentication(client):
    checked = 0
    for method, path in _routes():
        if (method, path) in PUBLIC:
            continue
        r = client.request(method, path.format(transaction_id=1, budget_id=1, feedback_id=1), json={})
        assert r.status_code == 401, (method, path, r.status_code)
        checked += 1
    assert checked >= 30  # guards against the route list silently becoming empty


def test_every_review_endpoint_is_reviewer_only(client, auth):
    review = [(m, p) for m, p in _routes() if p.startswith("/api/review")]
    assert len(review) >= 5
    for method, path in review:
        r = client.request(method, path.format(feedback_id=1), headers=auth, json={"decision": "approved"})
        assert r.status_code == 403, (method, path)


def test_idor_on_every_owned_resource(client, auth, make_user, db, classifier_model):
    from tests.monitoring_helpers import month_ago, store_forecast

    NOW = month_ago(0)

    tid = _txn(client, auth, description="uber ride", category="Transportation").json()["id"]
    bid = client.post("/api/budgets", headers=auth, json={"category": "Food", "month": 9, "year": 2026, "budget_amount": 100}).json()["id"]
    fid = client.post("/api/classification-feedback", headers=auth, json={"transaction_id": tid, "final_category": "Transportation",
                                                                          "feedback_type": "accepted"}).json()["id"]
    store_forecast(db, _uid(client, auth), NOW, {"Food": 500, "Total": 500})
    bob = make_user("bob@example.com")
    assert client.get(f"/api/transactions/{tid}", headers=bob).status_code == 404
    assert client.put(f"/api/transactions/{tid}", headers=bob, json={"date": "2026-09-10", "description": "x", "amount": 1,
                                                                     "transaction_type": "expense", "category": "Food"}).status_code == 404
    assert client.delete(f"/api/transactions/{tid}", headers=bob).status_code == 404
    assert client.get(f"/api/budgets/{bid}", headers=bob).status_code == 404
    assert client.put(f"/api/budgets/{bid}", headers=bob, json={"category": "Food", "month": 9, "year": 2026, "budget_amount": 1}).status_code == 404
    assert client.post("/api/classification-feedback", headers=bob, json={"transaction_id": tid, "final_category": "Transportation",
                                                                          "feedback_type": "accepted"}).status_code == 404
    assert client.post(f"/api/review/classification-feedback/{fid}", headers=bob, json={"decision": "approved"}).status_code == 403
    # user_id smuggled in query strings is ignored: identity always comes from the token
    for path in ("/api/transactions", "/api/predictions", "/api/classification-feedback", "/api/budgets"):
        assert client.get(path, params={"user_id": _uid(client, auth)}, headers=bob).json() == []
    assert client.get(f"/api/transactions/{tid}", headers=auth).json()["description"] == "uber ride"  # untouched


def test_reviewers_gain_no_extra_powers(client, auth, make_reviewer):
    rev = make_reviewer()
    tid = _txn(client, auth).json()["id"]
    assert client.get(f"/api/transactions/{tid}", headers=rev).status_code == 404          # no access to user data
    assert client.get("/api/transactions", headers=rev).json() == []
    for method, path in [("POST", "/api/review/models"), ("POST", "/api/users/1/role"), ("GET", "/api/users"),
                         ("POST", "/api/review/models/activate"), ("GET", "/api/admin")]:
        assert client.request(method, path, headers=rev, json={}).status_code in (404, 405)


# --- Mass assignment, validation, injection, XSS --------------------------------------------------

def test_protected_fields_cannot_be_set_by_the_browser(client, auth, make_user, classifier_model):
    bob_id = _uid(client, make_user("bob@example.com"))
    t = _txn(client, auth, user_id=bob_id, id=999, created_at="2000-01-01T00:00:00", updated_at="2000-01-01T00:00:00").json()
    assert t["user_id"] != bob_id and t["id"] != 999 and not t["created_at"].startswith("2000")
    b = client.post("/api/budgets", headers=auth, json={"category": "Food", "month": 9, "year": 2026, "budget_amount": 100,
                                                        "user_id": bob_id}).json()
    assert b["user_id"] != bob_id
    r = client.post("/api/classification-feedback", headers=auth, json={
        "transaction_id": t["id"], "final_category": "Food", "feedback_type": "manual",
        "model_version": "9.9.9", "status": "approved", "reviewed_by": 1})
    assert r.status_code == 422                                  # feedback bodies are strict
    assert client.post("/api/auth/register", json={"first_name": "M", "last_name": "N", "username": "m_n", "email": "m@x.com",
                                                   "password": "password-1", "role": "reviewer"}).json()["role"] == "user"


@pytest.mark.parametrize("field,value", [
    ("amount", 0), ("amount", -1), ("amount", 10_000_000_000), ("amount", 1.001), ("amount", "abc"), ("amount", None),
    ("amount", [1]), ("amount", {"v": 1}), ("description", ""), ("description", "   "), ("description", "x" * 256),
    ("description", None), ("description", ["a"]), ("date", "2026-02-30"), ("date", "yesterday"), ("date", 20260910),
    ("category", "' OR 1=1 --"), ("category", None), ("transaction_type", "transfer"), ("payment_method", "bitcoin"),
])
def test_transaction_input_validation(client, auth, field, value):
    r = _txn(client, auth, **{field: value})
    assert r.status_code == 422 and r.json()["error"]["code"] == "validation_error"


@pytest.mark.parametrize("override", [{"month": 0}, {"month": 13}, {"year": 1999}, {"year": 2101}, {"budget_amount": 0},
                                      {"budget_amount": -5}, {"budget_amount": 1e13}, {"category": "Salary"}, {"month": "1; DROP"}])
def test_budget_input_validation(client, auth, override):
    body = {"category": "Food", "month": 9, "year": 2026, "budget_amount": 100} | override
    assert client.post("/api/budgets", headers=auth, json=body).status_code == 422


@pytest.mark.parametrize("payload", ["' OR 1=1 --", "Robert'); DROP TABLE transactions;--", "1; SELECT * FROM users",
                                     "<script>alert(1)</script>", "<img src=x onerror=alert(1)>"])
def test_injection_payloads_are_stored_as_plain_text(client, auth, make_user, payload):
    t = _txn(client, auth, description=payload).json()
    assert client.get(f"/api/transactions/{t['id']}", headers=auth).json()["description"] == payload
    bob = make_user("bob@example.com")
    assert client.get("/api/transactions", headers=bob).json() == []        # no leakage via the payload
    assert len(client.get("/api/transactions", headers=auth).json()) == 1   # table intact
    r = client.get("/api/transactions", headers=auth)
    assert r.headers["content-type"].startswith("application/json") and r.headers["x-content-type-options"] == "nosniff"


@pytest.mark.parametrize("path,params", [
    ("/api/transactions", {"category": "' OR 1=1 --"}), ("/api/transactions", {"start_date": "2026-01-01' OR '1'='1"}),
    ("/api/analytics/monthly", {"category": "Food' --"}), ("/api/predictions/evaluation", {"model_version": "../../etc/passwd"}),
    ("/api/predictions/evaluation", {"model_version": "1.0.0; DROP TABLE predictions"}), ("/api/budgets/status", {"category": "x' OR 1=1"}),
])
def test_injection_in_filters_is_rejected(client, auth, path, params):
    assert client.get(path, params=params, headers=auth).status_code == 422


@pytest.mark.parametrize("path", ["/api/transactions/1 OR 1=1", "/api/transactions/..%2F..%2Fbackend%2F.env",
                                  "/api/budgets/1;DROP", "/api/review/classification-feedback/abc"])
def test_path_parameters_must_be_integers(client, auth, path):
    method = "POST" if "review" in path else "GET"
    assert client.request(method, path, headers=auth, json={"decision": "approved"}).status_code in (403, 404, 422)


# --- Pagination, body size, rate limiting ---------------------------------------------------------

@pytest.mark.parametrize("path", ["/api/transactions", "/api/predictions", "/api/classification-feedback", "/api/budgets",
                                  "/api/predictions/evaluation"])
def test_list_endpoints_have_a_maximum_page_size(client, auth, path):
    assert client.get(path, params={"limit": 1_000_000_000}, headers=auth).status_code == 422
    assert client.get(path, params={"limit": 500}, headers=auth).status_code == 200
    assert client.get(path, params={"offset": -1}, headers=auth).status_code == 422


def test_oversized_bodies_are_rejected_before_parsing(client, auth):
    big = b'{"email":"a@x.com","password":"' + b"x" * 100_000 + b'"}'
    r = client.post("/api/auth/login", content=big, headers={"Content-Type": "application/json"})
    assert r.status_code == 413 and r.json()["error"]["code"] == "payload_too_large"
    chunked = client.post("/api/transactions", headers=auth | {"Content-Type": "application/json"},
                          content=(b"x" * 10_000 for _ in range(10)))   # no Content-Length: counted while streaming
    assert chunked.status_code == 413


def test_login_and_register_are_rate_limited(client, auth, monkeypatch):
    monkeypatch.setattr(get_settings(), "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(get_settings(), "RATE_LIMIT_AUTH_PER_MINUTE", 3)
    codes = [client.post("/api/auth/login", json={"email": "alice@example.com", "password": f"guess-{i}"}).status_code
             for i in range(5)]
    assert codes == [401, 401, 401, 429, 429]
    r = client.post("/api/auth/login", json={"email": "alice@example.com", "password": "s3cret-pass"})
    assert r.status_code == 429 and int(r.headers["Retry-After"]) >= 1      # even correct passwords wait
    limiter.reset()
    regs = [client.post("/api/auth/register", json={"first_name": "n", "last_name": "n", "username": f"user_r{i}", "email": f"r{i}@x.com", "password": "password-1"}).status_code
            for i in range(4)]
    assert regs == [201, 201, 201, 429]


def test_expensive_endpoints_are_rate_limited_per_user(client, auth, make_user, classifier_model, monkeypatch):
    monkeypatch.setattr(get_settings(), "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(get_settings(), "RATE_LIMIT_CLASSIFY_PER_MINUTE", 2)
    monkeypatch.setattr(get_settings(), "RATE_LIMIT_GENERATE_PER_MINUTE", 1)
    cl = lambda h: client.post("/api/transactions/classify", headers=h, json={"description": "uber ride"}).status_code  # noqa: E731
    assert [cl(auth), cl(auth), cl(auth)] == [200, 200, 429]
    bob = make_user("bob@example.com")           # made before the limit applies to registration
    assert cl(bob) == 200                         # limits are per user, not global
    gen = [client.post("/api/predictions/generate", headers=auth).status_code for _ in range(2)]
    assert gen[1] == 429


def test_limiter_window_expires():
    lim = SlidingWindowLimiter()
    lim.hit("k", 2, window=60, now=0)
    lim.hit("k", 2, window=60, now=1)
    with pytest.raises(RateLimitedError) as e:
        lim.hit("k", 2, window=60, now=30)
    assert e.value.retry_after == 30
    lim.hit("k", 2, window=60, now=61)             # first hit has expired


# --- Headers, CORS, error handling, logging -------------------------------------------------------

def test_security_headers_on_every_response(client, auth):
    for r in (client.get("/api/health"), client.get("/api/transactions", headers=auth), client.get("/api/nope")):
        h = r.headers
        assert h["x-content-type-options"] == "nosniff" and h["x-frame-options"] == "DENY"
        assert h["referrer-policy"] == "no-referrer" and "default-src 'none'" in h["content-security-policy"]
        assert h["cache-control"] == "no-store" and "server" not in h
        assert "strict-transport-security" not in h      # only when served over HTTPS (HSTS_ENABLED)


def test_hsts_only_when_enabled():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.core.http_security import SecurityHeadersMiddleware

    mini = FastAPI()
    mini.get("/x")(lambda: {})
    mini.add_middleware(SecurityHeadersMiddleware, hsts=True)
    assert "max-age=31536000" in TestClient(mini).get("/x").headers["strict-transport-security"]


def test_cors_allows_only_configured_origin_without_credentials(client):
    ok = client.options("/api/transactions", headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET",
                                                      "Access-Control-Request-Headers": "authorization"})
    assert ok.headers["access-control-allow-origin"] == "http://localhost:5173"
    assert "access-control-allow-credentials" not in ok.headers
    evil = client.options("/api/transactions", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in evil.headers
    odd = client.options("/api/transactions", headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "GET",
                                                       "Access-Control-Request-Headers": "x-evil"})
    assert odd.status_code == 400


def test_unexpected_errors_reveal_nothing_internal(client, auth, monkeypatch):
    from app.services import analytics_service

    def boom(*a, **k):
        raise RuntimeError(f"db at {get_settings().DATABASE_URL} with key {SECRET} failed in C:\\app\\core.py")

    monkeypatch.setattr(analytics_service, "summary", boom)
    from fastapi.testclient import TestClient

    with TestClient(app, raise_server_exceptions=False) as c:
        r = c.get("/api/analytics/summary", headers=auth)
    assert r.status_code == 500 and r.json() == {"error": {"code": "internal_error", "message": "An unexpected error occurred", "details": None}}
    for leak in (SECRET, "sqlite", "core.py", "RuntimeError", "Traceback"):
        assert leak not in r.text


def test_public_and_info_endpoints_expose_no_secrets_or_paths(client, auth, make_reviewer, budget_model):
    texts = [client.get("/api/health").text, client.get("/api/ready").text,
             client.get("/api/predictions/model", headers=auth).text,
             client.get("/api/review/models", headers=make_reviewer()).text,
             client.get("/api/review/evidence", headers=make_reviewer("rev2@example.com")).text]
    for t in texts:
        for leak in (SECRET, "sqlite:", ".joblib", "artifacts", "Users\\", "/Users/", "password_hash", "DATABASE_URL"):
            assert leak not in t, leak


def test_sensitive_values_never_reach_the_logs(client, caplog, classifier_model, monkeypatch):
    caplog.set_level(logging.DEBUG)
    client.post("/api/auth/register", json={"first_name": "L", "last_name": "L", "username": "user_log", "email": "log@x.com", "password": "very-secret-pw-1"})
    token = client.post("/api/auth/login", json={"email": "log@x.com", "password": "very-secret-pw-1"}).json()["access_token"]
    h = bearer(token)
    tid = _txn(client, h, description="salary of 4111111111111111 to Ramesh").json()["id"]
    client.post("/api/transactions/classify", headers=h, json={"description": "Swiggy order for Ramesh"})
    client.post("/api/classification-feedback", headers=h, json={"transaction_id": tid, "final_category": "Food", "feedback_type": "manual"})
    monkeypatch.setattr(classification_failure := __import__("app.services.classification_service", fromlist=["x"]),
                        "_classifier", None)
    client.post("/api/transactions/classify", headers=h, json={"description": "Ramesh secret"})
    logged = caplog.text
    for secret in ("very-secret-pw-1", token, "4111111111111111", "Ramesh", SECRET):
        assert secret not in logged, secret
    assert classification_failure


# --- Reviewer decisions: race-safety and audit trail ----------------------------------------------

def test_concurrent_review_decisions_cannot_both_win(client, auth, make_reviewer, classifier_model, db):
    from app.repositories import feedback_repository

    tid = _txn(client, auth, description="uber ride", category="Transportation").json()["id"]
    fid = client.post("/api/classification-feedback", headers=auth, json={"transaction_id": tid, "final_category": "Transportation",
                                                                          "feedback_type": "accepted"}).json()["id"]
    # Two reviewers who both read "pending": only the first conditional update succeeds.
    assert feedback_repository.decide_if_pending(db, fid, "approved", 1, None, utcnow()) is True
    assert feedback_repository.decide_if_pending(db, fid, "rejected", 2, None, utcnow()) is False
    db.rollback()
    r1, r2 = make_reviewer("r1@example.com"), make_reviewer("r2@example.com")
    assert client.post(f"/api/review/classification-feedback/{fid}", headers=r1, json={"decision": "approved"}).status_code == 200
    assert client.post(f"/api/review/classification-feedback/{fid}", headers=r2, json={"decision": "rejected"}).status_code == 409
    with SessionLocal() as s:
        events = s.query(AuditEvent).filter(AuditEvent.action == "feedback.review").all()
    assert [(e.target, e.result) for e in events] == [(f"feedback:{fid}", "approved")]
    assert all("uber" not in (e.details or "") for e in events)   # no financial payload in the audit trail


def test_role_changes_activation_and_denials_are_audited(client, make_user, make_reviewer, classifier_model, tmp_path):
    from app.manage import activate, set_role

    make_user("promote@example.com")
    set_role("promote@example.com", "reviewer")
    rev = make_reviewer("selfrev@example.com")
    tid = _txn(client, rev).json()["id"]
    fid = client.post("/api/classification-feedback", headers=rev, json={"transaction_id": tid, "final_category": "Food",
                                                                         "feedback_type": "manual"}).json()["id"]
    assert client.post(f"/api/review/classification-feedback/{fid}", headers=rev, json={"decision": "approved"}).status_code == 403
    classifier_model.save(tmp_path / "expense_classifier" / "1.2.0.joblib")
    activate("expense_classifier", "1.2.0", tmp_path, tmp_path / ".env")
    with pytest.raises(SystemExit):
        activate("expense_classifier", "9.9.9", tmp_path, tmp_path / ".env")
    with SessionLocal() as s:
        events = [(e.action, e.result, e.details) for e in s.query(AuditEvent).order_by(AuditEvent.id)]
    assert ("user.role_change", "success", "user -> reviewer") in events
    assert ("feedback.review", "denied", "own feedback") in events
    assert ("model.activate", "success", "1.0.0 -> 1.2.0") in events
    assert ("model.activate", "failed", "no artifact for 9.9.9") in events
    with SessionLocal() as s:
        assert all(e.actor.startswith(("os:", "user:")) for e in s.query(AuditEvent))


@pytest.mark.parametrize("n,r,p,ok", [
    (2**17, 8, 1, True), (2**16, 8, 2, True), (2**15, 8, 3, True), (2**14, 8, 5, True), (2**13, 8, 10, True),
    (2**14, 8, 4, False), (2**16, 8, 1, False), (2**12, 8, 50, False), (2**14, 4, 10, False), (2**18, 8, 1, True),
])
def test_scrypt_parameters_checked_as_complete_configurations(n, r, p, ok):
    from app.core.config import scrypt_meets_reference

    assert scrypt_meets_reference(n, r, p) is ok

from app.core.security import hash_password, verify_password

USER = {"first_name": "Alice", "last_name": "Smith", "username": "alice_s", "email": "Alice@Example.com", "password": "s3cret-pass"}


def test_register_returns_user_without_password(client):
    r = client.post("/api/auth/register", json=USER)
    assert r.status_code == 201
    body = r.json()
    assert body["email"] == "alice@example.com"  # normalized
    assert "password" not in body and "password_hash" not in body


def test_duplicate_email_rejected_case_insensitively(client):
    client.post("/api/auth/register", json=USER)
    r = client.post("/api/auth/register", json={**USER, "email": "alice@EXAMPLE.com", "username": "alice_two"})
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "conflict"


def test_register_validation(client):
    r = client.post("/api/auth/register", json={"first_name": "", "last_name": "x", "username": "a", "email": "not-an-email", "password": "short"})
    assert r.status_code == 422
    fields = {d["field"] for d in r.json()["error"]["details"]}
    assert fields == {"first_name", "username", "email", "password"}


def test_login_and_me(client):
    client.post("/api/auth/register", json=USER)
    r = client.post("/api/auth/login", json={"email": "alice@example.com", "password": USER["password"]})
    assert r.status_code == 200
    token = r.json()["access_token"]
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["email"] == "alice@example.com"


def test_login_invalid_password(client):
    client.post("/api/auth/register", json=USER)
    r = client.post("/api/auth/login", json={"email": USER["email"], "password": "wrong-password"})
    assert r.status_code == 401
    assert r.json()["error"]["message"] == "Invalid email or password"


def test_login_unknown_email_same_error(client):
    r = client.post("/api/auth/login", json={"email": "nobody@example.com", "password": "whatever1"})
    assert r.status_code == 401
    assert r.json()["error"]["message"] == "Invalid email or password"


def test_unauthorized_requests(client):
    assert client.get("/api/auth/me").status_code == 401
    bad = client.get("/api/auth/me", headers={"Authorization": "Bearer garbage"})
    assert bad.status_code == 401
    assert bad.json()["error"]["code"] == "unauthorized"


def test_password_hashing():
    h = hash_password("s3cret-pass")
    assert "s3cret-pass" not in h
    assert hash_password("s3cret-pass") != h  # salted
    assert verify_password("s3cret-pass", h)
    assert not verify_password("wrong", h)
    assert not verify_password("s3cret-pass", "malformed")

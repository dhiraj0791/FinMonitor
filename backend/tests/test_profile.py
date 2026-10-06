import pytest

from app.core.config import get_settings

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
PW = "s3cret-pass"


@pytest.fixture(autouse=True)
def _uploads(monkeypatch, tmp_path):
    monkeypatch.setattr(get_settings(), "UPLOADS_DIR", str(tmp_path))


def me(client, auth):
    return client.get("/api/auth/me", headers=auth).json()


def test_rename(client, auth):
    r = client.put("/api/auth/me", headers=auth, json={"name": "New Name"})
    assert r.status_code == 200 and me(client, auth)["name"] == "New Name"
    assert client.put("/api/auth/me", headers=auth, json={"name": "   "}).status_code == 422


def test_change_email_needs_the_password_and_a_free_address(client, auth, make_user):
    make_user("taken@example.com")
    assert client.put("/api/auth/email", headers=auth, json={"new_email": "x@example.com", "password": "wrong"}).status_code == 403
    assert client.put("/api/auth/email", headers=auth, json={"new_email": "taken@example.com", "password": PW}).status_code == 409
    r = client.put("/api/auth/email", headers=auth, json={"new_email": "New@Example.com", "password": PW})
    assert r.status_code == 200 and r.json()["email"] == "new@example.com"
    assert client.post("/api/auth/login", json={"email": "new@example.com", "password": PW}).status_code == 200


def test_avatar_upload_read_and_remove(client, auth):
    assert me(client, auth)["has_avatar"] is False and client.get("/api/auth/avatar", headers=auth).status_code == 404
    r = client.put("/api/auth/avatar", headers=auth, files={"file": ("me.png", PNG, "image/png")})
    assert r.status_code == 200 and r.json()["has_avatar"] is True
    got = client.get("/api/auth/avatar", headers=auth)
    assert got.status_code == 200 and got.content == PNG and got.headers["content-type"] == "image/png"
    assert client.delete("/api/auth/avatar", headers=auth).status_code == 204
    assert me(client, auth)["has_avatar"] is False


def test_avatar_rejects_non_images_and_big_files(client, auth, monkeypatch):
    bad = client.put("/api/auth/avatar", headers=auth, files={"file": ("x.png", b"<html>not an image</html>", "image/png")})
    assert bad.status_code == 422                                    # judged by the bytes, not the name or type
    monkeypatch.setattr(get_settings(), "AVATAR_MAX_BYTES", 1024)
    big = client.put("/api/auth/avatar", headers=auth, files={"file": ("big.png", PNG + b"0" * 2000, "image/png")})
    assert big.status_code == 413


def test_users_have_separate_photos(client, auth, make_user):
    other = make_user("other-photo@example.com")
    client.put("/api/auth/avatar", headers=auth, files={"file": ("me.png", PNG, "image/png")})
    assert client.get("/api/auth/avatar", headers=other).status_code == 404


def test_export_csvs_are_the_users_own_and_reimportable(client, auth, make_user):
    client.post("/api/transactions", headers=auth, json={"date": "2026-09-01", "description": "=SUM(1)", "amount": 12.5,
                                                         "transaction_type": "expense", "category": "Food", "payment_method": "upi"})
    client.post("/api/budgets", headers=auth, json={"category": "Food", "month": 9, "year": 2026, "budget_amount": 500})
    other = make_user("other-export@example.com")
    t = client.get("/api/transactions/export", headers=auth)
    assert t.status_code == 200 and t.headers["content-type"].startswith("text/csv")
    lines = t.text.splitlines()
    assert lines[0] == "date,description,amount,category,type,payment_method"
    assert lines[1] == "2026-09-01,'=SUM(1),12.50,Food,expense,upi"            # formula text is defused
    assert client.get("/api/budgets/export", headers=auth).text.splitlines() == ["year,month,category,amount", "2026,9,Food,500.00"]
    assert client.get("/api/transactions/export", headers=other).text.splitlines() == [lines[0]]   # nothing of Alice's


def test_delete_account_removes_everything(client, auth):
    client.post("/api/transactions", headers=auth, json={"date": "2026-09-01", "description": "x", "amount": 1,
                                                         "transaction_type": "expense", "category": "Food"})
    client.put("/api/auth/avatar", headers=auth, files={"file": ("me.png", PNG, "image/png")})
    assert client.post("/api/auth/delete-account", headers=auth, json={"password": "wrong"}).status_code == 403
    assert client.get("/api/auth/me", headers=auth).status_code == 200            # a wrong password deletes nothing
    assert client.post("/api/auth/delete-account", headers=auth, json={"password": PW}).status_code == 204
    assert client.get("/api/auth/me", headers=auth).status_code == 401
    assert client.post("/api/auth/login", json={"email": "alice@example.com", "password": PW}).status_code == 401

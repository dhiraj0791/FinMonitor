URL = "/api/auth/change-password"
LOGIN = "/api/auth/login"


def body(cur="s3cret-pass", new="NewPassword456!"):
    return {"current_password": cur, "new_password": new}


def test_change_password_then_login_with_the_new_one(client, auth):
    assert client.post(URL, headers=auth, json=body()).status_code == 204
    creds = {"email": "alice@example.com"}
    assert client.post(LOGIN, json={**creds, "password": "NewPassword456!"}).status_code == 200
    assert client.post(LOGIN, json={**creds, "password": "s3cret-pass"}).status_code == 401


def test_wrong_current_password_is_rejected_and_changes_nothing(client, auth):
    r = client.post(URL, headers=auth, json=body(cur="not-the-password"))
    assert r.status_code == 403            # not 401: that would sign the user out of the app
    assert client.post(LOGIN, json={"email": "alice@example.com", "password": "s3cret-pass"}).status_code == 200


def test_new_password_must_differ_and_be_long_enough(client, auth):
    assert client.post(URL, headers=auth, json=body(new="s3cret-pass")).status_code == 409
    assert client.post(URL, headers=auth, json=body(new="short")).status_code == 422


def test_requires_login(client):
    assert client.post(URL, json=body()).status_code == 401

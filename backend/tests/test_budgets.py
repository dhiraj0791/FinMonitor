BUDGET = {"category": "Food", "month": 9, "year": 2026, "budget_amount": 500}


def _create(client, headers, **overrides):
    return client.post("/api/budgets", json={**BUDGET, **overrides}, headers=headers)


def test_create_and_retrieve_budget(client, auth):
    r = _create(client, auth)
    assert r.status_code == 201
    b = r.json()
    assert client.get(f"/api/budgets/{b['id']}", headers=auth).json()["budget_amount"] == 500


def test_list_budgets_filtered(client, auth):
    _create(client, auth)
    _create(client, auth, month=10)
    assert len(client.get("/api/budgets", headers=auth).json()) == 2
    assert len(client.get("/api/budgets", params={"month": 10, "year": 2026}, headers=auth).json()) == 1


def test_update_budget(client, auth):
    b = _create(client, auth).json()
    r = client.put(f"/api/budgets/{b['id']}", json={**BUDGET, "budget_amount": 650.25}, headers=auth)
    assert r.status_code == 200
    assert r.json()["budget_amount"] == 650.25


def test_duplicate_monthly_budget_rejected(client, auth):
    assert _create(client, auth).status_code == 201
    r = _create(client, auth, budget_amount=999)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "conflict"


def test_update_into_duplicate_rejected(client, auth):
    _create(client, auth)
    other = _create(client, auth, category="Rent").json()
    r = client.put(f"/api/budgets/{other['id']}", json=BUDGET, headers=auth)
    assert r.status_code == 409


def test_same_budget_allowed_for_different_users(client, auth, make_user):
    assert _create(client, auth).status_code == 201
    assert _create(client, make_user("bob@example.com")).status_code == 201


def test_invalid_budgets(client, auth):
    for override in ({"budget_amount": 0}, {"budget_amount": -1}, {"month": 13}, {"month": 0}, {"category": "Nope"}):
        assert _create(client, auth, **override).status_code == 422, override


def test_cannot_access_other_users_budget(client, auth, make_user):
    b = _create(client, auth).json()
    bob = make_user("bob@example.com")
    assert client.get(f"/api/budgets/{b['id']}", headers=bob).status_code == 404
    assert client.put(f"/api/budgets/{b['id']}", json=BUDGET, headers=bob).status_code == 404
    assert client.get("/api/budgets", headers=bob).json() == []


def test_budgets_require_auth(client):
    assert client.get("/api/budgets").status_code == 401


def test_delete_budget_and_isolation(client, auth, make_user):
    made = client.post("/api/budgets", headers=auth, json={"category": "Food", "month": 9, "year": 2026, "budget_amount": 500})
    bid = made.json()["id"]
    bob = make_user("bob-del@example.com")
    assert client.delete(f"/api/budgets/{bid}", headers=bob).status_code == 404       # not Bob's to delete
    assert client.delete(f"/api/budgets/{bid}", headers=auth).status_code == 204
    assert client.get(f"/api/budgets/{bid}", headers=auth).status_code == 404
    assert client.delete(f"/api/budgets/{bid}", headers=auth).status_code == 404

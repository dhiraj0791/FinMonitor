TXN = {
    "date": "2026-09-15",
    "description": "Grocery store",
    "amount": 42.50,
    "transaction_type": "expense",
    "category": "Food",
    "payment_method": "debit_card",
}


def _create(client, headers, **overrides):
    r = client.post("/api/transactions", json={**TXN, **overrides}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


def test_create_transaction(client, auth):
    t = _create(client, auth)
    assert t["amount"] == 42.5
    assert t["category"] == "Food"
    assert t["transaction_type"] == "expense"


def test_user_id_in_body_is_ignored(client, auth, make_user):
    other = make_user("bob@example.com")
    bob_id = client.get("/api/auth/me", headers=other).json()["id"]
    t = _create(client, auth, user_id=bob_id)
    assert t["user_id"] != bob_id


def test_get_and_filter_transactions(client, auth):
    _create(client, auth)
    _create(client, auth, date="2026-08-01", description="Monthly salary", amount=3000,
            transaction_type="income", category="Salary")
    _create(client, auth, date="2026-09-20", description="Bus pass", category="Transportation")

    all_ = client.get("/api/transactions", headers=auth).json()
    assert [t["date"] for t in all_] == ["2026-09-20", "2026-09-15", "2026-08-01"]  # newest first

    def q(params):
        return client.get("/api/transactions", params=params, headers=auth).json()

    assert len(q({"transaction_type": "income"})) == 1
    assert len(q({"category": "Food"})) == 1
    assert len(q({"start_date": "2026-09-01", "end_date": "2026-09-30"})) == 2
    assert len(q({"limit": 1})) == 1


def test_get_single_transaction(client, auth):
    t = _create(client, auth)
    r = client.get(f"/api/transactions/{t['id']}", headers=auth)
    assert r.status_code == 200
    assert r.json()["description"] == "Grocery store"


def test_update_transaction(client, auth):
    t = _create(client, auth)
    r = client.put(f"/api/transactions/{t['id']}", json={**TXN, "amount": 50, "category": "Shopping"}, headers=auth)
    assert r.status_code == 200
    assert r.json()["amount"] == 50
    assert r.json()["category"] == "Shopping"


def test_delete_transaction(client, auth):
    t = _create(client, auth)
    assert client.delete(f"/api/transactions/{t['id']}", headers=auth).status_code == 204
    assert client.get(f"/api/transactions/{t['id']}", headers=auth).status_code == 404


def test_invalid_transactions(client, auth):
    cases = [
        {"amount": 0},
        {"amount": -5},
        {"amount": 1.234},  # more than 2 decimal places
        {"transaction_type": "transfer"},
        {"category": "NotACategory"},
        {"date": "2026-02-30"},
        {"description": "   "},
    ]
    for override in cases:
        r = client.post("/api/transactions", json={**TXN, **override}, headers=auth)
        assert r.status_code == 422, override
        assert r.json()["error"]["code"] == "validation_error"


def test_requires_auth(client):
    assert client.get("/api/transactions").status_code == 401
    assert client.post("/api/transactions", json=TXN).status_code == 401


def test_cannot_access_other_users_transactions(client, auth, make_user):
    t = _create(client, auth)
    bob = make_user("bob@example.com")
    path = f"/api/transactions/{t['id']}"
    assert client.get(path, headers=bob).status_code == 404
    assert client.put(path, json=TXN, headers=bob).status_code == 404
    assert client.delete(path, headers=bob).status_code == 404
    assert client.get("/api/transactions", headers=bob).json() == []
    # Alice's row is untouched.
    assert client.get(path, headers=auth).json()["amount"] == 42.5


def test_list_pages_report_the_total_count(client, auth):
    for i in range(23):
        client.post("/api/transactions", headers=auth, json={"date": f"2026-09-{i + 1:02d}", "description": f"t{i}", "amount": 1,
                                                             "transaction_type": "expense", "category": "Food"})
    first = client.get("/api/transactions", headers=auth, params={"limit": 10, "offset": 0})
    last = client.get("/api/transactions", headers=auth, params={"limit": 10, "offset": 20})
    assert first.headers["X-Total-Count"] == "23" and len(first.json()) == 10 and len(last.json()) == 3
    assert client.get("/api/transactions", headers=auth, params={"category": "Rent"}).headers["X-Total-Count"] == "0"

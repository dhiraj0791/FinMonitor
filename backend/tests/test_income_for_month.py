def test_income_added_for_a_month_is_used_by_that_month_only(client, auth):
    post = lambda **kw: client.post("/api/transactions", headers=auth, json={  # noqa: E731
        "payment_method": None, "category": "Salary", "transaction_type": "income", **kw})
    assert post(date="2026-08-01", description="Monthly income", amount=60000).status_code == 201
    client.post("/api/transactions", headers=auth, json={"date": "2026-08-10", "description": "Food", "amount": 1000,
                                                         "transaction_type": "expense", "category": "Food"})
    aug = client.get("/api/analytics/overview", params={"month": 8, "year": 2026}, headers=auth).json()
    sep = client.get("/api/analytics/overview", params={"month": 9, "year": 2026}, headers=auth).json()
    assert (aug["income"], aug["expenses"], aug["savings"]) == (60000, 1000, 59000)
    assert sep["income"] == 0                       # other months are not affected

from test_owned_products import PASSWORD, browser, register


RECENT = "/events/recently-viewed"


def test_recent_views_are_distinct_ordered_and_limited(browser):
    owner = register(browser, "viewer")
    initial = browser.get(RECENT, params={"session_id": owner})
    assert initial.status_code == 200, initial.text
    assert initial.json() == []
    first, second, unrelated = [item["id"] for item in browser.get("/products", params={"limit": 3}).json()["items"]]

    for name, product_id in (
        ("product_viewed", first),
        ("product_viewed", second),
        ("product_viewed", first),
        ("primary_recommendation_viewed", unrelated),
        ("product_viewed", "removed-from-catalog"),
    ):
        event = browser.post("/events", json={"session_id": owner, "name": name, "product_id": product_id})
        assert event.status_code == 200, event.text
        if product_id == first:
            last_first_view = event.json()["createdAt"]

    items = browser.get(RECENT, params={"session_id": owner}).json()
    assert [item["product"]["id"] for item in items] == [first, second]
    assert items[0]["viewedAt"] == last_first_view
    limited = browser.get(RECENT, params={"session_id": owner, "limit": 1}).json()
    assert [item["product"]["id"] for item in limited] == [first]
    assert browser.get(RECENT, params={"session_id": owner, "limit": 0}).status_code == 422


def test_recent_views_are_private_and_survive_login(browser):
    assert browser.get(RECENT, params={"session_id": "unknown"}).status_code == 401
    owner = register(browser, "viewer")
    product = browser.get("/products", params={"limit": 1}).json()["items"][0]["id"]
    assert browser.post("/events", json={"session_id": owner, "name": "product_viewed", "product_id": product}).status_code == 200
    assert browser.post("/auth/logout").status_code == 204

    other = register(browser, "other")
    assert browser.get(RECENT, params={"session_id": owner}).status_code == 403
    assert browser.get(RECENT, params={"session_id": other}).json() == []

    assert browser.post("/auth/login", json={"username": "viewer", "password": PASSWORD}).status_code == 200
    [item] = browser.get(RECENT, params={"session_id": owner}).json()
    assert item["product"]["id"] == product

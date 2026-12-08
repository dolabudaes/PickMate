from datetime import datetime, timedelta, timezone

from test_owned_products import browser, register


def test_replenishment_suggestions_require_permission_and_distinct_purchase_dates(browser):
    owner = register(browser, "buyer")
    today = datetime.now(timezone.utc).date()
    for days in (90, 60, 30, 30):
        assert browser.post("/agent/assets", json={
            "session_id": owner, "name": "Paper filters", "model": "Size 2", "merchant": "Local shop",
            "purchased_on": (today - timedelta(days=days)).isoformat(),
        }).status_code == 201

    settings = "/agent/suggestion-settings"
    suggestions = "/agent/shopping-suggestions"
    assert browser.get(suggestions, params={"session_id": owner}).json() == []
    assert browser.patch(settings, json={"session_id": owner, "enabled": True}).json() == {"enabled": True}
    assert browser.get("/agent/asset-settings", params={"session_id": owner}).json() == {"use_owned_products": False}
    [suggestion] = browser.get(suggestions, params={"session_id": owner}).json()
    assert suggestion["product_name"] == "Paper filters"
    assert suggestion["purchase_count"] == 3
    assert suggestion["interval_days"] == 30
    assert suggestion["estimated_due_on"] == today.isoformat()

    assert browser.patch(settings, json={"session_id": owner, "enabled": False}).status_code == 200
    assert browser.get(suggestions, params={"session_id": owner}).json() == []
    assert browser.patch(settings, json={"session_id": owner, "enabled": True}).status_code == 200
    path = f"{suggestions}/{suggestion['id']}"
    assert browser.delete(path, params={"session_id": owner}).status_code == 204
    assert browser.get(suggestions, params={"session_id": owner}).json() == []

    other = register(browser, "someone-else")
    assert browser.delete(path, params={"session_id": other}).status_code == 404
    assert browser.get(suggestions, params={"session_id": owner}).status_code == 403


def test_suggestions_reject_irregular_intervals_and_do_not_match_merchants_by_name(browser):
    owner = register(browser, "buyer")
    today = datetime.now(timezone.utc).date()
    for name, shop, days in (
        ("One-off item", "Shop A", 131), ("One-off item", "Shop A", 59), ("One-off item", "Shop A", 30),
        ("Same name", "Shop A", 90), ("Same name", "Shop B", 60), ("Same name", "Shop C", 30),
    ):
        assert browser.post("/agent/assets", json={
            "session_id": owner, "name": name, "merchant": shop,
            "purchased_on": (today - timedelta(days=days)).isoformat(),
        }).status_code == 201
    assert browser.patch("/agent/suggestion-settings", json={"session_id": owner, "enabled": True}).status_code == 200
    assert browser.get("/agent/shopping-suggestions", params={"session_id": owner}).json() == []

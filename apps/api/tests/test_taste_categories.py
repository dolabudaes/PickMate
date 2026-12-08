import pytest

from app.services.taste_schema import TASTE_CATEGORIES

from test_production import browser, register


def test_user_can_manage_each_existing_taste_category(browser):
    account = register(browser, "taste_owner").json()["account"]
    owner = {"session_id": account["session_id"]}
    created = {}

    for category in TASTE_CATEGORIES:
        value = f"My {category} preference"
        saved = browser.post("/shopping/memories", json={**owner, "label": value, "category": category})
        assert saved.status_code == 200
        assert saved.json()["saved"] is True
        created[category] = saved.json()["id"]

    result = browser.get("/shopping/memories", params=owner).json()
    assert {item["category"]: item["id"] for item in result["items"]} == created
    assert all(item["user_confirmed"] for item in result["items"])

    budget = created["price_value"]
    updated = browser.patch(f"/my-taste/{budget}", json={**owner, "label": "Usually under $300", "category": "price_value", "priority": 82})
    assert updated.status_code == 200
    assert updated.json()["category"] == "price_value"
    assert updated.json()["label"] == "Usually under $300"
    assert updated.json()["priority"] == 82
    assert browser.get("/shopping/memories", params=owner).json()["items"][0]["id"] == budget
    moved = browser.patch(f"/my-taste/{budget}", json={**owner, "category": "general"}).json()
    assert moved["category"] == "general" and moved["label"] == "Usually under $300"

    browser.put("/shopping/memory", json={**owner, "enabled": False}).raise_for_status()
    saved = browser.post("/shopping/memories", json={**owner, "label": "Prefer Polk Audio", "category": "brand"}).json()
    assert saved["saved"] is True
    assert browser.get("/shopping/memories", params=owner).json()["memory_enabled"] is False
    assert browser.post("/shopping/memories", json={**owner, "label": "No category", "category": "invalid"}).status_code == 422

    browser.delete(f"/shopping/memories/{budget}", params=owner).raise_for_status()
    assert budget not in {item["id"] for item in browser.get("/shopping/memories", params=owner).json()["items"] if item["enabled"]}
    browser.post("/auth/logout").raise_for_status()
    another = register(browser, "taste_other").json()["account"]
    assert browser.get("/shopping/memories", params=owner).status_code == 403
    assert browser.get("/shopping/memories", params={"session_id": another["session_id"]}).json()["items"] == []


@pytest.mark.parametrize("decision", ["confirm", "dismiss"])
def test_picki_suggestion_requires_user_review(browser, decision):
    account = register(browser, "taste_review").json()["account"]
    owner = {"session_id": account["session_id"]}
    conversation = browser.post(f"/sessions/{account['session_id']}/conversations", json={"title": "Speaker shopping"})
    conversation.raise_for_status()
    for message in ["Find a soundbar under $300", "Find a cheaper option", "Show me something cheaper"]:
        browser.post("/picki/turn", json={**owner, "conversation_id": conversation.json()["id"], "message": message}).raise_for_status()

    items = browser.get("/shopping/memories", params=owner).json()["items"]
    suggestion = next(item for item in items if item["source_type"] == "inferred")
    assert suggestion["category"] == "price_value"
    assert suggestion["user_confirmed"] is False
    confirmed = decision == "confirm"
    result = browser.patch(f"/my-taste/{suggestion['id']}", json={
        **owner, "status": "active" if confirmed else "dismissed", "user_confirmed": confirmed,
    })
    assert result.json()["user_confirmed"] is confirmed
    after = browser.get("/shopping/memories", params=owner).json()["items"]
    assert any(item["id"] == suggestion["id"] for item in after) is confirmed

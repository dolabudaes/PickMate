import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import create_app


@pytest.fixture
def browser(monkeypatch, tmp_path):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "assets.db")
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("PICKMATE_PUBLIC_ORIGIN", "https://pickmate.test")
    monkeypatch.setenv("PICKMATE_REGISTRATION_OPEN", "true")
    with TestClient(create_app(), base_url="https://pickmate.test", headers={"Origin": "https://pickmate.test"}) as client:
        yield client


PASSWORD = "a long test password"


def register(browser, username):
    response = browser.post("/auth/register", json={"username": username, "password": PASSWORD})
    assert response.status_code == 201, response.text
    return response.json()["account"]["session_id"]


def test_assets_survive_login_and_block_cross_account_access(browser):
    assert browser.get("/agent/assets", params={"session_id": "unknown"}).status_code == 401
    alice = register(browser, "alice")
    payload = {"name": "Living room TV", "model": "C4", "purchased_on": "2026-09-11", "currency": "usd", "amount_minor": 23900}
    created = browser.post("/agent/assets", json={"session_id": alice, **payload})
    assert created.status_code == 201, created.text
    asset = created.json()
    assert asset["currency"] == "USD"
    assert asset["amount_minor"] == 23900
    path = f"/agent/assets/{asset['id']}"
    response = browser.patch(path, json={"session_id": alice, "merchant": "Local shop"})
    assert response.json()["purchased_on"] == "2026-09-11"
    assert response.json()["merchant"] == "Local shop"

    assert browser.post("/auth/logout").status_code == 204
    bob = register(browser, "bob")
    assert browser.get("/agent/assets", params={"session_id": bob}).json() == []
    assert browser.get(path, params={"session_id": bob}).status_code == 404
    assert browser.patch(path, json={"session_id": bob, "name": "Stolen"}).status_code == 404
    assert browser.delete(path, params={"session_id": bob}).status_code == 404
    assert browser.get(path, params={"session_id": alice}).status_code == 403
    assert browser.patch("/agent/asset-settings", json={"session_id": alice, "use_owned_products": True}).status_code == 403

    assert browser.post("/auth/login", json={"username": "alice", "password": PASSWORD}).status_code == 200
    assert browser.get(path, params={"session_id": alice}).json()["name"] == payload["name"]
    assert browser.delete(path, params={"session_id": alice}).status_code == 204
    assert browser.get("/agent/assets", params={"session_id": alice}).json() == []


def test_owned_context_requires_opt_in_and_excludes_purchase_details(browser):
    from app.owned_products import owned_context

    session_id = register(browser, "alice")
    inputs = {
        "session_id": session_id,
        "name": "Living room TV",
        "model": "C4",
        "related_gear": ["HDMI eARC soundbar"],
        "notes": "My private note",
        "order_url": "https://shop.example/orders/private",
        "amount_minor": 23900,
        "currency": "USD",
    }
    assert browser.post("/agent/assets", json=inputs).status_code == 201
    assert browser.get("/agent/asset-settings", params={"session_id": session_id}).json() == {"use_owned_products": False}
    assert owned_context(session_id) == []

    assert browser.patch("/agent/asset-settings", json={"session_id": session_id, "use_owned_products": True}).json() == {"use_owned_products": True}
    assert owned_context(session_id) == [{"name": "Living room TV", "model": "C4", "related_gear": ["HDMI eARC soundbar"]}]
    assert owned_context("another-session") == []
    assert browser.patch("/agent/asset-settings", json={"session_id": session_id, "use_owned_products": False}).json() == {"use_owned_products": False}
    assert owned_context(session_id) == []
    assert len(browser.get("/agent/assets", params={"session_id": session_id}).json()) == 1


@pytest.mark.parametrize("invalid", [
    {"image_url": "https://tracker.example/my-device.jpg"},
    {"image_url": "https://m.media-amazon.com@tracker.example/images/I/test.jpg"},
    {"image_url": "https://m.media-amazon.com/images/I/device.jpg?identifier=private"},
    {"image_url": "/media/product/unknown"},
    {"order_url": "javascript:alert(1)"},
    {"product_url": "https://any.example\\@www.amazon.com/path"},
    {"amount_minor": 80},
    {"currency": "USD"},
    {"return_by": "2026-02-30"},
])
def test_rejects_unsafe_links_and_invalid_purchase_metadata(browser, invalid):
    session_id = register(browser, "alice")
    response = browser.post("/agent/assets", json={"session_id": session_id, "name": "TV", **invalid})
    assert response.status_code == 422, response.text

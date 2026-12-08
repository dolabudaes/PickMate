from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app import db, task_store, task_worker
from app.main import create_app


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "planner.db")
    db.init_db()
    with TestClient(create_app()) as client:
        yield client


def create(client, owner="alice", **values):
    response = client.post("/shopping-plans", json={
        "session_id": owner,
        "name": "Home theater",
        "currency": " usd ",
        "budget_minor": 60000,
        **values,
    })
    assert response.status_code == 201, response.text
    return response.json()


def test_plan_lifecycle_scopes_validation_and_catalog(client):
    plan = create(client, items=[{"name": "Receiver", "budget_minor": 25000}])
    assert plan["currency"] == "USD"
    path = f"/shopping-plans/{plan['id']}"
    assert client.get(path, params={"session_id": "bob"}).status_code == 404
    assert client.get("/shopping-plans", params={"session_id": "bob"}).json() == []
    assert client.patch(path, json={"session_id": "alice", "deadline": "2026-02-30"}).status_code == 422
    assert client.patch(path, json={"session_id": "alice", "currency": "EUR"}).status_code == 422
    assert client.post(f"{path}/items", json={"session_id": "alice", "name": "Fake", "candidate_ids": ["unknown"]}).status_code == 422
    added = client.post(f"{path}/items", json={"session_id": "alice", "name": "Speakers", "candidate_ids": ["B01N75TWSA"]})
    assert added.status_code == 201
    plan = added.json()
    first, second = [item["id"] for item in plan["items"]]
    assert plan["items"][1]["candidates"][0]["name"]
    assert client.patch(f"{path}/order", json={"session_id": "alice", "item_ids": [first]}).status_code == 409
    after = client.patch(f"{path}/order", json={"session_id": "alice", "item_ids": [second, first]}).json()
    assert [item["id"] for item in after["items"]] == [second, first]
    complete = client.patch(f"{path}/items/{second}", json={"session_id": "alice", "purchased": True})
    assert complete.json()["completed_count"] == 1
    assert complete.json()["items"][0]["purchased_at"]
    assert client.delete(f"{path}/items/{first}", params={"session_id": "alice"}).json()["item_count"] == 1
    assert client.delete(path, params={"session_id": "alice"}).status_code == 204
    activity = client.get("/shopping-plans/activity", params={"session_id": "alice"}).json()
    assert activity[0]["kind"] == "plan_deleted"
    assert not activity[0]["can_open"]
    assert "item_purchased" in [event["kind"] for event in activity]
    assert client.get("/shopping-plans/activity", params={"session_id": "bob"}).json() == []


def test_item_delegates_to_existing_task_store_idempotently(client):
    deadline = (datetime.now(timezone.utc) + timedelta(days=5)).date().isoformat()
    plan = create(client, deadline=deadline, items=[{
        "name": "Bookshelf speakers", "budget_minor": 25000, "candidate_ids": ["B01N75TWSA"],
    }])
    item_id = plan["items"][0]["id"]
    path = f"/shopping-plans/{plan['id']}/items/{item_id}/delegate"
    body = {"session_id": "alice", "kind": "price_tracking", "product_id": "B01N75TWSA"}
    assert client.post(path, json={**body, "session_id": "bob"}).status_code == 404
    response = client.post(path, json=body)
    assert response.status_code == 201, response.text
    task = response.json()["task"]
    assert client.post(path, json=body).json()["task"]["id"] == task["id"]
    assert task_store.task_detail("alice", task["id"])["task"]["target_price_minor"] == 25000
    need = client.post(path, json={"session_id": "alice", "kind": "need_watch", "timezone": "America/Los_Angeles"})
    assert need.status_code == 201, need.text
    assert need.json()["task"]["query"] == "Bookshelf speakers"
    assert len(need.json()["plan"]["items"][0]["tasks"]) == 2
    task_store.delete_task("alice", task["id"])
    refreshed = client.get(f"/shopping-plans/{plan['id']}", params={"session_id": "alice"}).json()
    assert len(refreshed["items"][0]["tasks"]) == 1
    assert task_worker.run_once()
    detail = task_store.task_detail("alice", need.json()["task"]["id"])
    assert detail["runs"][0]["status"] == "succeeded"
    assert detail["runs"][0]["result"]["match_count"] > 0
    assert "catalog snapshot" in detail["runs"][0]["result"]["source"]


def test_explicit_goal_draft_is_editable_and_does_not_save(client, monkeypatch):
    monkeypatch.setenv("PICKI_AGENT_MODE", "deterministic")
    response = client.post("/shopping-plans/draft", json={
        "session_id": "alice", "goal": "Home theater: soundbar ($250), HDMI cable, wall mounts. Total budget $500 by 2027-01-05",
    })
    assert response.status_code == 200, response.text
    draft = response.json()
    assert draft["name"] == "Home theater"
    assert draft["deadline"] == "2027-01-05"
    assert draft["budget_minor"] == 50000
    assert draft["items"][0]["name"] == "soundbar"
    assert draft["items"][0]["budget_minor"] == 25000
    assert client.get("/shopping-plans", params={"session_id": "alice"}).json() == []
    assert create(client, **draft)["item_count"] == 3


def test_chat_draft_reopens_with_real_candidate_references(client, monkeypatch):
    monkeypatch.setenv("PICKI_AGENT_MODE", "deterministic")
    conversation = client.post("/sessions/alice/conversations", json={"title": "Shopping"}).raise_for_status().json()
    products = ["B01N75TWSA", "B000001OM5"]
    turn = client.post("/picki/turn", json={
        "session_id": "alice", "conversation_id": conversation["id"],
        "message": "Make a shopping plan for these products. Budget $1,000.", "product_ids": products,
    }).raise_for_status().json()
    delegation = turn["agent_delegation"]
    assert delegation["status"] == "plan_draft"
    draft = delegation["plan_draft"]
    assert draft["budget_minor"] == 100000
    assert [item["candidate_ids"][0] for item in draft["items"]] == products
    restored = client.get(f"/sessions/alice/conversations/{conversation['id']}").raise_for_status().json()
    assert restored["state"]["messages"][-1]["planDraft"] == draft
    assert client.get("/shopping-plans", params={"session_id": "alice"}).json() == []
    assert task_store.list_tasks("alice") == []
    assert create(client, **draft)["item_count"] == 2


def test_native_accounts_isolate_plans_and_keep_them_after_login(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "planner-production.db")
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("PICKMATE_PUBLIC_ORIGIN", "https://pickmate.test")
    monkeypatch.setenv("PICKMATE_REGISTRATION_OPEN", "true")
    password = "a long test password"
    with TestClient(create_app(), base_url="https://pickmate.test", headers={"X-PickMate-Client": "native"}) as phone:
        def authorize(path, username):
            account = phone.post(path, json={"username": username, "password": password}).raise_for_status().json()
            phone.headers["Authorization"] = f"Bearer {account['access_token']}"
            return account["account"]["session_id"]

        alice = authorize("/auth/register", "alice-planner")
        plan = create(phone, owner=alice)
        assert phone.post("/auth/logout").status_code == 204
        bob = authorize("/auth/register", "bob-planner")
        path = f"/shopping-plans/{plan['id']}"
        assert phone.get(path, params={"session_id": bob}).status_code == 404
        assert phone.patch(path, json={"session_id": alice, "name": "Unauthorized"}).status_code == 403
        assert phone.get("/shopping-plans/activity", params={"session_id": bob}).json() == []
        assert authorize("/auth/login", "alice-planner") == alice
        assert phone.get(path, params={"session_id": alice}).raise_for_status().json()["name"] == "Home theater"

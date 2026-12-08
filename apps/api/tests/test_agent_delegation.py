from contextlib import closing
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import create_app
from app.offer_provider import Offer
from app.task_worker import run_once


PRODUCT_ID = "B07GVWH35S"
DEMO_SPEAKERS = ["B0B16HQ7NW", "B099WZ27SP", "B073W1R4XQ"]


def test_reminder_retry_is_idempotent_and_new_send_keeps_distinct_task(signed_in):
    client, owner = signed_in
    base = f"/sessions/{owner}/conversations"
    conversation = client.post(base, json={}).raise_for_status().json()["id"]
    message = "下周五提醒我决定买哪一个。"
    payload = {"session_id": owner, "conversation_id": conversation, "message": message, "time_zone": "Asia/Shanghai"}

    def send(request_id):
        return client.post("/picki/turn", json={**payload, "request_id": request_id}).raise_for_status().json()["agent_delegation"]["task"]

    first = send("delivery-existing")
    assert first["title"] == "Choose a speaker"
    assert send("delivery-existing")["id"] == first["id"]
    assert send("delivery-deliberate")["id"] != first["id"]
    state = client.get(f"{base}/{conversation}").raise_for_status().json()["state"]
    assert [entry["text"] for entry in state["messages"] if entry["from"] == "you"] == [message, message]


def test_negative_review_request_runs_against_archive_and_counted_evidence(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    response = client.post("/picki/turn", json={"session_id": owner, "conversation_id": conversation,
        "product_ids": DEMO_SPEAKERS[:1],
        "message": "Check the negative reviews of this speaker and tell me its most common problems."}).raise_for_status().json()
    task = response["agent_delegation"]["task"]
    assert task["kind"] == "product_research"
    assert run_once()
    detail = client.get(f"/agent/tasks/{task['id']}", params={"session_id": owner}).raise_for_status().json()
    assert detail["task"]["status"] == "completed"
    result = detail["runs"][0]["result"]
    assert result["negative_review_count"] > 0
    assert result["negative_themes"] and result["positive_themes"]
    for theme in result["negative_themes"]:
        assert 0 < len(theme["excerpts"]) <= theme["review_count"] <= result["negative_review_count"]
        for quote in theme["excerpts"]:
            original = db.product_one("SELECT product_id,text,rating FROM reviews WHERE review_id=?", (quote["id"],))
            assert original["product_id"] == DEMO_SPEAKERS[0] and original["rating"] <= 3
            assert quote["content"] in " ".join(original["text"].split())


def test_compare_priorities_choose_cost_and_report_archived_sound_evidence(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    response = client.post("/picki/turn", json={"session_id": owner, "conversation_id": conversation,
        "product_ids": DEMO_SPEAKERS,
        "message": "Compare these three speakers. I care most about sound quality and price."}).raise_for_status().json()
    structured = response["structured_response"]
    comparison = structured["comparison_data"]
    assert [column["product_id"] for column in comparison["columns"]] == DEMO_SPEAKERS
    assert {"Catalog price", "Sound feedback in archived reviews"} <= {row["label"] for row in comparison["rows"]}
    assert any("sound quality" in section["title"].lower() for section in structured["detail_sections"])
    chat = client.get(f"/sessions/{owner}/conversations/{conversation}").raise_for_status().json()["state"]
    assert chat["messages"][-2]["productIds"] == DEMO_SPEAKERS
    assert chat["messages"][-1]["structured"]["comparison_data"]["saved_comparison_id"] == comparison["saved_comparison_id"]


def test_explicit_memory_preserves_form_and_a_separate_optional_budget(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    fields = {"session_id": owner, "conversation_id": conversation}
    response = client.post("/picki/turn", json={**fields,
        "message": "Remember that I prefer compact speakers and usually spend less than $200."}).raise_for_status().json()
    assert response["agent_delegation"]["status"] == "saved"
    memories = client.get("/my-taste", params={"session_id": owner}).raise_for_status().json()["items"]
    assert {(item["facet"], item["value"]) for item in memories} >= {("style", "compact"), ("budget", "200")}
    edited = client.post("/picki/turn", json={**fields,
        "message": "Change my preference Usually under $200 to Usually under $175."}).raise_for_status().json()
    assert edited["agent_delegation"]["status"] == "updated"
    assert edited["agent_delegation"]["memory_updated"] is True
    saved = client.get("/my-taste", params={"session_id": owner}).raise_for_status().json()["items"]
    assert {(item["facet"], item["value"]) for item in saved} >= {("style", "compact"), ("budget", "175")}


def test_home_audio_compound_has_plan_comparison_and_related_watch_and_reminder(signed_in, monkeypatch):
    monkeypatch.setenv("PICKMATE_OFFER_MODE", "simulated")
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    fields = {"session_id": owner, "conversation_id": conversation, "time_zone": "Asia/Shanghai",
        "message": "Help me plan a home audio setup under $500, compare the best options, watch their prices, and remind me next Friday."}
    reply = client.post("/picki/turn", json=fields).raise_for_status().json()["agent_delegation"]
    assert reply["status"] == "created"
    assert reply["plan_id"] and reply["comparison_id"]
    watch, reminder = reply["tasks"]
    assert watch["kind"] == "price_tracking" and len(watch["product_ids"]) >= 2 and watch["threshold_percent"] == 5
    assert reminder["related_task_ids"] == [watch["id"]]
    plan = client.get(f"/shopping-plans/{reply['plan_id']}", params={"session_id": owner}).raise_for_status().json()
    assert plan["budget_minor"] == 50000
    assert any(watch["id"] in [task["id"] for task in item["tasks"]] for item in plan["items"])
    repeated = client.post("/picki/turn", json=fields).raise_for_status().json()["agent_delegation"]
    assert repeated["plan_id"] == reply["plan_id"]
    assert repeated["comparison_id"] == reply["comparison_id"]
    assert [task["id"] for task in repeated["tasks"]] == [watch["id"], reminder["id"]]


def test_saved_comparison_keeps_its_chat_reference(signed_in):
    client, session = signed_in
    fields = {"session_id": session, "product_ids": ["B0BGNG1294", PRODUCT_ID]}
    conversation = client.post(f"/sessions/{session}/conversations", json={}).raise_for_status().json()["id"]
    saved = client.post("/shopping/comparisons", json={**fields, "conversation_id": conversation}).raise_for_status().json()
    assert saved["conversation_id"] == conversation
    assert client.post("/shopping/comparisons", json={**fields, "conversation_id": "other-conversation"}).status_code == 404


@pytest.fixture
def signed_in(monkeypatch, tmp_path):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "workspace.sqlite3")
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("PICKMATE_PUBLIC_ORIGIN", "https://pickmate.test")
    monkeypatch.setenv("PICKMATE_REGISTRATION_OPEN", "true")
    monkeypatch.setenv("PICKI_AGENT_MODE", "deterministic")
    with TestClient(create_app(), base_url="https://pickmate.test", headers={"Origin": "https://pickmate.test"}) as client:
        result = client.post("/auth/register", json={"username": "shopper", "password": "a reliable test password"})
        assert result.status_code == 201
        yield client, result.json()["account"]["session_id"]


def test_chat_delegation_uses_focused_product_and_keeps_a_persistent_task(signed_in):
    client, session_id = signed_in
    conversation = client.post(f"/sessions/{session_id}/conversations", json={"title": "TV setup"}).json()["id"]
    turn = client.post("/picki/turn", json={
        "session_id": session_id, "conversation_id": conversation,
        "product_id": PRODUCT_ID, "message": "Track this item and let me know when it drops below $15.50",
    })
    assert turn.status_code == 200
    delegation = turn.json()["agent_delegation"]
    assert delegation["status"] == "created"
    assert delegation["task"]["target_price_minor"] == 1550
    assert delegation["task"]["product_id"] == PRODUCT_ID

    task_id = delegation["task"]["id"]
    home = client.get("/agent/home", params={"session_id": session_id}).json()
    assert any(task["id"] == task_id for task in home["tasks"])
    assert client.get(f"/agent/tasks/{task_id}", params={"session_id": session_id}).status_code == 200

    with closing(db.db()) as connection:
        messages = connection.execute("SELECT state_json FROM picki_conversations WHERE id=?", (conversation,)).fetchone()
    assert task_id in messages["state_json"]


def test_partial_task_can_be_completed_in_the_next_chat_turn(signed_in):
    client, session_id = signed_in
    conversation = client.post(f"/sessions/{session_id}/conversations", json={}).json()["id"]
    fields = {"session_id": session_id, "conversation_id": conversation}
    first = client.post("/picki/turn", json={
        **fields, "product_id": PRODUCT_ID, "message": "帮我追踪这款商品的价格",
    }).json()
    assert first["agent_delegation"]["status"] == "clarification"
    second = client.post("/picki/turn", json={**fields, "message": "低于 12 美元"}).json()
    assert second["agent_delegation"]["task"]["target_price_minor"] == 1200
    assert second["agent_delegation"]["task"]["product_id"] == PRODUCT_ID


def test_supported_listing_can_be_saved_without_a_network_request(signed_in):
    client, session_id = signed_in
    result = client.post("/agent/delegate", json={
        "session_id": session_id, "message": f"Save https://www.amazon.com/dp/{PRODUCT_ID}?tag=remove-me",
    })
    assert result.status_code == 200
    assert result.json()["product"]["id"] == PRODUCT_ID
    assert result.json()["status"] == "saved"
    saves = client.get("/shopping/saves", params={"session_id": session_id}).json()
    assert [row["product_id"] for row in saves] == [PRODUCT_ID]
    cart = client.get("/shopping/cart", params={"session_id": session_id}).json()
    assert [row["product_id"] for row in cart] == [PRODUCT_ID]


def test_existing_shopping_question_is_not_turned_into_a_background_task(signed_in):
    client, session_id = signed_in
    conversation = client.post(f"/sessions/{session_id}/conversations", json={}).json()["id"]
    result = client.post("/picki/turn", json={
        "session_id": session_id, "conversation_id": conversation,
        "message": "I watch movies with my monitor every week. Recommend a soundbar under $300",
    })
    assert result.status_code == 200
    assert "agent_delegation" not in result.json()
    assert client.get("/agent/tasks", params={"session_id": session_id}).json() == []


def test_selected_price_tool_uses_the_message_as_a_threshold_and_keeps_the_original_text(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    groups = [PRODUCT_ID, "B01N75TWSA"]
    message = "Below $25"
    result = client.post("/picki/turn", json={
        "session_id": owner, "conversation_id": conversation,
        "tool": "price", "message": message, "product_ids": groups,
    }).raise_for_status().json()["agent_delegation"]
    assert result["task"]["product_ids"] == groups
    assert result["task"]["target_price_minor"] == 2500
    with closing(db.db()) as connection:
        row = connection.execute("SELECT state_json FROM picki_conversations WHERE id=?", (conversation,)).fetchone()
    assert db.decode_json(row["state_json"], {})["messages"][-2]["text"] == message


@pytest.mark.parametrize(("tool", "message"), [("price", " "), ("unsupported", "$25")])
def test_chat_rejects_empty_or_unknown_composer_tools(signed_in, tool, message):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    result = client.post("/picki/turn", json={
        "session_id": owner, "conversation_id": conversation, "tool": tool, "message": message,
    })
    assert result.status_code == 422
    assert client.get("/agent/tasks", params={"session_id": owner}).json() == []


@pytest.mark.parametrize("message", ["Watch the three products in my cart", "帮我关注购物车里这三件商品的价格。"])
def test_natural_cart_watch_clarifies_target_then_tracks_the_exact_cart_batch(signed_in, message):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    body = {"session_id": owner, "conversation_id": conversation}
    cart_products = [PRODUCT_ID, "B01N75TWSA", "B000001OM5"]
    for product_id in cart_products:
        client.post("/shopping/cart", json={"session_id": owner, "product_id": product_id}).raise_for_status()
    reply = client.post("/picki/turn", json={**body, "message": message}).raise_for_status().json()["agent_delegation"]
    assert reply["status"] == "clarification" and "percentage drop" in reply["message"]
    task = client.post("/picki/turn", json={**body, "message": "Below $150"}).raise_for_status().json()["agent_delegation"]["task"]
    assert set(task["product_ids"]) == set(cart_products)
    assert task["target_price_minor"] == 15000


@pytest.mark.parametrize(("message", "local_hour"), [
    ("帮我盯着购物车里的三款音响，低于 200 美元告诉我，下周五提醒我决定买哪一个。", 9),
    ("Watch the three speakers in my cart below $200, and next Friday at 6 PM remind me to pick one.", 18),
    ("Next Friday at 6 PM remind me to pick one, and watch the three speakers in my cart below $200.", 18),
])
def test_compound_price_watch_and_local_reminder_share_stable_links(signed_in, message, local_hour):
    client, owner = signed_in
    product_ids = ["B01LXDZ8WB", "B0BMF81XH2", "B0C5SV6LVK"]
    for product_id in product_ids:
        client.post("/shopping/cart", json={"session_id": owner, "product_id": product_id}).raise_for_status()
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    request = {"session_id": owner, "conversation_id": conversation, "time_zone": "America/New_York", "message": message}
    first = client.post("/picki/turn", json=request).raise_for_status().json()["agent_delegation"]
    watch, reminder = first["tasks"]
    assert first["task"] == watch
    assert watch["kind"] == "price_tracking" and set(watch["product_ids"]) == set(product_ids)
    assert watch["target_price_minor"] == 20000 and watch["current_price_minor"] is None
    assert reminder["kind"] == "reminder" and reminder["timezone"] == "America/New_York"
    at = datetime.fromisoformat(reminder["due_at"]).astimezone(ZoneInfo("America/New_York"))
    today = datetime.now(ZoneInfo("America/New_York")).date()
    assert at.date() == today + timedelta(days=11 - today.weekday())
    assert (at.hour, at.minute) == (local_hour, 0)
    assert watch["related_task_ids"] == [reminder["id"]] and reminder["related_task_ids"] == [watch["id"]]
    assert {task["conversation_id"] for task in first["tasks"]} == {conversation}
    repeated = client.post("/picki/turn", json=request).raise_for_status().json()["agent_delegation"]
    assert [task["id"] for task in repeated["tasks"]] == [watch["id"], reminder["id"]]
    assert len(client.get("/agent/tasks", params={"session_id": owner}).json()) == 2


@pytest.mark.parametrize("message", [
    "帮我监控这三款音响，任意一款低于 200 美元就告诉我，并在下周提醒我决定买哪一个。",
    "帮我关注购物车里的三个音响，低于 200 美元就告诉我，下周再提醒我决定买哪一个。",
])
def test_chinese_linked_watch_has_simulated_history_and_bare_next_week_default(signed_in, monkeypatch, message):
    monkeypatch.setenv("PICKMATE_OFFER_MODE", "simulated")
    monkeypatch.setenv("PICKMATE_SIM_MARKET_SCENARIOS", "B0B16HQ7NW=steady,B099WZ27SP=steady,B073W1R4XQ=steady")
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    zone = ZoneInfo("Asia/Shanghai")
    product_ids = ["B0B16HQ7NW", "B099WZ27SP", "B073W1R4XQ"]
    for product_id in product_ids:
        client.post("/shopping/cart", json={"session_id": owner, "product_id": product_id}).raise_for_status()
    response = client.post("/picki/turn", json={
        "session_id": owner, "conversation_id": conversation, "time_zone": zone.key,
        "product_ids": product_ids, "message": message,
    }).raise_for_status().json()["agent_delegation"]
    assert response["status"] == "created"
    watch, reminder = response["tasks"]
    assert watch["quote_mode"] == "simulated" and watch["current_price_minor"] is not None
    at = datetime.fromisoformat(reminder["due_at"]).astimezone(zone)
    today = datetime.now(zone).date()
    assert (at.date(), at.hour, at.minute) == (today + timedelta(days=7 - today.weekday()), 9, 0)
    assert reminder["related_task_ids"] == [watch["id"]]
    detail = client.get(f"/agent/tasks/{watch['id']}", params={"session_id": owner}).raise_for_status().json()
    assert len(detail["observations"]) == 24
    assert {row["source"] for row in detail["observations"]} == {"simulated_market"}


@pytest.mark.parametrize("tool", [None, "price"])
@pytest.mark.parametrize(("message", "delay"), [
    ("Watch these three products if any falls below $200 and remind me tomorrow to decide", "Delay the reminder two days"),
    ("帮我监控这三款商品，任意一款低于 200 美元就告诉我，并在明天提醒我决定买哪一个。", "把提醒时间延后两天。"),
])
def test_referenced_products_keep_a_linked_watch_and_reminder_through_a_day_offset(signed_in, tool, message, delay):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    other_chat = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    fields = {"session_id": owner, "conversation_id": conversation, "time_zone": "Asia/Shanghai"}
    product_ids = ["B01LXDZ8WB", "B0BMF81XH2", "B0C5SV6LVK"]
    other = client.post("/picki/turn", json={**fields, "conversation_id": other_chat,
                        "message": "Remind me tomorrow to buy batteries"}).raise_for_status().json()["agent_delegation"]["task"]
    response = client.post("/picki/turn", json={**fields, "product_ids": product_ids, "tool": tool, "message": message}).raise_for_status()
    result = response.json()["agent_delegation"]
    assert result["status"] == "created"
    watch, reminder = result["tasks"]
    assert watch["product_ids"] == product_ids and watch["target_price_minor"] == 20000
    assert reminder["related_task_ids"] == [watch["id"]]
    at = datetime.fromisoformat(reminder["due_at"]).astimezone(ZoneInfo("Asia/Shanghai"))
    assert at.date() == datetime.now(ZoneInfo("Asia/Shanghai")).date() + timedelta(days=1)
    changed = client.post("/picki/turn", json={**fields, "message": delay}).raise_for_status().json()["agent_delegation"]
    assert changed["status"] == "updated" and changed["task"]["id"] == reminder["id"]
    assert datetime.fromisoformat(changed["task"]["snoozed_until"]) == at + timedelta(days=2)
    tasks = {task["id"]: task for task in client.get("/agent/tasks", params={"session_id": owner}).raise_for_status().json()}
    assert tasks[other["id"]]["snoozed_until"] == other["snoozed_until"]
    assert tasks[watch["id"]]["related_task_ids"] == [reminder["id"]]
    assert "model;dur=0" in response.headers["server-timing"]


def test_linked_tasks_can_be_managed_without_mutating_an_ambiguous_watch(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    fields = {"session_id": owner, "conversation_id": conversation, "time_zone": "Asia/Shanghai"}
    ids = [PRODUCT_ID, "B01N75TWSA", "B000001OM5"]

    def message(text, **extra):
        return client.post("/picki/turn", json={**fields, "message": text, **extra}).raise_for_status().json()["agent_delegation"]

    result = message("Watch these products below $200 and remind me next Friday to choose one", product_ids=ids)
    watch, reminder = result["tasks"]
    assert message("把目标价改成 180 美元。 ")["task"]["target_price_minor"] == 18000
    lowered = message("第二个不用关注了。")
    assert lowered["task"]["id"] == watch["id"]
    assert lowered["task"]["product_ids"] == [ids[0], ids[2]]
    assert message("第二个不用关注了。")["task"]["product_ids"] == [ids[0], ids[2]]
    postponed = message("把提醒推迟到下周。")
    assert postponed["task"]["id"] == reminder["id"]
    assert datetime.fromisoformat(postponed["task"]["snoozed_until"]) == datetime.fromisoformat(reminder["due_at"]) + timedelta(days=7)
    recent = message("看看你最近帮我做了什么。")
    assert recent["status"] == "updated"
    assert "no execution" in recent["message"].lower()


def test_compound_request_asks_for_missing_time_zone_before_creating_any_task(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    fields = {"session_id": owner, "conversation_id": conversation}
    ids = [PRODUCT_ID, "B01N75TWSA"]
    request = {**fields, "message": "Track these items below $50 and remind me next Friday to choose one", "product_ids": ids}
    result = client.post("/picki/turn", json=request).raise_for_status().json()["agent_delegation"]
    assert result["status"] == "clarification" and "time zone" in result["message"].lower()
    assert client.get("/agent/tasks", params={"session_id": owner}).json() == []
    confirmed = client.post("/picki/turn", json={**fields, "message": "America/New_York"}).raise_for_status().json()["agent_delegation"]
    assert [task["kind"] for task in confirmed["tasks"]] == ["price_tracking", "reminder"]


def test_chat_identifies_new_watches_as_simulated_when_configured(signed_in, monkeypatch):
    client, owner = signed_in
    monkeypatch.setenv("PICKMATE_OFFER_MODE", "simulated")
    monkeypatch.setenv("PICKMATE_SIM_MARKET_SCENARIOS", "B0B16HQ7NW=steady")
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    fields = {"session_id": owner, "conversation_id": conversation, "tool": "price", "time_zone": "Asia/Shanghai",
              "product_ids": ["B0B16HQ7NW"]}
    combined = client.post("/picki/turn", json={**fields,
                           "message": "Watch this below $200 and remind me tomorrow to decide"}).raise_for_status().json()
    assert "I recorded the first simulated quote" in combined["message"]
    single = client.post("/picki/turn", json={**fields, "message": "Below $180"}).raise_for_status().json()
    assert "simulated market" in single["message"]


def test_compound_request_writes_neither_task_if_scheduling_capacity_is_exhausted(signed_in, monkeypatch):
    from app import task_store

    monkeypatch.setattr(task_store, "MAX_SCHEDULED_TASKS", 1)
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    reply = client.post("/picki/turn", json={
        "session_id": owner, "conversation_id": conversation, "time_zone": "Asia/Shanghai",
        "product_ids": [PRODUCT_ID], "message": "Track this product below $40 and remind me next Friday to decide",
    }).raise_for_status().json()["agent_delegation"]
    assert reply["status"] == "clarification" and "more than" in reply["message"]
    assert client.get("/agent/tasks", params={"session_id": owner}).json() == []


def test_pause_speaker_watches_uses_catalog_scope_and_keeps_other_tasks(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    speakers = ["B0BMF81XH2", "B01LXDZ8WB"]
    for identity in [*speakers, PRODUCT_ID]:
        client.post("/agent/tasks", json={"session_id": owner, "kind": "price_tracking", "product_id": identity}).raise_for_status()
    result = client.post("/picki/turn", json={
        "session_id": owner, "conversation_id": conversation, "message": "暂停所有音响的价格监控。",
    }).raise_for_status().json()["agent_delegation"]
    assert {task["product_id"] for task in result["tasks"]} == set(speakers)
    current = client.get("/agent/tasks", params={"session_id": owner}).raise_for_status().json()
    assert next(task for task in current if task["product_id"] == PRODUCT_ID)["status"] == "active"
    assert all(task["status"] == "paused" for task in current if task["product_id"] in speakers)


def test_reminder_tool_accepts_local_schedule_after_preserving_the_subject(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    fields = {"session_id": owner, "conversation_id": conversation, "time_zone": "Asia/Shanghai", "tool": "reminders"}
    draft = client.post("/picki/turn", json={**fields, "message": "Buy printer paper"}).raise_for_status().json()["agent_delegation"]
    assert draft["status"] == "clarification"
    confirmed = client.post("/picki/turn", json={**fields, "message": "Next Friday at 6 PM"}).raise_for_status().json()["agent_delegation"]
    assert confirmed["status"] == "created"
    task = confirmed["task"]
    assert task["title"] == "Buy printer paper" and task["timezone"] == "Asia/Shanghai"
    assert datetime.fromisoformat(task["due_at"]).astimezone(ZoneInfo("Asia/Shanghai")).hour == 18


def test_owned_purchase_attachment_selects_the_exact_record_and_is_private(signed_in):
    client, owner = signed_in
    fields = {"session_id": owner, "time_zone": "Asia/Shanghai"}
    detached = {"session_id": owner, "name": "Desk speaker", "return_by": "2030-04-04"}
    first = client.post("/agent/assets", json=detached).raise_for_status().json()
    chosen = client.post("/agent/assets", json={**detached, "return_by": "2030-04-05"}).raise_for_status().json()
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    watch = client.post("/picki/turn", json={**fields, "conversation_id": conversation,
                        "message": "Remind me about the return deadline", "owned_product_id": chosen['id']}).raise_for_status().json()['agent_delegation']['task']
    assert watch['asset_id'] == chosen['id'] != first['id']
    assert watch['due_at'] == '2030-04-05T01:00:00+00:00'
    with TestClient(create_app(), base_url='https://pickmate.test', headers={'Origin': 'https://pickmate.test'}) as other:
        second_owner = other.post('/auth/register', json={'username': 'other-shopper', 'password': 'another reliable password'}).raise_for_status().json()['account']['session_id']
        chat = other.post(f'/sessions/{second_owner}/conversations', json={}).raise_for_status().json()['id']
        denied = other.post('/picki/turn', json={'session_id': second_owner, 'conversation_id': chat,
                           'message': 'Remind me about the return deadline', 'owned_product_id': chosen['id']})
        assert denied.status_code == 404


def test_independent_worker_delivers_linked_reminder_and_recent_chat_reports_actual_run(signed_in, monkeypatch):
    from app import task_worker

    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    fields = {"session_id": owner, "conversation_id": conversation, "time_zone": "Asia/Shanghai"}
    created = client.post("/picki/turn", json={**fields, "product_ids": [PRODUCT_ID],
                          "message": "Watch this below $50 and remind me next Friday to choose one"}).raise_for_status().json()["agent_delegation"]
    watch, reminder = created['tasks']
    client.patch(f"/agent/tasks/{watch['id']}", json={"session_id": owner, "status": "paused"}).raise_for_status()
    assert client.post('/auth/logout').status_code == 204
    monkeypatch.setattr(task_worker, 'now_iso', lambda: reminder['due_at'])
    assert run_once()
    client.post('/auth/login', json={'username': 'shopper', 'password': 'a reliable test password'}).raise_for_status()
    result = client.post('/picki/turn', json={**fields, 'message': 'What have you done recently?'}).raise_for_status().json()['agent_delegation']
    assert result['activity'][0]['task_id'] == reminder['id']
    assert result['activity'][0]['status'] == 'succeeded'
    home = client.get('/agent/home', params={'session_id': owner}).raise_for_status().json()
    assert [notice['task_id'] for notice in home['notifications']] == [reminder['id']]


def test_cart_watch_requires_the_requested_count_and_keeps_explicit_attached_subset(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    body = {"session_id": owner, "conversation_id": conversation, "message": "Watch the two items in my cart under $15"}
    cart_products = [PRODUCT_ID, "B01N75TWSA", "B000001OM5"]
    for product_id in cart_products:
        client.post("/shopping/cart", json={"session_id": owner, "product_id": product_id}).raise_for_status()
    result = client.post("/picki/turn", json=body).raise_for_status().json()["agent_delegation"]
    assert result["status"] == "clarification" and "from your cart" in result["message"]
    assert client.get("/agent/tasks", params={"session_id": owner}).json() == []
    task = client.post("/picki/turn", json={**body, "product_ids": cart_products[:2]}).raise_for_status().json()["agent_delegation"]["task"]
    assert task["product_ids"] == cart_products[:2]


def test_selected_compare_tool_uses_only_the_attached_products(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    body = {"session_id": owner, "conversation_id": conversation, "tool": "compare", "message": "By price and rating"}
    no_selection = client.post("/picki/turn", json=body).raise_for_status().json()["structured_response"]
    assert no_selection["response_type"] == "CLARIFICATION"
    product_ids = [PRODUCT_ID, "B01N75TWSA"]
    answer = client.post("/picki/turn", json={**body, "product_ids": product_ids}).raise_for_status().json()["structured_response"]
    assert [column["product_id"] for column in answer["comparison_data"]["columns"]] == product_ids


def test_selected_speaker_comparison_uses_and_persists_catalog_evidence(signed_in, monkeypatch):
    from app.harness.agent_llm import AgentModelClient

    client, owner = signed_in
    monkeypatch.setenv("PICKI_AGENT_MODE", "model")

    async def unexpected_model(*args, **kwargs):
        raise AssertionError("A direct catalog comparison must not invoke a model")

    monkeypatch.setattr(AgentModelClient, "plan_tool_calls", unexpected_model)
    monkeypatch.setattr(AgentModelClient, "finalize_structured", unexpected_model)
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    ids = ["B01LXDZ8WB", "B0BMF81XH2", "B0C5SV6LVK"]
    response = client.post("/picki/turn", json={"session_id": owner, "conversation_id": conversation,
                           "tool": "compare", "message": "Compare these three speakers", "product_ids": ids}).raise_for_status()
    data = response.json()["structured_response"]
    assert [column["product_id"] for column in data["comparison_data"]["columns"]] == ids
    evidence = data["decision_brief"]["evidence"]
    for kind in ("listed_specification", "customer_review"):
        assert {row["product_id"] for row in evidence if row["evidence_type"] == kind and row["availability"] == "verified"} == set(ids)
    assert all(row.get("review_id") for row in evidence if row["evidence_type"] == "customer_review")
    saved = client.get("/shopping/comparisons", params={"session_id": owner}).raise_for_status().json()
    assert len(saved) == 1 and saved[0]["conversation_id"] == conversation
    assert saved[0]["id"] == data["comparison_data"]["saved_comparison_id"]
    assert saved[0]["explanation"]["evidence"] == evidence
    assert "model;dur=0" in response.headers["server-timing"] and "tools;dur=" in response.headers["server-timing"]


@pytest.mark.parametrize("tool", [None, "price"])
def test_compound_watch_can_reuse_the_exact_comparison_without_reattaching_products(signed_in, tool):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    fields = {"session_id": owner, "conversation_id": conversation, "time_zone": "Asia/Shanghai"}
    ids = ["B0B16HQ7NW", "B099WZ27SP", "B073W1R4XQ"]
    client.post("/picki/turn", json={**fields, "tool": "compare", "message": "Compare these three speakers", "product_ids": ids}).raise_for_status()
    mismatch = client.post("/picki/turn", json={**fields, "tool": tool,
                           "message": "Watch these two speakers below $200 and remind me tomorrow to decide"}).raise_for_status()
    assert mismatch.json()["agent_delegation"]["status"] == "clarification"
    assert client.get("/agent/tasks", params={"session_id": owner}).raise_for_status().json() == []
    result = client.post("/picki/turn", json={**fields, "tool": tool,
                         "message": "帮我监控这三款商品，任意一款低于 200 美元就告诉我，并在明天提醒我决定买哪一个。"}).raise_for_status().json()["agent_delegation"]
    watch, reminder = result["tasks"]
    assert watch["product_ids"] == ids and reminder["related_task_ids"] == [watch["id"]]


def test_cart_comparison_total_and_specs_use_authorized_data(signed_in, monkeypatch):
    from app.harness.agent_llm import AgentModelClient

    client, owner = signed_in
    monkeypatch.setenv("PICKI_AGENT_MODE", "model")

    async def unexpected_model(*args, **kwargs):
        raise AssertionError("An explicit catalog query must not invoke a model")

    monkeypatch.setattr(AgentModelClient, "plan_tool_calls", unexpected_model)
    monkeypatch.setattr(AgentModelClient, "finalize_structured", unexpected_model)
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    fields = {"session_id": owner, "conversation_id": conversation}
    ids = ["B01LXDZ8WB", "B0BMF81XH2", "B0C5SV6LVK"]
    for product_id in ids:
        client.post("/shopping/cart", json={"session_id": owner, "product_id": product_id}).raise_for_status()
    client.patch(f"/shopping/cart/{ids[0]}", json={"session_id": owner, "quantity": 2}).raise_for_status()

    result = client.post("/picki/turn", json={**fields, "message": "Compare the products in my cart."}).raise_for_status().json()
    assert {column["product_id"] for column in result["structured_response"]["comparison_data"]["columns"]} == set(ids)
    cart = client.get("/shopping/cart", params={"session_id": owner}).raise_for_status().json()
    total = sum(item["quantity"] * item["price"] for item in cart if item["price"] is not None)
    total_reply = client.post("/picki/turn", json={**fields, "message": "What's my cart total?"}).raise_for_status().json()["message"]
    assert f"${total:,.2f}" in total_reply and "catalog reference" in total_reply.lower()
    specs = client.post("/picki/turn", json={**fields, "message": "Show the specs", "product_ids": [ids[0]]}).raise_for_status().json()["message"]
    assert "Output power: 24 Watts" in specs and "RCA" in specs


def test_complex_explicit_compare_uses_one_grounded_model_call_with_all_references(signed_in, monkeypatch):
    from app.harness import agent_harness
    from app.services import picki_assist

    client, owner = signed_in
    monkeypatch.setenv("PICKI_AGENT_MODE", "assist")
    monkeypatch.setattr(agent_harness, "llm_allowed", lambda: True)
    monkeypatch.setattr(picki_assist, "llm_configured", lambda: True)
    calls = []

    async def grounded(system, user, **kwargs):
        import json

        calls.append(json.loads(user))
        product = calls[-1]["products"][0]
        return {"primary_message": "Invented comparison copy",
                "selected_evidence_ids": [product["excerpts"][0]["id"], "invented-claim"]}

    monkeypatch.setattr(picki_assist, "chat_json", grounded)
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    ids = ["B0B16HQ7NW", "B099WZ27SP", "B073W1R4XQ"]
    response = client.post("/picki/turn", json={"session_id": owner, "conversation_id": conversation,
                           "tool": "compare", "message": "Compare these speakers for a small apartment at low volume", "product_ids": ids}).raise_for_status()
    assert len(calls) == 1 and {item["id"] for item in calls[0]["products"]} == set(ids)
    data = response.json()
    assert data["message"] != "Invented comparison copy"
    brief = data["structured_response"]["decision_brief"]
    assert brief["angles"][0]["body"] == calls[0]["products"][0]["excerpts"][0]["text"]
    assert len([angle for angle in brief["angles"] if angle["id"].startswith("sourced-")]) == 1
    assert len(brief["review"]["quotes"]) == 3


def test_speaker_comparison_preserves_explicit_optical_input_requirement(signed_in, monkeypatch):
    from app.harness import agent_harness

    client, owner = signed_in
    monkeypatch.setattr(agent_harness, "llm_allowed", lambda: True)

    async def incompatible_answer(*args, **kwargs):
        return {"primary_message": "Choose the Marshall Stockwell II for your optical TV output."}

    monkeypatch.setattr(agent_harness, "compose_grounded_answer", incompatible_answer)
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    ids = ["B0B16HQ7NW", "B099WZ27SP", "B073W1R4XQ"]
    response = client.post("/picki/turn", json={"session_id": owner, "conversation_id": conversation,
                           "tool": "compare", "message": "Compare these speakers for a TV with optical output", "product_ids": ids}).raise_for_status().json()
    assert "Edifier R1850DB" in response["message"]
    assert response["structured_response"]["comparison_data"]["winner_product_id"] == ids[2]
    assert response["active_pick"]["product_id"] == ids[2]


@pytest.mark.parametrize(("tool", "message", "product_ids", "kind"), [
    ("smart", "Bookshelf speakers under $200", [], "need_watch"),
    ("research", "Summarize the specifications and reviews", [PRODUCT_ID], "product_research"),
    ("deals", "Find a better deal", [PRODUCT_ID], "price_comparison"),
])
def test_selected_skill_delegates_to_its_existing_worker_task(signed_in, tool, message, product_ids, kind):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    response = client.post("/picki/turn", json={"session_id": owner, "conversation_id": conversation,
                           "tool": tool, "message": message, "product_ids": product_ids}).raise_for_status()
    task = response.json()["agent_delegation"]["task"]
    assert task["kind"] == kind and task["conversation_id"] == conversation
    if product_ids:
        assert task["product_id"] == product_ids[0]
    else:
        assert task["query"] == "Bookshelf speakers" and task["target_price_minor"] == 20000


def test_selected_memory_and_care_use_existing_owner_records(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    fields = {"session_id": owner, "conversation_id": conversation}

    def send(tool, message):
        return client.post("/picki/turn", json={**fields, "tool": tool, "message": message}).raise_for_status().json()["message"]

    assert "matte black speakers" in send("memory", "Remember that I prefer matte black speakers").casefold()
    assert "matte black speakers" in send("memory", "Show my preferences").casefold()
    assert "walnut speakers" in send("memory", "Update preference matte black speakers to walnut speakers").casefold()
    assert "Removed" in send("memory", "Forget preference walnut speakers")
    assert "walnut speakers" not in send("memory", "Show my preferences").casefold()
    assert "Added Edifier speakers" in send("care", "I bought Edifier speakers")


def test_selected_planner_drafts_a_goal_without_saving_a_plan(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    reply = client.post("/picki/turn", json={
        "session_id": owner, "conversation_id": conversation, "tool": "planner",
        "message": "Desk setup: Speakers, Cables, total budget $200",
    }).raise_for_status().json()["agent_delegation"]
    assert reply["status"] == "plan_draft"
    assert [item["name"] for item in reply["plan_draft"]["items"]] == ["Speakers", "Cables"]
    assert reply["plan_draft"]["budget_minor"] == 20000
    assert client.get("/shopping-plans", params={"session_id": owner}).json() == []


def test_explicit_tools_leave_a_pending_watch_and_can_return_to_it(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    body = {"session_id": owner, "conversation_id": conversation}
    product_ids = [PRODUCT_ID, "B01N75TWSA"]
    first = client.post("/picki/turn", json={**body, "message": "Track these products", "product_ids": product_ids})
    assert first.raise_for_status().json()["agent_delegation"]["status"] == "clarification"
    compare = client.post("/picki/turn", json={
        **body, "tool": "compare", "message": "By price and rating", "product_ids": product_ids,
    }).raise_for_status().json()["structured_response"]["comparison_data"]
    assert [column["product_id"] for column in compare["columns"]] == product_ids
    watch = client.post("/picki/turn", json={
        **body, "tool": "price", "message": "Below $30",
    }).raise_for_status().json()["agent_delegation"]["task"]
    assert watch["product_ids"] == product_ids


def test_deal_tool_can_schedule_a_quote_check_without_pretending_to_have_offers(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    reply = client.post("/picki/turn", json={
        "session_id": owner, "conversation_id": conversation, "tool": "deals",
        "message": "Best delivered total including shipping", "product_ids": [PRODUCT_ID],
    }).raise_for_status().json()["agent_delegation"]
    assert reply["task"]["kind"] == "price_comparison"
    assert reply["task"]["product_id"] == PRODUCT_ID
    assert run_once()
    detail = client.get(f"/agent/tasks/{reply['task']['id']}", params={"session_id": owner}).json()
    assert detail["task"]["status"] == "blocked"
    assert detail["observations"] == []


def test_informational_and_negative_requests_leave_the_live_watch_active(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    body = {"session_id": owner, "conversation_id": conversation}
    watch = client.post("/picki/turn", json={
        **body, "tool": "price", "message": "Below $10", "product_ids": [PRODUCT_ID],
    }).raise_for_status().json()["agent_delegation"]["task"]
    for message in ("Please don't cancel this watch", "How do I cancel this watch?"):
        reply = client.post("/picki/turn", json={**body, "tool": "price", "message": message})
        assert "agent_delegation" not in reply.raise_for_status().json()
    detail = client.get(f"/agent/tasks/{watch['id']}", params={"session_id": owner}).json()
    assert detail["task"]["status"] == "active"


def test_chat_compares_the_exact_catalog_products_attached_by_the_user(signed_in):
    client, session_id = signed_in
    conversation = client.post(f"/sessions/{session_id}/conversations", json={}).json()["id"]
    attached = ["B000001OM5", PRODUCT_ID, "B01N75TWSA"]
    result = client.post("/picki/turn", json={
        "session_id": session_id, "conversation_id": conversation,
        "message": "Compare these products", "product_ids": [*attached, PRODUCT_ID],
    })
    assert result.status_code == 200
    response = result.json()
    assert "agent_delegation" not in response
    comparison = response["structured_response"]["comparison_data"]
    assert comparison is not None
    assert [column["product_id"] for column in comparison["columns"]] == attached
    follow_up = client.post("/picki/turn", json={
        "session_id": session_id, "conversation_id": conversation, "message": "Compare these products again",
    })
    assert follow_up.status_code == 200
    assert {column["product_id"] for column in follow_up.json()["structured_response"]["comparison_data"]["columns"]} == set(attached)
    assert client.get("/agent/tasks", params={"session_id": session_id}).json() == []


@pytest.mark.parametrize(("message", "product_ids"), [("Track these under $20", ["missing-id"]), ("", [PRODUCT_ID])])
def test_chat_rejects_invalid_or_unsent_product_references(signed_in, message, product_ids):
    client, session_id = signed_in
    conversation = client.post(f"/sessions/{session_id}/conversations", json={}).json()["id"]
    result = client.post("/picki/turn", json={
        "session_id": session_id, "conversation_id": conversation,
        "message": message, "product_ids": product_ids,
    })
    assert result.status_code == 422
    assert client.get("/agent/tasks", params={"session_id": session_id}).json() == []


@pytest.mark.parametrize(("refresh_rate", "expected"), [
    (60, "listing states support for 4K at 60 Hz"),
    (120, "can't confirm support for 4K at 120 Hz"),
])
def test_chat_answers_an_attached_products_exact_video_spec(signed_in, refresh_rate, expected):
    client, session = signed_in
    conversation = client.post(f"/sessions/{session}/conversations", json={}).raise_for_status().json()["id"]
    product = "B0BGNG1294"
    answer = client.post("/picki/turn", json={
        "session_id": session,
        "conversation_id": conversation,
        "product_ids": [product],
        "message": f"Does this cable support 4K at {refresh_rate}Hz?",
    }).raise_for_status().json()["structured_response"]
    assert answer["response_type"] == "COMPATIBILITY"
    assert [item["product_id"] for item in answer["product_refs"]] == [product]
    assert expected in answer["primary_message"]


def test_external_listing_is_retained_until_the_price_is_provided(signed_in):
    client, session_id = signed_in
    conversation = client.post(f"/sessions/{session_id}/conversations", json={}).json()["id"]
    fields = {"session_id": session_id, "conversation_id": conversation}
    url = "https://www.bestbuy.com/site/example/123.p"
    first = client.post("/picki/turn", json={**fields, "message": url}).json()
    assert first["agent_delegation"]["status"] == "clarification"
    second = client.post("/picki/turn", json={**fields, "message": "$180"}).json()["agent_delegation"]
    assert second["task"]["product_url"] == url
    assert second["task"]["target_price_minor"] == 18000
    changed = client.post("/picki/turn", json={**fields, "message": "Change the target price to $160"}).json()["agent_delegation"]
    assert changed["status"] == "updated"
    assert changed["task"]["id"] == second["task"]["id"]
    assert changed["task"]["target_price_minor"] == 16000


def test_catalog_listing_can_be_saved_in_a_follow_up(signed_in):
    client, session_id = signed_in
    conversation = client.post(f"/sessions/{session_id}/conversations", json={}).json()["id"]
    fields = {"session_id": session_id, "conversation_id": conversation}
    first = client.post("/picki/turn", json={**fields, "message": f"https://www.amazon.com/dp/{PRODUCT_ID}"}).json()
    assert first["agent_delegation"]["product"]["id"] == PRODUCT_ID
    second = client.post("/picki/turn", json={**fields, "message": "Save it"}).json()
    assert second["agent_delegation"]["status"] == "saved"


def test_chat_update_with_two_tasks_targets_the_explicit_listing(signed_in):
    client, session_id = signed_in
    conversation = client.post(f"/sessions/{session_id}/conversations", json={}).json()["id"]
    fields = {"session_id": session_id, "conversation_id": conversation}
    first = client.post("/picki/turn", json={**fields, "message": f"Track {PRODUCT_ID} under $15"}).json()["agent_delegation"]["task"]
    other_id = "B0199HAOAU"
    other = client.post("/picki/turn", json={**fields, "message": f"Track {other_id} under $20"}).json()["agent_delegation"]["task"]
    ambiguous = client.post("/picki/turn", json={**fields, "message": "pause tracking"}).json()["agent_delegation"]
    assert ambiguous["status"] == "clarification"
    paused = client.post("/picki/turn", json={**fields, "message": f"pause tracking {PRODUCT_ID}"}).json()["agent_delegation"]["task"]
    assert paused["id"] == first["id"] and paused["status"] == "paused"
    current = client.get(f"/agent/tasks/{other['id']}", params={"session_id": session_id}).json()["task"]
    assert current["status"] == "active"


@pytest.mark.parametrize("command", [
    "Change the target price for Bose QuietComfort to $180",
    "For Bose QuietComfort, change the target price to $180",
    "把 Bose QuietComfort 的目标价改成 180 美元",
])
def test_named_but_unmatched_target_never_updates_the_only_in_chat_watch(signed_in, command):
    client, owner = signed_in
    chat = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    turn = {"session_id": owner, "conversation_id": chat}
    created = client.post("/picki/turn", json={**turn, "product_ids": [PRODUCT_ID], "message": "Track this under $50"})
    watch = created.raise_for_status().json()["agent_delegation"]["task"]
    result = client.post("/picki/turn", json={**turn, "message": command}).raise_for_status().json()["agent_delegation"]
    assert result["status"] == "clarification"
    assert client.get(f"/agent/tasks/{watch['id']}", params={"session_id": owner}).json()["task"]["target_price_minor"] == 5000


@pytest.mark.parametrize("command", ["Change its target price to $180", "把这件商品的目标价改成 180 美元"])
def test_unqualified_target_follow_up_still_uses_owned_chat_watch(signed_in, command):
    client, owner = signed_in
    chat = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    turn = {"session_id": owner, "conversation_id": chat}
    watch = client.post("/picki/turn", json={**turn, "product_ids": [PRODUCT_ID], "message": "Watch this below $50"}).json()["agent_delegation"]["task"]
    updated = client.post("/picki/turn", json={**turn, "message": command}).raise_for_status().json()["agent_delegation"]["task"]
    assert updated["id"] == watch["id"] and updated["target_price_minor"] == 18000


def test_attached_product_scope_prevents_target_change_on_unrelated_or_partial_watch(signed_in):
    client, owner = signed_in
    chat = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    turn = {"session_id": owner, "conversation_id": chat}
    ids = [PRODUCT_ID, "B01N75TWSA"]
    watch = client.post("/picki/turn", json={**turn, "product_ids": ids, "message": "Track these below $50"}).raise_for_status().json()["agent_delegation"]["task"]
    for attachment in (["B000001OM5"], ids[:1]):
        result = client.post("/picki/turn", json={**turn, "product_ids": attachment, "message": "Change the target price to $180"})
        assert result.raise_for_status().json()["agent_delegation"]["status"] == "clarification"
    assert client.get(f"/agent/tasks/{watch['id']}", params={"session_id": owner}).json()["task"]["target_price_minor"] == 5000
    updated = client.post("/picki/turn", json={**turn, "product_ids": ids, "message": "Change the target price to $180"})
    assert updated.raise_for_status().json()["agent_delegation"]["task"]["target_price_minor"] == 18000


@pytest.mark.parametrize(("command", "result_kind"), [
    ("Remind me next Friday to pause all my price watches.", "reminder"),
    ("下周五提醒我暂停所有音响的价格追踪。", "reminder"),
    ("Pause all my price watches except this one.", None),
    ("Cancel all my price watches except this one.", None),
])
def test_future_intent_and_bulk_exclusions_do_not_pause_watches_now(signed_in, command, result_kind):
    client, owner = signed_in
    chat = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    turn = {"session_id": owner, "conversation_id": chat, "time_zone": "Asia/Shanghai"}
    watch = client.post("/picki/turn", json={**turn, "product_ids": [PRODUCT_ID], "message": "Track this under $50"}).json()["agent_delegation"]["task"]
    result = client.post("/picki/turn", json={**turn, "message": command}).raise_for_status().json()["agent_delegation"]
    assert result.get("task", {}).get("kind") == result_kind
    if result_kind is None:
        assert result["status"] == "clarification"
    assert client.get(f"/agent/tasks/{watch['id']}", params={"session_id": owner}).json()["task"]["status"] == "active"


def test_ordinal_removal_retry_after_missing_chat_reply_does_not_shift_target(signed_in):
    from app.services.task_management_chat import mutate_conversation_task

    client, owner = signed_in
    chat = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    turn = {"session_id": owner, "conversation_id": chat}
    ids = [PRODUCT_ID, "B01N75TWSA", "B000001OM5"]
    client.post("/picki/turn", json={**turn, "product_ids": ids, "message": "Track these under $50"}).raise_for_status()
    # Direct action models a committed mutation whose HTTP/chat delivery then failed.
    assert mutate_conversation_task(owner, chat, "第二个不用关注了。")['task']['product_ids'] == [ids[0], ids[2]]
    replay = client.post("/picki/turn", json={**turn, "message": "第二个不用关注了。"}).raise_for_status().json()["agent_delegation"]
    assert replay['removed_product_id'] == ids[1]
    assert replay['task']['product_ids'] == [ids[0], ids[2]]


def test_verified_worker_run_updates_home_after_logout_and_records_one_alert(signed_in):
    client, session_id = signed_in
    created = client.post("/agent/delegate", json={
        "session_id": session_id, "product_id": PRODUCT_ID, "message": "Track this item below $15",
    }).json()["task"]
    task_id = created["id"]
    assert client.post("/auth/logout").status_code == 204

    def fixture_offer(cents):
        return [Offer(
            product_id=PRODUCT_ID, merchant="Test merchant", price_minor=cents, shipping_minor=100, currency="USD",
            observed_at=datetime.now(timezone.utc), source_url="https://merchant.example/product",
            condition="new", variant="standard", in_stock=True,
        )]

    def queue_again():
        db.execute("UPDATE agent_tasks SET next_run_at=? WHERE id=?", (db.now_iso(), task_id))

    assert run_once(lambda _: fixture_offer(1800))
    queue_again()
    assert run_once(lambda _: fixture_offer(1250))
    queue_again()
    assert run_once(lambda _: fixture_offer(1200))

    assert client.post("/auth/login", json={"username": "shopper", "password": "a reliable test password"}).status_code == 200
    assert client.get("/auth/me").json()["account"]["session_id"] == session_id
    home = client.get("/agent/home", params={"session_id": session_id}).json()
    assert [notice["task_id"] for notice in home["notifications"]] == [task_id]
    assert home["confirmed_savings_minor"] == 0
    detail = client.get(f"/agent/tasks/{task_id}", params={"session_id": session_id}).json()
    assert len(detail["runs"]) == len(detail["observations"]) == 3
    assert detail["task"]["starting_price_minor"] == 1900
    assert detail["task"]["lowest_price_minor"] == 1300

    updated = client.patch(f"/agent/tasks/{task_id}", json={
        "session_id": session_id, "target_price_minor": 1000, "status": "paused",
    }).json()
    assert updated["status"] == "paused"
    assert updated["target_price_minor"] == 1000
    assert not run_once(lambda _: fixture_offer(900))


def test_missing_provider_records_a_blocked_run_without_an_observation(signed_in, monkeypatch):
    client, session_id = signed_in
    monkeypatch.delenv("PICKMATE_OFFERS_API_URL", raising=False)
    item = client.post("/agent/tasks", json={
        "session_id": session_id, "kind": "price_tracking", "product_id": PRODUCT_ID, "target_price_minor": 1500,
    })
    assert item.status_code == 201
    assert run_once()
    detail = client.get(f"/agent/tasks/{item.json()['id']}", params={"session_id": session_id}).json()
    assert detail["task"]["status"] == "blocked"
    assert detail["observations"] == []
    assert "provider" in detail["runs"][0]["message"].lower()
    assert client.get("/agent/home", params={"session_id": session_id}).json()["notifications"] == []


def test_catalog_snapshot_is_not_returned_as_price_history(signed_in):
    client, _ = signed_in
    assert client.get(f"/products/{PRODUCT_ID}").json()["sourceFields"]["price"] is not None
    assert client.get(f"/products/{PRODUCT_ID}/price-history").json() == []


def test_replenishment_delegation_requires_schedule_confirmation(signed_in):
    client, session_id = signed_in
    asset = client.post("/agent/assets", json={"session_id": session_id, "name": "Vacuum filter"}).json()
    conversation = client.post(f"/sessions/{session_id}/conversations", json={}).json()["id"]
    fields = {"session_id": session_id, "conversation_id": conversation}
    draft = client.post("/agent/delegate", json={
        **fields, "message": "Remind me to replenish Vacuum filter every 30 days",
    }).json()
    assert draft["status"] == "clarification" and "confirm" in draft["message"].lower()
    assert client.get("/agent/tasks", params={"session_id": session_id}).json() == []
    created = client.post("/agent/delegate", json={**fields, "message": "Confirm"}).json()
    assert created["task"]["kind"] == "replenishment"
    assert created["task"]["asset_id"] == asset["id"]
    assert created["task"]["cadence_days"] == 30


def test_price_adjustment_delegation_uses_purchase_amount_in_its_currency(signed_in):
    client, session_id = signed_in
    asset = client.post("/agent/assets", json={
        "session_id": session_id, "name": "Desk speakers", "catalog_product_id": PRODUCT_ID,
        "amount_minor": 12000, "currency": "JPY", "merchant": "Shop",
    }).json()
    conversation = client.post(f"/sessions/{session_id}/conversations", json={}).json()["id"]
    fields = {"session_id": session_id, "conversation_id": conversation}
    draft = client.post("/agent/delegate", json={
        **fields, "message": "Watch for a price adjustment on Desk speakers",
    }).json()
    assert draft["status"] == "clarification" and "deadline" in draft["message"].lower()
    task = client.post("/agent/delegate", json={
        **fields, "message": "2099-12-31",
    }).json()["task"]
    assert task["kind"] == "price_adjustment"
    assert task["asset_id"] == asset["id"]
    assert task["paid_price_minor"] == 12000
    assert task["currency"] == "JPY" and task["merchant"] == "Shop"


def test_alternative_monitoring_delegation_preserves_separate_one_time_search(signed_in):
    client, session_id = signed_in
    fields = {"session_id": session_id, "product_id": PRODUCT_ID}
    recurring = client.post("/agent/delegate", json={
        **fields, "message": "Watch for cheaper alternatives to this item under $100",
    }).json()["task"]
    assert recurring["kind"] == "alternative_monitoring" and recurring["target_price_minor"] == 10000
    once = client.post("/agent/delegate", json={
        **fields, "message": "Find alternatives to this item",
    }).json()["task"]
    assert once["kind"] == "alternative_search"


def test_structured_group_price_watch_and_reminder_share_workspace_tasks(signed_in):
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    body = {"session_id": owner, "conversation_id": conversation}
    groups = [PRODUCT_ID, "B01N75TWSA"]
    watch = client.post("/agent/delegate", json={
        **body, "product_ids": groups, "message": "Track these items and alert me at 10% lower",
    }).json()
    assert watch["task"]["product_ids"] == groups
    reminder = client.post("/agent/delegate", json={
        **body, "message": "Remind me to buy coffee every week starting 2027-04-03 at 09:30 America/New_York",
    }).json()
    assert reminder["task"]["title"] == "Buy coffee"
    assert reminder["task"]["due_at"] == "2027-04-03T13:30:00+00:00"
    assert reminder["task"]["cadence_days"] == 7
    assert reminder["task"]["timezone"] == "America/New_York"
    tasks = client.get("/agent/tasks", params={"session_id": owner}).json()
    assert {row["id"] for row in tasks} == {watch["task"]["id"], reminder["task"]["id"]}


def test_chat_can_pause_a_structured_workspace_task_from_a_fresh_conversation(signed_in):
    client, owner = signed_in
    task = client.post("/agent/tasks", json={
        "session_id": owner, "kind": "reminder", "title": "Buy coffee", "due_at": "2027-04-03T13:30:00Z",
    }).json()
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).json()["id"]
    result = client.post("/agent/delegate", json={
        "session_id": owner, "conversation_id": conversation, "message": f"Pause task {task['id']}",
    }).json()
    assert result["task"]["id"] == task["id"]
    assert result["task"]["status"] == "paused"


def test_chat_creates_smart_watch_for_a_catalog_category(signed_in):
    client, owner = signed_in
    result = client.post("/agent/delegate", json={
        "session_id": owner, "message": "Watch for new soundbars under $150",
    }).json()
    assert result["task"]["kind"] == "need_watch"
    assert result["task"]["category"] == "Soundbar"
    assert result["task"]["notify_on"] == "new_match"
    assert result["task"]["target_price_minor"] == 15000
    assert run_once()
    detail = client.get(f"/agent/tasks/{result['task']['id']}", params={"session_id": owner}).json()
    assert detail["runs"][0]["result"]["matches"]


def test_find_deals_from_cart_persists_quantity_safe_simulated_checkout_options(signed_in, monkeypatch):
    monkeypatch.setenv("PICKMATE_OFFER_MODE", "simulated")
    client, owner = signed_in
    product_ids = ["B0B16HQ7NW", "B099WZ27SP", "B073W1R4XQ"]
    for product_id in product_ids:
        client.post("/shopping/cart", json={"session_id": owner, "product_id": product_id}).raise_for_status()
    client.patch(f"/shopping/cart/{product_ids[0]}", json={"session_id": owner, "quantity": 2}).raise_for_status()
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    result = client.post("/picki/turn", json={"session_id": owner, "conversation_id": conversation,
        "message": "Find a cheaper way to buy everything in my cart."}).raise_for_status().json()
    task = result["agent_delegation"]["task"]
    assert task["kind"] == "cart_deals" and task["quote_mode"] == "simulated"
    client.patch(f"/shopping/cart/{product_ids[0]}", json={"session_id": owner, "quantity": 5}).raise_for_status()
    assert run_once()
    detail = client.get(f"/agent/tasks/{task['id']}", params={"session_id": owner}).raise_for_status().json()
    assert detail["task"]["status"] == "completed"
    plan = detail["runs"][0]["result"]["cart_plan"]
    assert {row["product_id"] for row in plan["items"]} == set(product_ids)
    assert sum(item["quantity"] for item in plan["items"]) == 4
    assert plan["source"] == "simulated_market" and plan["baseline_total_minor"] > plan["optimized_total_minor"]
    assert plan["potential_savings_minor"] == plan["baseline_total_minor"] - plan["optimized_total_minor"]
    assert all(quote["source_url"] is None and quote["source"] == "simulated_market" for item in plan["items"] for quote in item["prices"])
    assert any(quote["discount_minor"] > 0 and quote["offer_terms"] for item in plan["items"] for quote in item["prices"])
    assert any(item["alternative"] for item in plan["items"])
    assert all(item["alternative"]["product_id"] != "B0BX3RVX3D" for item in plan["items"] if item["alternative"])
    assert len(detail["observations"]) >= 12
    stranger = client.post("/auth/register", json={"username": "empty-cart", "password": "another reliable test password"}).raise_for_status().json()["account"]["session_id"]
    assert client.get(f"/agent/tasks/{task['id']}", params={"session_id": stranger}).status_code == 404
    empty = client.post("/agent/tasks", json={"session_id": stranger, "kind": "cart_deals"})
    assert empty.status_code == 422 and "Add a product" in empty.json()["detail"]


def test_smart_watch_from_chat_records_strict_rating_and_deduplicates_worker_matches(signed_in, monkeypatch):
    monkeypatch.setenv("PICKMATE_OFFER_MODE", "simulated")
    monkeypatch.setenv("PICKMATE_SIM_MARKET_SCENARIOS", "B0B62PR5FN=steady,B07VWS6BZ3=steady,B0BX3RVX3D=steady")
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    result = client.post("/picki/turn", json={
        "session_id": owner, "conversation_id": conversation,
        "message": "Keep looking for a Bluetooth speaker under $150 with a rating above 4.5.",
    }).raise_for_status().json()
    task = result["agent_delegation"]["task"]
    assert task["kind"] == "need_watch" and task["target_price_minor"] == 15000
    assert task["target_exclusive"] is True
    assert task["min_rating"] == 4.5 and task["rating_exclusive"] is True
    assert not task["required_specs"]
    assert run_once()
    fields = {"session_id": owner}
    detail = client.get(f"/agent/tasks/{task['id']}", params=fields).raise_for_status().json()
    run = detail["runs"][0]["result"]
    assert run["new_match_count"] > 0
    assert all(item["rating"] > 4.5 and item["total_minor"] < 15000 and item["source"] == "simulated_market" for item in run["matches"])
    product_ids = {item["product_id"] for item in run["matches"]}
    assert "B0BX3RVX3D" not in product_ids  # Travel case tagged as a Bluetooth speaker.
    assert {"B0B62PR5FN", "B07VWS6BZ3"} <= product_ids  # Speaker and speaker bundled with a case.
    with closing(db.db()) as conn, conn:
        conn.execute("UPDATE agent_tasks SET next_run_at=? WHERE id=?", ("2020-01-01T00:00:00+00:00", task["id"]))
    assert run_once()
    repeated = client.get(f"/agent/tasks/{task['id']}", params=fields).raise_for_status().json()["runs"][0]["result"]
    assert repeated["new_match_count"] == 0
    updates = client.get("/agent/home", params=fields).raise_for_status().json()["notifications"]
    assert len([item for item in updates if item["task_id"] == task["id"]]) == 1
    edited = client.post("/picki/turn", json={**fields, "conversation_id": conversation,
        "message": "Change the Smart Watch rating to at least 4.8."}).raise_for_status().json()["agent_delegation"]
    assert edited["status"] == "updated"
    assert edited["task"]["id"] == task["id"] and edited["task"]["min_rating"] == 4.8
    assert edited["task"]["rating_exclusive"] is False and run_once()
    latest = client.get(f"/agent/tasks/{task['id']}", params=fields).raise_for_status().json()["runs"][0]["result"]
    assert latest["new_match_count"] == 0 and all(item["rating"] >= 4.8 for item in latest["matches"])
    stranger = client.post("/auth/register", json={"username": "other-watch", "password": "another reliable test password"}).raise_for_status().json()["account"]["session_id"]
    assert client.get(f"/agent/tasks/{task['id']}", params={"session_id": stranger}).status_code == 404


def test_smart_watch_natural_brand_and_decimal_spec_are_complete():
    from app.services.task_delegation import need_watch_fields

    fields = need_watch_fields("Keep searching for Bluetooth speakers by Bose or JBL under $150 with Bluetooth 5.3.")
    assert fields["category"] == "Portable Bluetooth Speakers"
    assert fields["brands"] == ["Bose", "JBL"]
    assert fields["required_specs"] == ["Bluetooth 5.3"]


def test_smart_watch_still_finds_case_when_requested(signed_in, monkeypatch):
    monkeypatch.setenv("PICKMATE_OFFER_MODE", "simulated")
    monkeypatch.setenv("PICKMATE_SIM_MARKET_SCENARIOS", "B0BX3RVX3D=steady")
    client, owner = signed_in
    conversation = client.post(f"/sessions/{owner}/conversations", json={}).raise_for_status().json()["id"]
    result = client.post("/picki/turn", json={
        "session_id": owner,
        "conversation_id": conversation,
        "message": "Keep looking for a case for JBL Clip 3 under $20 with a rating above 4.5.",
    }).raise_for_status().json()
    task = result["agent_delegation"]["task"]
    assert task["kind"] == "need_watch"
    assert run_once()
    detail = client.get(f"/agent/tasks/{task['id']}", params={"session_id": owner}).raise_for_status().json()
    product_ids = {item["product_id"] for item in detail["runs"][0]["result"]["matches"]}
    assert "B0BX3RVX3D" in product_ids


def test_product_sheet_downsides_uses_negative_review_evidence(signed_in):
    client, session_id = signed_in
    product_id = "B0B16HQ7NW"
    conversation_id = client.post(f"/sessions/{session_id}/conversations", json={
        "state": {"messages": [], "productId": product_id},
    }).raise_for_status().json()["id"]
    reply = client.post("/picki/turn", json={
        "session_id": session_id,
        "conversation_id": conversation_id,
        "product_ids": [product_id],
        "message": "What are the downsides?",
    }).raise_for_status().json()
    structured = reply["structured_response"]
    assert structured["response_type"] == "REVIEWS"
    assert structured["evidence_status"] == "reviews"
    assert [item["product_id"] for item in structured["product_refs"]] == [product_id]
    assert structured["detail_sections"][0]["title"] == "Critical review excerpts"
    assert structured["detail_sections"][0]["lines"]
    assert "archived" in reply["message"].lower()


def test_product_sheet_buying_advice_stays_on_the_referenced_product(signed_in):
    client, session_id = signed_in
    product_id = DEMO_SPEAKERS[0]
    conversation_id = client.post(f"/sessions/{session_id}/conversations", json={}).raise_for_status().json()["id"]
    reply = client.post("/picki/turn", json={
        "session_id": session_id,
        "conversation_id": conversation_id,
        "product_ids": [product_id],
        "message": "Is it worth buying?",
    }).raise_for_status().json()
    structured = reply["structured_response"]
    assert structured["response_type"] == "TRADEOFF"
    assert [item["product_id"] for item in structured["product_refs"]] == [product_id]
    assert "$219" in reply["message"]
    assert structured["key_facts"]

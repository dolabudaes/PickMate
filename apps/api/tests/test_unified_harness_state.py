from __future__ import annotations

from apps.api.app.harness.policy import execution_policy
from apps.api.app.harness.agent_tools import READ_ONLY_TOOLS, openai_tool_schemas
import pytest

from apps.api.app import db as app_db
from apps.api.app.services.conversation_context import blank_context, load_context, save_context
from apps.api.app.services.events import ensure_session
from apps.api.app.services.picki_assist import validate_tool_plan
from apps.api.app.services.shopping_conversation_state import (
    ShoppingConversationState,
    add_display_snapshot,
    resolve_product_references,
)


def test_execution_modes_are_policies_not_harness_classes(monkeypatch):
    expected = {
        "deterministic": (False, False, False),
        "model": (True, True, True),
        "assist": (True, False, False),
    }
    for mode, flags in expected.items():
        monkeypatch.setenv("PICKI_AGENT_MODE", mode)
        policy = execution_policy()
        assert (policy.llm_interpretation, policy.model_tool_planning, policy.model_response) == flags


def test_display_snapshots_are_ordered_versioned_and_bounded():
    context = blank_context()
    for index in range(14):
        context = add_display_snapshot(
            context,
            turn_id=f"turn-{index}",
            product_ids=[f"p-{index}", f"alt-{index}"],
            response_version="picki-response-v2",
        )

    assert len(context["display_history"]) == 12
    assert context["display_history"][-1] == {
        "turn_id": "turn-13",
        "product_ids": ["p-13", "alt-13"],
        "response_version": "picki-response-v2",
    }
    assert context["shown_product_ids"] == ["p-13", "alt-13"]


def test_relative_reference_uses_latest_display_snapshot_only():
    state = ShoppingConversationState(
        "c1",
        shown_product_ids=["new-only"],
        listed_product_ids=["old-first", "old-second"],
        display_history=[
            {"turn_id": "old", "product_ids": ["old-first", "old-second"], "response_version": "v1"},
            {"turn_id": "new", "product_ids": ["new-only"], "response_version": "v2"},
        ],
    )

    assert resolve_product_references(
        "Save the second option.", product_id=None, shop_state=state, session_context={}
    ) == []


def test_tool_plan_rejects_unknown_tools_and_clamps_catalog_arguments():
    calls = validate_tool_plan([
        {"name": "delete_everything", "arguments": {}},
        {"name": "get_product_details", "arguments": {"product_ids": [str(i) for i in range(10)]}},
        {"name": "search_products", "arguments": {"query": "soundbar", "filters": {"max_price": 120}}},
    ])

    assert [call["name"] for call in calls] == ["get_product_details", "search_products"]
    assert calls[0]["arguments"]["product_ids"] == ["0", "1", "2", "3", "4", "5"]


def test_price_history_is_a_validated_read_only_tool():
    names = {item["function"]["name"] for item in openai_tool_schemas()}
    assert "get_price_history" in names
    assert "get_price_history" in READ_ONLY_TOOLS
    calls = validate_tool_plan([
        {"name": "get_price_history", "arguments": {"product_ids": [str(i) for i in range(8)]}},
    ])
    assert calls == [{"name": "get_price_history", "arguments": {"product_ids": ["0", "1", "2", "3"]}}]


def test_conversation_context_cannot_cross_session_boundary(monkeypatch, tmp_path):
    monkeypatch.setattr(app_db, "APP_DB_PATH", tmp_path / "app.db")
    app_db.init_db()
    ensure_session("s-1")
    ensure_session("s-2")
    first = blank_context()
    first["category_hint"] = "soundbar"
    save_context("shared-id", "s-1", first)

    assert load_context("shared-id", "s-2") == blank_context()
    with pytest.raises(ValueError, match="belongs to another session"):
        save_context("shared-id", "s-2", blank_context())

import pytest

from apps.api.app.harness.agent_harness import PickiAgentHarness, save_is_persisted
from apps.api.app.harness.agent_llm import deterministic_plan
from apps.api.app.services.conversation_context import blank_context, update_from_message
from apps.api.app.services.picki_assist import TurnInterpretation, _merge_interpretation, interpret_shopping_turn
from apps.api.app.services.picki_response import compose_pick_response
from apps.api.app.services.product_relevance import SOUNDBAR, apply_hard_filters, detect_shopping_intent
from apps.api.app.services.shopping_conversation_state import (
    ShoppingConversationState,
    merge_hard_constraints,
    resolve_product_references,
)
from apps.api.app.services.taste_extractor import extract_from_turn


def test_plural_soundbars_is_classified_as_soundbar():
    message = "Show soundbars under $200."
    context = update_from_message(blank_context(), message, None, "message")
    intent = detect_shopping_intent(message, product_id=None, session_context=context)

    assert context["category_hint"] == "soundbar"
    assert intent.kind == SOUNDBAR


@pytest.mark.parametrize("rule_goal", ["budget_update", "save", "cart", "compare", "preference_update", "clarify"])
def test_explicit_rule_goal_is_not_overwritten_by_model(rule_goal):
    rule = TurnInterpretation(turn_goal=rule_goal, reference_product_ids=["shown-second"], source="rules")
    llm = TurnInterpretation(turn_goal="research", reference_product_ids=["hallucinated"], source="llm")

    merged = _merge_interpretation(rule, llm)

    assert merged.turn_goal == rule_goal
    assert merged.reference_product_ids == ["shown-second"]


def test_new_budget_replaces_old_budget_constraint_but_preserves_other_constraints():
    merged = merge_hard_constraints(
        ["price <= 200", "HDMI ARC", "Brand: Sony"],
        ["price <= 120"],
    )

    assert merged == ["HDMI ARC", "Brand: Sony", "price <= 120"]


def test_budget_merge_keeps_only_latest_budget_when_model_repeats_history():
    merged = merge_hard_constraints(
        ["budget: under $200", "Brand: Sony"],
        ["budget: under $200", "budget: under $120"],
    )

    assert merged == ["Brand: Sony", "budget: under $120"]


def test_budget_update_keeps_rule_category_query_instead_of_model_phrase():
    rule = TurnInterpretation(turn_goal="budget_update", category_kind=SOUNDBAR, search_query="soundbar", source="rules")
    llm = TurnInterpretation(
        turn_goal="budget_update",
        category_kind=SOUNDBAR,
        search_query="Actually lower my budget to $120 and keep everything",
        source="llm",
    )

    merged = _merge_interpretation(rule, llm)

    assert merged.search_query == "soundbar"


def test_budget_update_tool_plan_always_researches_current_category():
    plan = deterministic_plan(
        {
            "user_message": "Actually lower my budget to $120, and keep the other requirements.",
            "focus_product_ids": ["previous-product"],
            "product_intent": detect_shopping_intent(
                "Show soundbars under $120.",
                product_id=None,
                session_context={"category_hint": "soundbar"},
            ),
            "interpretation": TurnInterpretation(
                turn_goal="budget_update",
                category_kind=SOUNDBAR,
                search_query="soundbar",
            ),
        },
        [],
    )

    calls = plan["tool_calls"]
    assert any(call["name"] == "search_products" and call["arguments"]["query"] == "soundbar" for call in calls)


@pytest.mark.asyncio
async def test_underspecified_product_request_requires_clarification():
    result = await interpret_shopping_turn(
        message="Help me buy something for my parents.",
        product_id=None,
        session_context=blank_context(),
        focus_product_ids=[],
        retrieved_taste={},
        shopping_state=ShoppingConversationState("c1"),
        use_llm=False,
    )

    assert result.turn_goal == "clarify"
    assert result.clarification_needed


def test_rainy_commute_constraint_filters_unprotected_earbuds():
    dry = {"id": "dry", "name": "Commute Earbuds", "sourceFields": {"price": 30, "features": ["Bluetooth"]}}
    protected = {"id": "wet", "name": "Sport Earbuds", "sourceFields": {"price": 40, "features": ["IPX5 water resistant"]}}

    kept = apply_hard_filters(
        [dry, protected],
        budget_max=60,
        requirements=["Weather resistance: waterproof or IPX"],
    )

    assert [item["id"] for item in kept] == ["wet"]


def test_budget_120_is_not_misread_as_120hz_requirement():
    candidates = [
        {"id": "basic", "name": "Basic Soundbar", "sourceFields": {"price": 80, "features": ["Bluetooth"]}},
        {"id": "premium", "name": "Premium Soundbar", "sourceFields": {"price": 150, "features": ["Bluetooth"]}},
    ]

    kept = apply_hard_filters(
        candidates,
        budget_max=120,
        requirements=["max price $120"],
    )

    assert [item["id"] for item in kept] == ["basic"]


def test_generic_remembered_preference_is_persistable_without_temporary_budget():
    extracted = extract_from_turn(
        "Remember that I usually prefer simple controls, but keep this budget temporary.",
        "message",
        "conversation-1",
        blank_context(),
    )

    labels = [item["record"]["normalized"] for item in extracted["operations"] if item["op"] == "ADD"]
    assert "Simple controls" in labels
    assert not any(item["record"].get("facet") == "budget" for item in extracted["operations"] if item["op"] == "ADD")


def test_save_success_requires_read_after_write_in_both_lists():
    assert save_is_persisted("p2", [{"product_id": "p2"}], [{"product_id": "p2"}]) is True
    assert save_is_persisted("p2", [{"product_id": "p2"}], []) is False


def test_indexed_reference_does_not_fall_back_to_stale_candidate_history():
    state = ShoppingConversationState(
        "c1",
        focused_product_id="current-only",
        shown_product_ids=["current-only"],
        listed_product_ids=["old-first", "old-second"],
    )

    resolved = resolve_product_references(
        "Save the second option.",
        product_id=None,
        shop_state=state,
        session_context={"focus_product_ids": ["old-first", "old-second"]},
    )

    assert resolved == []


def test_save_without_resolved_reference_never_mutates_focused_fallback():
    class ShoppingSpy:
        def save_pick(self, *args, **kwargs):
            raise AssertionError("save_pick must not be called")

        def add_cart_item(self, *args, **kwargs):
            raise AssertionError("add_cart_item must not be called")

    result = PickiAgentHarness()._maybe_mutate(
        "session-1",
        "conversation-1",
        TurnInterpretation(turn_goal="save", reference_product_ids=[]),
        ShoppingConversationState("conversation-1", focused_product_id="stale-product"),
        ShoppingSpy(),
    )

    assert result == {"kind": "save", "saved": False, "ambiguous": True}


def test_ambiguous_indexed_save_asks_for_product_instead_of_reusing_shopping_clarification():
    reply = compose_pick_response(
        message="Save the second option.",
        mode="QUICK",
        intent=detect_shopping_intent(
            "Save the second option.",
            product_id=None,
            session_context={"category_hint": "soundbar"},
        ),
        primary=None,
        alternatives=[],
        retrieved_taste={},
        session_context={"category_hint": "soundbar", "requirements": ["price <= 120"]},
        interpretation=TurnInterpretation(
            turn_goal="save",
            clarification_needed="Does your TV have HDMI ARC?",
        ),
        action_status={"kind": "save", "saved": False, "ambiguous": True},
    )

    assert reply["primary_message"] == "There is no second option in the current results. Tell me which product you want to save."
    assert reply["product_refs"] == []
    assert reply["evidence_status"] == "needs_input"

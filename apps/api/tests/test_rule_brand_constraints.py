from types import SimpleNamespace

from apps.api.app.services.conversation_context import blank_context, update_from_message
from apps.api.app.services.picki_reply import BUDGET_UPDATE, NO_MATCH, classify_reply_type
from apps.api.app.services.product_relevance import SOUNDBAR, UNKNOWN, ShoppingIntent, apply_hard_filters


def product(product_id, brand, price=50):
    return {
        "id": product_id,
        "brand": brand,
        "name": f"{brand} speaker",
        "sourceFields": {"brand": brand, "price": price, "features": [], "details": {}},
    }


def test_catalog_brand_is_persisted_as_a_hard_requirement_across_turns():
    first = update_from_message(blank_context(), "Show Sony speakers under $200.", None, "message")
    assert "Brand: Sony" in first["requirements"]
    second = update_from_message(first, "Make the budget $150.", None, "message")
    assert "Brand: Sony" in second["requirements"]


def test_brand_substring_inside_unknown_word_is_not_a_constraint():
    context = update_from_message(blank_context(), "Show sonyx adapters.", None, "message")
    assert not any(item.startswith("Brand:") for item in context["requirements"])


def test_hard_filter_enforces_brand_and_budget_together():
    candidates = [product("sony", "Sony", 120), product("bose", "Bose", 80), product("expensive", "Sony", 220)]
    kept = apply_hard_filters(candidates, budget_max=200, requirements=["Brand: Sony"])
    assert [item["id"] for item in kept] == ["sony"]


def test_budget_update_with_known_category_and_empty_feasible_set_reports_no_match():
    common = dict(
        message="Actually lower my budget to $10.", action="message",
        interpretation=SimpleNamespace(turn_goal="budget_update"), primary=None, alternatives=[product("hidden", "Sony")],
        no_product_explanation=None, action_status=None,
    )
    assert classify_reply_type(intent=ShoppingIntent(SOUNDBAR), **common) == NO_MATCH
    assert classify_reply_type(intent=ShoppingIntent(UNKNOWN), **common) == BUDGET_UPDATE


def test_find_a_product_with_empty_feasible_set_reports_no_match():
    reply = classify_reply_type(
        message="Find a Sony soundbar under $10.", action="message", intent=ShoppingIntent(SOUNDBAR),
        interpretation=SimpleNamespace(turn_goal="general"), primary=None, alternatives=[product("hidden", "Sony")],
        no_product_explanation=None, action_status=None,
    )
    assert reply == NO_MATCH

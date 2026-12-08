import json

from apps.api.app.harness.agent_llm import serialize_model_payload
from apps.api.app.services.product_relevance import ShoppingIntent


def test_model_payload_serializes_real_shopping_intent_context_shape():
    payload = {
        "context": {"product_intent": ShoppingIntent("soundbar", query="soundbar")},
        "tool_results": [{"tool": "search_products", "result": {"products": []}}],
    }
    encoded = serialize_model_payload(payload)
    decoded = json.loads(encoded)
    assert decoded["context"]["product_intent"] == {
        "kind": "soundbar", "query": "soundbar", "reject_reason": None,
    }


def test_model_payload_serializes_nested_sets_without_stringifying_container():
    decoded = json.loads(serialize_model_payload({"ids": {"a", "b"}}))
    assert sorted(decoded["ids"]) == ["a", "b"]

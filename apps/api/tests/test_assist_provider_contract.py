import asyncio

import pytest

from app.harness.model_telemetry import capture_model_calls
from app.services import picki_llm
from app.services.picki_assist import TurnInterpretation, _interpretation_from_payload, _merge_interpretation
from app.services import task_delegation


@pytest.mark.parametrize("content", ["[]", "```json\n[]\n```", '"unstructured"'])
def test_assist_json_requires_an_object(monkeypatch, content):
    async def response(*args, **kwargs):
        return content

    monkeypatch.setattr(picki_llm, "_raw_chat", response)
    assert asyncio.run(picki_llm.chat_json("Give me JSON", "Public catalog example")) is None


def test_wrong_provider_shape_keeps_known_products_and_constraints():
    baseline = TurnInterpretation(
        turn_goal="research",
        search_query="speaker",
        reference_product_ids=["B07GVWH35S"],
        hard_constraints=["USB power"],
    )
    result = _interpretation_from_payload({
        "turn_goal": 2,
        "search_query": {"unsupported": True},
        "reference_product_ids": [{}],
        "use_cases": "desk",
        "hard_constraints": [{"unknown": []}],
        "soft_preferences": [{"priority": "value"}, "Clear dialogue"],
        "response_depth": ["DEEP"],
    }, baseline)
    assert result.turn_goal == "research"
    assert result.search_query == "speaker"
    assert result.reference_product_ids == ["B07GVWH35S"]
    assert result.hard_constraints == ["USB power"]
    assert result.use_cases == []
    assert result.soft_preferences == ["Clear dialogue"]


@pytest.mark.parametrize("goal", ["save", "cart", "preference_update"])
def test_model_only_actions_cannot_turn_a_catalog_question_into_a_write(goal):
    baseline = TurnInterpretation(turn_goal="reviews", reference_product_ids=["B0BGNG1294"])
    llm = TurnInterpretation(turn_goal=goal, reference_product_ids=["B07GVWH35S"], source="llm")
    assert _merge_interpretation(baseline, llm).turn_goal == "reviews"


def test_invalid_provider_response_is_failure_and_assist_can_fall_back(monkeypatch):
    monkeypatch.setenv("PICKI_MODEL_API_KEY", "test-token")
    monkeypatch.setenv("PICKI_MODEL_BASE_URL", "https://model.example.test/v1")
    monkeypatch.setenv("LLM_MODE", "real")

    async def response(*args, **kwargs):
        return {"choices": [{"message": {"content": [{"type": "unknown"}]}}]}

    monkeypatch.setattr(picki_llm, "post_json_with_rate_limit", response)
    with capture_model_calls() as calls:
        assert asyncio.run(picki_llm.chat_json("Give me JSON", "Public catalog example")) is None
    assert [call["status"] for call in calls] == ["error"]


@pytest.mark.parametrize("message, expected", [
    ("Keep me posted when Amazon Basics HDMI Cable is below $10.", {}),
    ("Keep me posted when Amazon Basics HDMI Cable, 10 foot, is below $10 from Amazon, refurbished only.", {
        "merchant": "Amazon", "variant": "10 foot", "condition": "refurbished",
    }),
])
def test_model_task_constraints_require_explicit_user_evidence(monkeypatch, message, expected):
    async def proposal(*args, **kwargs):
        return {"tool_calls": [{"name": "propose_shopping_task", "arguments": {
            "kind": "price_tracking", "name": "Amazon Basics HDMI Cable",
            "merchant": "Amazon", "variant": "10 foot", "condition": "refurbished",
        }}]}

    monkeypatch.setattr(task_delegation, "llm_allowed", lambda: True)
    monkeypatch.setattr(task_delegation.AgentModelClient, "propose_background_task", proposal)
    plan = asyncio.run(task_delegation.model_task_plan(message))
    fields = plan.model_dump(exclude_none=True, exclude={"kind", "name"})
    assert fields == expected

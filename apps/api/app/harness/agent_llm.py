from __future__ import annotations

import json
import os
import re
import time
from dataclasses import asdict, is_dataclass
from datetime import date, datetime
from enum import Enum
from typing import Any

import httpx

from .model_telemetry import record_model_call, reserve_model_call
from .model_http import http_status_from_error, post_json_with_rate_limit
from .phase_telemetry import timed_phase
from .policy import execution_policy


def _json_default(value: Any) -> Any:
    if is_dataclass(value) and not isinstance(value, type):
        return asdict(value)
    if hasattr(value, "model_dump"):
        return value.model_dump()
    if isinstance(value, (set, frozenset)):
        return sorted(value)
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, Enum):
        return value.value
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


def serialize_model_payload(value: Any) -> str:
    return json.dumps(value, default=_json_default, ensure_ascii=False)


def model_config() -> dict[str, Any]:
    api_key = os.getenv("PICKI_MODEL_API_KEY") or os.getenv("LLM_API_KEY")
    base_url = (os.getenv("PICKI_MODEL_BASE_URL") or os.getenv("LLM_BASE_URL") or "").rstrip("/")
    model = os.getenv("PICKI_MODEL_NAME") or os.getenv("LLM_MODEL", "gpt-4.1-mini")
    max_rounds = int(os.getenv("PICKI_MAX_TOOL_ROUNDS", "3"))
    temperature = float(os.getenv("PICKI_MODEL_TEMPERATURE", "0.3"))
    provider = os.getenv("PICKI_MODEL_PROVIDER", "openai-compatible")
    return {"api_key": api_key, "base_url": base_url, "model": model, "max_rounds": max(1, min(max_rounds, 3)), "temperature": temperature, "provider": provider}


def agent_mode() -> str:
    return {
        "rule-only": "deterministic",
        "model-driven": "model",
        "hybrid-assist": "assist",
    }[execution_policy().name]


def llm_allowed() -> bool:
    if agent_mode() == "deterministic":
        return False
    from ..services.picki_llm import llm_configured
    return bool(llm_configured())


class AgentModelClient:
    async def propose_background_task(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]]) -> dict[str, Any]:
        if not llm_allowed():
            return {"tool_calls": []}
        return await self._model_plan(messages, tools)

    async def plan_tool_calls(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        context: dict[str, Any],
        prior_results: list[dict[str, Any]],
    ) -> dict[str, Any]:
        if execution_policy().model_tool_planning and llm_allowed():
            return await self._model_plan(messages, tools)
        return deterministic_plan(context, prior_results)

    async def finalize_structured(
        self,
        context: dict[str, Any],
        tool_results: list[dict[str, Any]],
    ) -> dict[str, Any]:
        if execution_policy().model_response and llm_allowed():
            return await self._model_finalize(context, tool_results)
        return deterministic_structured(context, tool_results)

    async def _model_plan(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]]) -> dict[str, Any]:
        cfg = model_config()
        if not reserve_model_call():
            record_model_call(provider="openai-compatible", model=cfg["model"], operation="tool_plan", status="error", latency_ms=0, error_type="ModelCallCapExceeded")
            raise RuntimeError("Model call cap exceeded")
        payload = {"model": cfg["model"], "messages": messages, "tools": tools, "tool_choice": "auto", "temperature": cfg["temperature"]}
        headers = {"authorization": f"Bearer {cfg['api_key']}", "content-type": "application/json"}
        started = time.perf_counter()
        try:
            timeout = float(os.getenv("PICKI_MODEL_TIMEOUT_SECONDS", "20"))
            async with httpx.AsyncClient(timeout=timeout) as client:
                data = await post_json_with_rate_limit(
                    client, f"{cfg['base_url']}/chat/completions", payload=payload, headers=headers,
                    **_rate_limit_options(cfg, "tool_plan"),
                )
            record_model_call(provider=cfg["provider"], model=cfg["model"], operation="tool_plan", status="success", latency_ms=(time.perf_counter() - started) * 1000, usage=data.get("usage") or {})
        except Exception as exc:
            record_model_call(provider=cfg["provider"], model=cfg["model"], operation="tool_plan", status="error", latency_ms=(time.perf_counter() - started) * 1000, error_type=type(exc).__name__, http_status=http_status_from_error(exc))
            raise
        with timed_phase("tool_call_parse"):
            message = data["choices"][0]["message"]
            calls = []
            for call in message.get("tool_calls") or []:
                fn = call.get("function") or {}
                args_raw = fn.get("arguments") or "{}"
                if isinstance(args_raw, dict):
                    args = args_raw
                else:
                    try:
                        args = json.loads(args_raw)
                    except json.JSONDecodeError:
                        args = {}
                calls.append({"name": fn.get("name"), "arguments": args})
        return {"tool_calls": calls, "raw": data}

    async def _model_finalize(self, context: dict[str, Any], tool_results: list[dict[str, Any]]) -> dict[str, Any]:
        cfg = model_config()
        if not reserve_model_call():
            record_model_call(provider="openai-compatible", model=cfg["model"], operation="structured_finalize", status="error", latency_ms=0, error_type="ModelCallCapExceeded")
            raise RuntimeError("Model call cap exceeded")
        with timed_phase("tool_result_serialization", actual_type=type(context.get("product_intent")).__name__, expected_type="JSON-serializable mapping"):
            serialized_input = serialize_model_payload({"context": context, "tool_results": tool_results})[:12000]
        prompt = {
            "model": cfg["model"],
            "messages": [
                {
                    "role": "system",
                    "content": (
                        "Return JSON only with keys: message, direct_recommendation, product_highlights, "
                        "technical_specifications, price_value_analysis, customer_review_summary, product_comparisons, "
                        "important_drawbacks, suggested_follow_up_questions, proposed_actions. "
                        "Use catalog facts from tool results only. Write generated messages and labels in English, "
                        "preserving product names and any quoted user wording."
                    ),
                },
                {"role": "user", "content": serialized_input},
            ],
            "response_format": {"type": "json_object"},
            "temperature": cfg["temperature"],
        }
        headers = {"authorization": f"Bearer {cfg['api_key']}", "content-type": "application/json"}
        started = time.perf_counter()
        try:
            timeout = float(os.getenv("PICKI_MODEL_TIMEOUT_SECONDS", "25"))
            async with httpx.AsyncClient(timeout=timeout) as client:
                data = await post_json_with_rate_limit(
                    client, f"{cfg['base_url']}/chat/completions", payload=prompt, headers=headers,
                    **_rate_limit_options(cfg, "structured_finalize"),
                )
            record_model_call(provider=cfg["provider"], model=cfg["model"], operation="structured_finalize", status="success", latency_ms=(time.perf_counter() - started) * 1000, usage=data.get("usage") or {})
        except Exception as exc:
            record_model_call(provider=cfg["provider"], model=cfg["model"], operation="structured_finalize", status="error", latency_ms=(time.perf_counter() - started) * 1000, error_type=type(exc).__name__, http_status=http_status_from_error(exc))
            raise
        content = data["choices"][0]["message"]["content"]
        with timed_phase("structured_output_parse", actual_type=type(content).__name__, expected_type="JSON string"):
            try:
                return json.loads(content)
            except json.JSONDecodeError:
                return {"message": content}


def _rate_limit_options(cfg: dict[str, Any], operation: str) -> dict[str, Any]:
    def on_retry(event: dict[str, Any]) -> None:
        record_model_call(
            provider=cfg["provider"], model=cfg["model"], operation=operation,
            status="retry", latency_ms=0, error_type=event["error_type"],
            attempt=event["attempt"], http_status=event.get("http_status"), wait_ms=event["wait_ms"],
        )

    return {
        "max_retries": int(os.getenv("PICKI_MODEL_MAX_RETRIES", "5")),
        "base_delay": float(os.getenv("PICKI_MODEL_RETRY_BASE_SECONDS", "1")),
        "max_delay": float(os.getenv("PICKI_MODEL_RETRY_MAX_SECONDS", "30")),
        "min_interval": float(os.getenv("PICKI_MODEL_MIN_INTERVAL_SECONDS", "0")),
        "on_retry": on_retry,
    }


def deterministic_plan(context: dict[str, Any], prior_results: list[dict[str, Any]]) -> dict[str, Any]:
    message = (context.get("user_message") or "").lower()
    focus = context.get("focus_product_ids") or []
    executed = {item.get("tool") for item in prior_results}
    calls: list[dict[str, Any]] = []
    if "get_cart" not in executed and ("cart" in message or "my picks" in message):
        calls.append({"name": "get_cart", "arguments": {}})
    if focus and "get_product_details" not in executed:
        calls.append({"name": "get_product_details", "arguments": {"product_ids": focus[:3]}})
    from ..services.product_relevance import search_query_for_intent

    intent = context.get("product_intent")
    interpretation = context.get("interpretation")
    budget_update = getattr(interpretation, "turn_goal", None) == "budget_update"
    cheaper_intent = any(token in message for token in ("cheaper", "overpay", "less expensive", "affordable"))
    if (cheaper_intent or budget_update) and "search_products" not in executed:
        query = getattr(interpretation, "search_query", None)
        if not query:
            query = search_query_for_intent(intent, context.get("user_message") or "") if intent else (context.get("user_message") or "hdmi cable")
        calls.append({"name": "search_products", "arguments": {"query": query, "filters": {}}})
    if focus and any(token in message for token in ("review", "customer", "feedback")) and "get_product_reviews" not in executed:
        calls.append({"name": "get_product_reviews", "arguments": {"product_ids": focus[:2]}})
    if "get_user_preferences" not in executed and any(token in message for token in ("taste", "preference", "usually", "remember")):
        calls.append({"name": "get_user_preferences", "arguments": {}})
    if "compare" in message and len(focus) >= 2 and "compare_products" not in executed:
        calls.append({"name": "compare_products", "arguments": {"product_ids": focus[:4], "criteria": ["price", "rating"]}})
    if "search_products" not in executed and not focus and len(message) > 4:
        query = search_query_for_intent(intent, context.get("user_message") or "") if intent else context.get("user_message")
        calls.append({"name": "search_products", "arguments": {"query": query, "filters": {}}})
    if not calls and focus and "get_product_reviews" not in executed:
        calls.append({"name": "get_product_reviews", "arguments": {"product_ids": focus[:1]}})
    if not calls and not focus:
        calls.append({"name": "search_products", "arguments": {"query": context.get("user_message") or "home audio", "filters": {}}})
    return {"tool_calls": calls[:2]}


def deterministic_structured(context: dict[str, Any], tool_results: list[dict[str, Any]]) -> dict[str, Any]:
    message = context.get("user_message") or ""
    products = []
    comparison = None
    reviews_available = False
    for block in tool_results:
        if block.get("tool") == "search_products":
            products = (block.get("result") or {}).get("products") or []
        if block.get("tool") == "get_product_details":
            products = (block.get("result") or {}).get("products") or products
        if block.get("tool") == "compare_products":
            comparison = block.get("result")
        if block.get("tool") == "get_product_reviews":
            for item in (block.get("result") or {}).get("items") or []:
                if item.get("available"):
                    reviews_available = True
    primary = products[0] if products else None
    concise = len(message.split()) <= 8 and not comparison
    highlights = []
    specs = []
    drawbacks = []
    if primary:
        highlights.extend([str(item) for item in (primary.get("features") or [])[:3]])
        specs.extend([f"{key}: {value}" for key, value in (primary.get("details") or {}).items()][:4])
        if primary.get("reference_price") is None:
            drawbacks.append("Catalog reference price is unavailable.")
    review_summary = None
    if reviews_available:
        review_summary = "Review excerpts are available from the catalog for this product."
    else:
        review_summary = "Customer review text is unavailable or limited in the catalog."
    price_line = None
    if primary and primary.get("reference_price") is not None:
        price_line = f"Catalog reference price is ${float(primary['reference_price']):.2f}."
    elif comparison and comparison.get("price_delta_first_vs_second") is not None:
        delta = comparison["price_delta_first_vs_second"]
        price_line = f"Reference price difference between the first two items is ${abs(delta):.2f} ({'lower' if delta < 0 else 'higher'} for the first item)."
    direct = None
    if primary:
        direct = f"My current pick from verified catalog data is {primary.get('title')}."
    if comparison:
        direct = comparison.get("verdict")
    body = direct or (f"Here is what I found in the catalog for: {message}" if message else "Tell me what you are shopping for.")
    if concise:
        return {
            "message": body,
            "direct_recommendation": direct,
            "customer_review_summary": review_summary if "review" in message.lower() else None,
            "price_value_analysis": price_line,
            "product_highlights": highlights[:2],
            "technical_specifications": [],
            "important_drawbacks": drawbacks[:1],
            "suggested_follow_up_questions": [],
            "proposed_actions": [],
        }
    return {
        "message": body,
        "direct_recommendation": direct,
        "product_highlights": highlights,
        "technical_specifications": specs,
        "price_value_analysis": price_line,
        "customer_review_summary": review_summary,
        "product_comparisons": comparison.get("verdict") if comparison else None,
        "important_drawbacks": drawbacks,
        "suggested_follow_up_questions": ["Want a cheaper option?", "Should I compare two picks?", "Add this to your cart?"],
        "proposed_actions": [],
    }


def parse_fallback_tool_calls(text: str) -> list[dict[str, Any]]:
    match = re.search(r"\{.*\}", text, re.S)
    if not match:
        return []
    try:
        payload = json.loads(match.group(0))
    except json.JSONDecodeError:
        return []
    calls = payload.get("tool_calls")
    if not isinstance(calls, list):
        return []
    out = []
    for call in calls:
        if isinstance(call, dict) and call.get("name"):
            out.append({"name": call["name"], "arguments": call.get("arguments") or {}})
    return out

from __future__ import annotations

import re
import secrets
import time
from typing import Any

from ..schemas import HarnessRequest, HarnessResponse, PickiComposerTool
from ..services import products as product_service
from ..services.conversation_context import load_context
from ..services.picki_assist import (build_evidence_packet, build_validated_plan, compose_grounded_answer,
                                    interpret_shopping_turn, supported_comparison_facts, validate_tool_plan)
from ..services.picki_response import compose_pick_response, pick_response_mode
from ..services.shopping_compare import is_direct_comparison
from ..services.personalized_rerank import personalized_rerank
from ..services.product_relevance import (
    DISPLAY_MONITOR,
    apply_hard_filters,
    detect_shopping_intent,
    filter_products_for_intent,
    no_match_message,
    product_matches_intent,
    search_query_for_intent,
)
from ..services.shopping_conversation_state import (
    append_turn,
    apply_interpretation_to_state,
    load_shopping_state,
    resolve_product_references,
)
from ..services.taste_consolidator import taste_use_in_recommendations
from ..services.taste_learning import process_turn as process_taste_turn
from .agent_context import build_agent_context, planner_messages
from .actions import execute_proposal, save_to_saved_and_cart
from .agent_evidence import build_product_evidence, sanitize_structured, validate_structured_claims
from .agent_llm import AgentModelClient, agent_mode, deterministic_structured, llm_allowed, model_config
from .agent_schemas import AgentTurnTrace, ProposedAction, StructuredAgentResponse
from .agent_tools import ShoppingAgentToolRegistry, openai_tool_schemas
from .trace import save_run
from .phase_telemetry import timed_phase
from .policy import execution_policy


def should_generate_grounded_answer(*, use_llm: bool, action_status: dict[str, Any] | None) -> bool:
    return bool(use_llm and not action_status and agent_mode() == "model")


def save_is_persisted(product_id: str, saved_items: list[dict[str, Any]], cart_items: list[dict[str, Any]]) -> bool:
    in_saved = any(item.get("product_id") == product_id for item in saved_items or [])
    in_cart = any(item.get("product_id") == product_id for item in cart_items or [])
    return in_saved and in_cart


class PickiAgentHarness:
    def __init__(self) -> None:
        self.tools = ShoppingAgentToolRegistry()
        self.model = AgentModelClient()

    async def run_legacy(self, request: HarnessRequest) -> HarnessResponse:
        """Preserve legacy DTOs while executing the canonical shopping turn."""
        conversation_id = f"legacy-{request.session_id}"
        if request.candidate_product_ids:
            from ..services.conversation_context import save_context

            context = load_context(conversation_id, request.session_id)
            ids = list(dict.fromkeys(request.candidate_product_ids))[:6]
            context.update({
                "focus_product_ids": ids,
                "shown_product_ids": ids,
                "listed_product_ids": ids[:4],
            })
            save_context(conversation_id, request.session_id, context)
        message = _legacy_message(request)
        payload = await self.run_chat_turn(
            request.session_id,
            conversation_id,
            message,
            request.current_product_id,
        )
        return _legacy_response(payload, request)

    async def run_chat_turn(
        self,
        session_id: str,
        conversation_id: str,
        message: str,
        product_id: str | None,
        *,
        product_ids: list[str] | None = None,
        tool: PickiComposerTool | None = None,
    ) -> dict[str, Any]:
        from ..services import shopping_loop as shopping

        started = time.perf_counter()
        run_id = f"agent-{secrets.token_hex(8)}"
        policy = execution_policy()
        direct_compare = tool == "compare" and is_direct_comparison(message)
        exact_compare = tool == "compare" and 2 <= len(product_ids or []) <= 4
        validated_plan = direct_compare or exact_compare
        trace = AgentTurnTrace(
            run_id=run_id,
            policy=policy.name,
            decision_sources={
                "intent": "llm-assisted" if policy.llm_interpretation else "deterministic-rule",
                "plan": "model-proposed-validated" if policy.model_tool_planning else "deterministic-validated",
                "product_selection": "decision-engine",
                "response": "model-grounded" if policy.model_response else "template",
            },
        )
        tool_blocks: list[dict[str, Any]] = []
        cfg = model_config()
        if validated_plan:
            trace.decision_sources.update(intent="deterministic-rule", plan="deterministic-validated", response="template")
        taste_result = process_taste_turn(session_id, conversation_id, message, "message", product_id)
        shop_state = load_shopping_state(conversation_id, session_id)
        context = build_agent_context(session_id, conversation_id, message, product_id)
        if product_ids:
            context["focus_product_ids"] = product_ids
            context["attached_product_ids"] = product_ids
        session_context = load_context(conversation_id, session_id)
        context["retrieved_taste"] = taste_result.get("retrieved_taste")
        context["session_context"] = session_context
        model_available = llm_allowed()
        use_llm = not validated_plan and model_available
        interpretation = await interpret_shopping_turn(
            message=message,
            product_id=product_id,
            session_context=session_context,
            focus_product_ids=list(context.get("focus_product_ids") or []),
            retrieved_taste=taste_result.get("retrieved_taste") or {},
            shopping_state=shop_state,
            use_llm=use_llm,
            product_ids=product_ids,
            tool=tool,
        )
        if product_ids and interpretation.turn_goal == "compare" and not 2 <= len(product_ids) <= 4:
            interpretation.turn_goal = "clarify"
            interpretation.clarification_needed = "Choose two to four products for a side-by-side comparison."
        if product_ids and len(product_ids) > 1 and interpretation.turn_goal in {"save", "cart"}:
            interpretation.turn_goal = "clarify"
            interpretation.clarification_needed = "Which of the attached products would you like me to add?"
        shop_state = apply_interpretation_to_state(conversation_id, session_id, interpretation, message)
        session_context = load_context(conversation_id, session_id)
        context["session_context"] = session_context
        resolved = resolve_product_references(
            message,
            product_id=product_id,
            shop_state=shop_state,
            session_context=session_context,
            product_ids=product_ids,
        )
        interpretation.reference_product_ids = resolved
        if resolved:
            context["focus_product_ids"] = resolved
        product_intent = interpretation.to_shopping_intent() or detect_shopping_intent(
            message, product_id=product_id, session_context=session_context,
        )
        context["product_intent"] = product_intent
        context["interpretation"] = interpretation
        cart = await self.tools.call(session_id, "get_cart", {}, trace.tool_calls)
        context["cart_count"] = len((cart or {}).get("items") or [])

        action_status = self._maybe_mutate(session_id, conversation_id, interpretation, shop_state, shopping)
        skip_search = interpretation.turn_goal in {"clarify", "save", "cart", "preference_update"} and action_status is not None
        if interpretation.turn_goal == "clarify":
            skip_search = True

        if not skip_search:
            rounds = 0
            while rounds < cfg["max_rounds"]:
                policy = execution_policy()
                if policy.model_tool_planning and not validated_plan:
                    plan = await self.model.plan_tool_calls(
                        planner_messages(context), openai_tool_schemas(), context, trace.tool_calls,
                    )
                    proposed = plan.get("tool_calls") or []
                    trace.model_calls.append({"round": rounds, "tool_calls": proposed})
                else:
                    proposed = build_validated_plan(interpretation, context, trace.tool_calls)
                calls = validate_tool_plan(proposed)
                if not calls:
                    break
                for call in calls:
                    name = call.get("name")
                    if not name:
                        continue
                    try:
                        result = await self.tools.call(session_id, name, call.get("arguments") or {}, trace.tool_calls)
                        tool_blocks.append({"tool": name, "result": result})
                    except Exception as exc:
                        trace.errors.append(f"{name}: {exc}")
                rounds += 1
            self._filter_tool_products(tool_blocks, product_intent)

        structured_raw = (deterministic_structured(context, tool_blocks) if validated_plan
                          else await self.model.finalize_structured(context, tool_blocks))
        evidence_index: dict[str, Any] = {"facts": []}
        previous = None
        if shop_state.focused_product_id:
            found_prev = product_service.get_products([shop_state.focused_product_id])
            previous = found_prev[0] if found_prev else None
        primary_product, alternatives, compare_products = self._select_products(
            message=message,
            interpretation=interpretation,
            product_intent=product_intent,
            tool_blocks=tool_blocks,
            product_id=product_id,
            context=context,
            session_context=session_context,
            shop_state=shop_state,
            retrieved_taste=taste_result.get("retrieved_taste") or {},
            previous=previous,
            action_status=action_status,
        )
        mode = pick_response_mode(message, "message", session_context)
        no_product_msg = None
        if not primary_product and product_intent.kind == DISPLAY_MONITOR:
            no_product_msg = no_match_message(product_intent)
        elif not primary_product and interpretation.turn_goal in {"research", "find_cheaper", "discover_similar"}:
            no_product_msg = no_match_message(product_intent)
        session_for_copy = {**session_context, "_previous_product": previous, "memory_enabled": taste_use_in_recommendations(session_id),
                            "compare_request": message if interpretation.turn_goal == "compare" else ""}
        with timed_phase("response_evidence"):
            composed = compose_pick_response(
                message=message,
                mode=mode,
                intent=product_intent,
                primary=primary_product,
                alternatives=alternatives,
                retrieved_taste=taste_result.get("retrieved_taste") or {},
                session_context=session_for_copy,
                no_product_explanation=no_product_msg,
                interpretation=interpretation,
                action="message",
                action_status=action_status,
                comparison_products=compare_products,
            )
        comparison_winner = (composed.get("comparison_data") or {}).get("winner_product_id")
        if comparison_winner:
            winner = next((product for product in compare_products if product.get("id") == comparison_winner), None)
            if winner:
                primary_product = winner
                alternatives = [product for product in compare_products if product["id"] != comparison_winner]
        price_block = next(
            (block.get("result") for block in reversed(tool_blocks) if block.get("tool") == "get_price_history"),
            None,
        )
        if price_block and price_block.get("items"):
            price_item = price_block["items"][0]
            if price_item.get("current_price") is not None:
                composed["price_value_analysis"] = (
                    f"Catalog price history status: {price_item.get('status')}; current {price_item['current_price']}; "
                    f"90-day average {price_item.get('average_90d')}; 90-day low {price_item.get('lowest_90d')}."
                )
            elif isinstance(price_item.get("reference_price"), (int, float)):
                composed["price_value_analysis"] = (
                    f"Catalog price history status: insufficient. Catalog reference price ${price_item['reference_price']:.2f}. "
                    "Verified historical prices are unavailable."
                )
            if composed.get("price_value_analysis") and (
                price_item.get("current_price") is not None or price_item.get("reference_price") is not None
            ):
                price_fact = {"text": composed["price_value_analysis"], "source": "catalog_price_history"}
                facts = list(composed.get("key_facts") or [])
                if not any(item.get("text") == price_fact["text"] for item in facts if isinstance(item, dict)):
                    facts.append(price_fact)
                composed["key_facts"] = facts[:8]
        if primary_product:
            video_facts = []
            for video in (primary_product.get("videos") or [])[:3]:
                finding = video.get("finding") or video.get("description") or video.get("title") or video.get("name")
                if not finding:
                    continue
                strength = video.get("strength") or video.get("evidenceStrength") or "catalog"
                video_facts.append({"text": f"Video evidence ({strength}): {finding}", "source": "catalog_video"})
            if video_facts:
                facts = list(composed.get("key_facts") or [])
                known = {item.get("text") for item in facts if isinstance(item, dict)}
                facts.extend(item for item in video_facts if item["text"] not in known)
                composed["key_facts"] = facts[:8]
        required_input = (composed.get("comparison_data") or {}).get("required_input")
        complex_compare = (exact_compare and not direct_compare and model_available and not required_input
                           and len(compare_products) >= 2 and interpretation.turn_goal == "compare")
        if complex_compare or should_generate_grounded_answer(use_llm=use_llm, action_status=action_status):
            try:
                comparison = next(
                    (block.get("result") for block in reversed(tool_blocks) if block.get("tool") == "compare_products"),
                    None,
                )
                evidence_packet = build_evidence_packet(
                    user_message=message,
                    interpretation=interpretation,
                    session_context=session_context,
                    retrieved_taste=taste_result.get("retrieved_taste") or {},
                    primary=primary_product,
                    alternatives=alternatives,
                    tool_blocks=tool_blocks,
                    comparison=comparison,
                    no_product_explanation=no_product_msg,
                    compact=complex_compare,
                )
                grounded = await compose_grounded_answer(
                    evidence_packet,
                    response_mode=mode,
                    **({"compact": True} if complex_compare else {}),
                )
                if complex_compare and grounded:
                    excerpts = supported_comparison_facts(grounded, evidence_packet)
                    if excerpts:
                        brief = composed.get("decision_brief") or {}
                        brief["angles"] = excerpts + (brief.get("angles") or [])
                        composed["decision_brief"] = brief
                        trace.decision_sources["response"] = "model-selected-catalog-evidence"
                elif grounded and grounded.get("primary_message"):
                    composed = {**composed, **{k: v for k, v in grounded.items() if v}}
            except Exception as exc:
                trace.errors.append(f"compose_grounded_answer: {exc}")
        if primary_product:
            evidence_index = build_product_evidence(primary_product)
        structured_raw = {**structured_raw, **composed}
        failures = validate_structured_claims(structured_raw, evidence_index)
        trace.evidence_validation_failures.extend(failures)
        structured_raw = sanitize_structured(structured_raw, failures)
        structured_payload = {k: v for k, v in structured_raw.items() if k != "proposed_actions"}
        try:
            structured = StructuredAgentResponse(
                **structured_payload,
                proposed_actions=self._map_proposals(tool_blocks, trace),
            )
        except Exception:
            structured = StructuredAgentResponse(
                message=composed.get("primary_message") or "",
                primary_message=composed.get("primary_message"),
                response_mode=composed.get("response_mode"),
                key_facts=composed.get("key_facts") or [],
                product_refs=composed.get("product_refs") or [],
                suggested_actions=composed.get("suggested_actions") or [],
                response_type=composed.get("response_type"),
                comparison_data=composed.get("comparison_data"),
                clarification_options=composed.get("clarification_options") or [],
                decision_highlight=composed.get("decision_highlight"),
                evidence_status=composed.get("evidence_status"),
                decision_brief=composed.get("decision_brief"),
            )

        if primary_product and context["shopping_intent"].get("recipient") != "gift" and any(
            item.get("catalog_product_id") == primary_product.get("id")
            for item in context.get("owned_products", [])
        ):
            ownership_note = "You recorded this exact product in My Stuff. Consider whether a replacement or an accessory meets this need."
            structured.evidence_notes.append(ownership_note)
            structured.key_facts.insert(0, {"text": ownership_note, "source": "your_inventory"})

        state = shopping.load_session(conversation_id, session_id)
        if taste_result.get("taste_acknowledgement") and composed.get("response_type") == "PREFERENCE_UPDATE":
            text = taste_result["taste_acknowledgement"]
            composed["primary_message"] = text
            composed["message"] = text
            structured.primary_message = text
            structured.message = text
        else:
            text = composed.get("primary_message") or structured.message or "Tell me what you are shopping for."
        if primary_product and primary_product.get("id") and interpretation.turn_goal not in {"clarify"}:
            state["current_product_id"] = primary_product["id"]
            state["alternative_ids"] = [item.get("id") for item in alternatives if item.get("id")]
        payload = shopping._payload(
            conversation_id,
            text,
            primary_product if composed.get("response_type") not in {"CLARIFICATION", "OUT_OF_CATALOG", "GENERAL_FALLBACK"} else None,
            alternatives if composed.get("response_type") not in {"CLARIFICATION", "OUT_OF_CATALOG"} else [],
            state,
            [],
            None,
        )
        with timed_phase("state_update"):
            shopping._persist(conversation_id, session_id, state, "shown", primary_product.get("id") if primary_product else None, product_ids=product_ids)
            if tool == "compare" and structured.comparison_data and structured.decision_brief and len(compare_products) >= 2:
                from ..db import one

                if one("SELECT id FROM picki_conversations WHERE id=? AND session_id=?", (conversation_id, session_id)):
                    comparison = structured.comparison_data
                    saved = shopping.persist_comparison(session_id, compare_products, {
                        "headline": "Picki's take",
                        "verdict": text,
                        "winner_product_id": comparison.get("winner_product_id"),
                        "diffs": comparison.get("rows") or [],
                        "evidence": structured.decision_brief.get("evidence") or [],
                    }, conversation_id=conversation_id)
                    comparison["saved_comparison_id"] = saved["id"]
            append_turn(
                conversation_id,
                session_id,
                user_message=message,
                assistant_message=text,
                product_id=product_id,
                focused_product_id=primary_product.get("id") if primary_product else shop_state.focused_product_id,
                alternative_ids=[item.get("id") for item in alternatives if item.get("id")],
                product_ids=product_ids,
                turn_id=run_id,
            )
        if composed.get("response_type") == "CLARIFICATION":
            ctx = load_context(conversation_id, session_id)
            ctx["pending_clarification"] = {
                "question": text,
                "options": [item.get("label") for item in (composed.get("clarification_options") or [])],
            }
            from ..services.conversation_context import save_context
            save_context(conversation_id, session_id, ctx)
        with timed_phase("final_response"):
            return self._finalize_payload(payload, structured, taste_result, run_id, session_id, message, trace, started)
    def _maybe_mutate(
        self,
        session_id: str,
        conversation_id: str,
        interpretation: Any,
        shop_state: Any,
        shopping: Any,
    ) -> dict[str, Any] | None:
        goal = interpretation.turn_goal
        refs = interpretation.reference_product_ids or []
        target = refs[0] if refs else None
        if goal == "save":
            if not target:
                return {"kind": "save", "saved": False, "ambiguous": True}
            result = save_to_saved_and_cart(session_id, conversation_id, target, "Saved from Picki")
            persisted = bool(result.get("verified"))
            product = product_service.get_products([target]) if target else []
            return {
                "kind": "save",
                "saved": bool(result.get("saved")) and persisted,
                "verified": persisted,
                "product": product[0] if product else None,
            }
        if goal == "cart" and target:
            result = shopping.add_cart_item(session_id, target, conversation_id, "chat")
            product = product_service.get_products([target])
            return {"kind": "cart", "saved": bool(result.get("saved")), "product": product[0] if product else None}
        return None

    def _select_products(
        self,
        *,
        message: str,
        interpretation: Any,
        product_intent: Any,
        tool_blocks: list[dict[str, Any]],
        product_id: str | None,
        context: dict[str, Any],
        session_context: dict[str, Any],
        shop_state: Any,
        retrieved_taste: dict[str, Any],
        previous: dict[str, Any] | None,
        action_status: dict[str, Any] | None,
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]], list[dict[str, Any]]]:
        if action_status and action_status.get("product"):
            return action_status["product"], [], []
        if interpretation.turn_goal == "clarify":
            return None, [], []
        budget = session_context.get("session_budget_max")
        requirements = session_context.get("requirements") or []
        candidates = self._candidates_from_tools(tool_blocks, product_id, context)
        if interpretation.turn_goal in {"research", "find_cheaper", "discover_similar", "budget_update", "general"} or not candidates:
            query = interpretation.search_query or search_query_for_intent(product_intent, message)
            try:
                extra = product_service.repository.search_products(query, None, None)
                extra_full = product_service.get_products([row["id"] for row in extra[:20] if row.get("id")])
                candidates = list({item["id"]: item for item in [*candidates, *extra_full]}.values())
            except Exception:
                candidates = candidates
        candidates = filter_products_for_intent(candidates, product_intent)
        candidates = apply_hard_filters(candidates, budget_max=budget, requirements=requirements)
        if interpretation.turn_goal == "find_cheaper" and previous:
            prev_price = ((previous.get("sourceFields") or {}).get("price"))
            try:
                ceiling = float(prev_price)
            except (TypeError, ValueError):
                ceiling = None
            if ceiling is not None:
                cheaper = []
                for item in candidates:
                    price = (item.get("sourceFields") or {}).get("price")
                    try:
                        amount = float(price)
                    except (TypeError, ValueError):
                        continue
                    if amount < ceiling and item.get("id") != previous.get("id"):
                        cheaper.append(item)
                candidates = cheaper
        ranked = personalized_rerank(
            candidates,
            shopping_context=session_context,
            retrieved_taste=retrieved_taste,
            reference_product=previous,
            goal=interpretation.turn_goal,
        )
        compare_ids = interpretation.reference_product_ids or []
        compare_products = product_service.get_products(compare_ids[:4]) if len(compare_ids) >= 2 else []
        if interpretation.turn_goal == "compare" and len(compare_products) < 2:
            fallback_ids = [item for item in [shop_state.focused_product_id, shop_state.anchor_product_id, *(shop_state.listed_product_ids or [])] if item]
            fallback_ids = list(dict.fromkeys(fallback_ids))[:2]
            if len(fallback_ids) >= 2:
                compare_products = product_service.get_products(fallback_ids)
        if interpretation.turn_goal == "compare" and len(compare_products) >= 2:
            from ..services.picki_reply import _compare_winner
            winner = _compare_winner(compare_products[0], compare_products[1], session_context)
            alternatives = [item for item in compare_products if item.get("id") != winner.get("id")]
            return winner, alternatives, compare_products
        primary = ranked[0] if ranked else None
        if interpretation.turn_goal in {"reviews", "compatibility", "research"} and (product_id or shop_state.focused_product_id):
            focus_id = product_id or shop_state.focused_product_id
            focused = product_service.get_products([focus_id]) if focus_id else []
            if focused:
                primary = focused[0]
        alternatives = [item for item in ranked[1:3] if item.get("id") != (primary or {}).get("id")]
        if primary and not product_matches_intent(primary, product_intent):
            primary = None
        return primary, alternatives, compare_products

    def _candidates_from_tools(self, tool_blocks: list[dict[str, Any]], product_id: str | None, context: dict[str, Any]) -> list[dict[str, Any]]:
        ids: list[str] = list(context.get("attached_product_ids") or [])
        if product_id:
            ids.append(product_id)
        for block in tool_blocks:
            if block.get("tool") not in {"search_products", "get_product_details"}:
                continue
            for product in (block.get("result") or {}).get("products") or []:
                if product.get("id"):
                    ids.append(product["id"])
        ids = list(dict.fromkeys(ids))
        return product_service.get_products(ids) if ids else []

    def _primary_product(self, tool_blocks: list[dict[str, Any]], product_id: str | None, context: dict[str, Any]) -> dict[str, Any] | None:
        ids = list(context.get("focus_product_ids") or [])
        if product_id:
            ids.insert(0, product_id)
        for block in tool_blocks:
            if block.get("tool") == "get_product_details":
                products = (block.get("result") or {}).get("products") or []
                if products:
                    full = product_service.get_products([products[0]["id"]])
                    return full[0] if full else None
        if ids:
            found = product_service.get_products([ids[0]])
            return found[0] if found else None
        for block in tool_blocks:
            if block.get("tool") == "search_products":
                products = (block.get("result") or {}).get("products") or []
                if products:
                    found = product_service.get_products([products[0]["id"]])
                    return found[0] if found else None
        return None

    def _filter_tool_products(self, tool_blocks: list[dict[str, Any]], intent: Any) -> None:
        from .agent_tools import compact_product

        for block in tool_blocks:
            if block.get("tool") != "search_products":
                continue
            result = block.get("result") or {}
            compact = result.get("products") or []
            if not compact:
                continue
            full = product_service.get_products([item["id"] for item in compact if item.get("id")])
            filtered = filter_products_for_intent(full, intent)
            result["products"] = [compact_product(item) for item in filtered[:8]]

    def _alternatives_for_turn(
        self,
        message: str,
        tool_blocks: list[dict[str, Any]],
        primary: dict[str, Any] | None,
        context: dict[str, Any],
        intent: Any,
    ) -> list[dict[str, Any]]:
        alternatives = self._alternatives_from_search(tool_blocks, primary)
        if primary and alternatives:
            return alternatives
        lowered = (message or "").lower()
        if not primary or not any(token in lowered for token in ("cheaper", "overpay", "less expensive")):
            return alternatives
        query = search_query_for_intent(intent, message)
        rows = filter_products_for_intent(product_service.repository.search_products(query, None, None), intent)
        ids = [row["id"] for row in rows if row.get("id") and row["id"] != primary.get("id")][:3]
        if not ids:
            return alternatives
        return product_service.get_products(ids[:2])

    def _alternatives_from_search(self, tool_blocks: list[dict[str, Any]], primary: dict[str, Any] | None) -> list[dict[str, Any]]:
        if not primary:
            return []
        primary_id = primary.get("id")
        ids = []
        for block in tool_blocks:
            if block.get("tool") != "search_products":
                continue
            for product in (block.get("result") or {}).get("products") or []:
                if product.get("id") and product["id"] != primary_id:
                    ids.append(product["id"])
        if not ids:
            return []
        return product_service.get_products(ids[:2])

    def _finalize_payload(
        self,
        payload: dict[str, Any],
        structured: StructuredAgentResponse,
        taste_result: dict[str, Any],
        run_id: str,
        session_id: str,
        message: str,
        trace: AgentTurnTrace,
        started: float,
    ) -> dict[str, Any]:
        payload["structured_response"] = structured.model_dump()
        payload["agent_trace_id"] = run_id
        payload["harness_version"] = trace.harness_version
        payload["response_version"] = trace.response_version
        payload["proposed_actions"] = [item.model_dump() for item in structured.proposed_actions]
        payload["taste_saved"] = taste_result.get("taste_saved")
        if not payload.get("memory_event") and taste_result.get("taste_saved"):
            saved = taste_result["taste_saved"]
            payload["memory_event"] = {"id": saved.get("id"), "label": saved.get("label")}
        payload["conversation_context"] = taste_result.get("conversation_context")
        payload["retrieved_taste"] = taste_result.get("retrieved_taste")
        trace.latency_ms = round((time.perf_counter() - started) * 1000, 2)
        save_run(run_id, session_id, message, "agent_turn", trace.model_dump(), payload)
        return payload

    def _map_proposals(self, tool_blocks: list[dict[str, Any]], trace: AgentTurnTrace) -> list[ProposedAction]:
        proposals: list[ProposedAction] = []
        for block in tool_blocks:
            if block.get("tool") == "propose_cart_update":
                result = block.get("result") or {}
                if result.get("status") != "validated":
                    continue
                proposal = ProposedAction(
                    id=str(result.get("proposal_id")),
                    type="cart_update",
                    summary="Update your cart",
                    payload={"changes": result.get("changes") or []},
                    status="validated",
                )
                proposals.append(proposal)
                trace.proposed_actions.append(proposal.model_dump())
            if block.get("tool") == "propose_preference_update":
                result = block.get("result") or {}
                if result.get("status") != "validated":
                    continue
                proposal = ProposedAction(
                    id=str(result.get("proposal_id")),
                    type="preference_update",
                    summary="Save a shopping preference",
                    payload={"preferences": result.get("preferences") or []},
                    status="validated",
                )
                proposals.append(proposal)
                trace.proposed_actions.append(proposal.model_dump())
        return proposals


def _legacy_message(request: HarnessRequest) -> str:
    if request.message.strip():
        return request.message.strip()
    return {
        "recommend": "Recommend the best matching product.",
        "preference_update": "Update my shopping preference.",
        "compare": "Compare the current products.",
        "decide": "Help me decide between the current products.",
        "price_check": "Check the catalog price for this product.",
        "product_question": "Answer my question about this product.",
    }[request.action]


def _legacy_evidence(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "type": "details",
        "title": str(item.get("title") or item.get("source") or "Catalog evidence"),
        "detail": str(item.get("body") or item.get("claim") or item.get("field") or ""),
        "source": str(item.get("source") or "catalog"),
        "strength": "strong" if item.get("availability") == "verified" else "medium",
    }


def _legacy_item(card: dict[str, Any] | None, structured: dict[str, Any]) -> dict[str, Any] | None:
    if not card or not card.get("product"):
        return None
    product = card["product"]
    reasons = card.get("why_for_you") or []
    if isinstance(reasons, str):
        reasons = [reasons]
    caution = card.get("one_caution")
    brief = structured.get("decision_brief") or {}
    evidence_rows = [_legacy_evidence(item) for item in (brief.get("evidence") or [])[:5]]
    evidence_rows.extend(
        _legacy_evidence(
            {**fact, "title": fact.get("title") or "Verified fact", "body": fact.get("text") or fact.get("body"), "availability": "verified"}
            if isinstance(fact, dict)
            else {"title": "Verified fact", "body": fact, "source": "catalog", "availability": "verified"}
        )
        for fact in (structured.get("key_facts") or [])[:5]
    )
    risk_rows = [_legacy_evidence(item) for item in (brief.get("angles") or [])[:3]]
    if caution:
        risk_rows.insert(0, _legacy_evidence({"title": "Buying check", "body": caution, "source": "catalog"}))
    regret = str(brief.get("change_condition") or caution or "The recommendation may change if your requirements change.")
    return {
        "product": product,
        "score": card.get("score", 0),
        "role": card.get("role", "primary"),
        "reasons": reasons,
        "cautions": [caution] if caution else [],
        "regretGuard": regret,
        "priceAnalysis": {
            "status": card.get("price_label") or "Catalog reference price",
            "explanation": structured.get("price_value_analysis") or (f"Catalog reference price: {card.get('reference_price')}" if card.get("reference_price") is not None else "Reference price unavailable."),
        },
        "evidence": evidence_rows,
        "relevantRisks": risk_rows,
        "evidence_fusion": {"status": structured.get("evidence_status"), "items": evidence_rows},
        "risk": {"caution": caution, "change_condition": brief.get("change_condition")},
    }


def _legacy_response(payload: dict[str, Any], request: HarnessRequest) -> HarnessResponse:
    structured = payload.get("structured_response") or {}
    primary = _legacy_item(payload.get("active_pick"), structured)
    alternatives = []
    for card in payload.get("alternatives") or []:
        item = _legacy_item({**card, "role": "alternative"}, structured)
        if item:
            alternatives.append(item)
    trace_id = str(payload.get("agent_trace_id") or f"legacy-{secrets.token_hex(8)}")
    product = primary.get("product") if primary else {}
    brief = structured.get("decision_brief") or {}
    switch_product = (alternatives[0] if alternatives else primary or {}).get("product")
    switches = [
        {
            "condition": str(item.get("label") or item.get("message") or "Requirements change"),
            "new_primary": switch_product,
            "reason": str(item.get("message") or brief.get("change_condition") or "Re-evaluate the current pick."),
        }
        for item in (brief.get("switches") or [])
        if switch_product
    ]
    return HarnessResponse(
        run_id=trace_id,
        intent={"action": request.action},
        primary=primary,
        alternatives=alternatives,
        evidence={"status": structured.get("evidence_status")} if structured else {},
        regret_guard=str(brief.get("change_condition") or (primary or {}).get("regretGuard") or ""),
        switch_conditions=switches,
        clarification=payload.get("message") if not primary else None,
        fallback_used=False,
        trace_id=trace_id,
        excluded_products=[],
        evidence_summary=str(payload.get("message") or ""),
        missing_information=[],
        data_updated_at=str(product.get("dataUpdatedAt") or "2026-08-06"),
        used_preferences=[],
    )


def execute_confirmed_action(session_id: str, action: dict[str, Any]) -> dict[str, Any]:
    proposal_id = str(action.get("proposal_id") or action.get("id") or "")
    if not proposal_id:
        return {"status": "failed", "reason": "A server-issued proposal_id is required."}
    return execute_proposal(session_id, proposal_id)

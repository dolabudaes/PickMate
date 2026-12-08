"""Compose existing plan, comparison, watch and reminder operations in one transaction."""
import re
from hashlib import sha256

from fastapi import HTTPException
from pydantic import ValidationError

from ..db import decode_json, encode_json
from ..shopping_planner import create_plan
from ..task_store import create_task, owned, public, transaction
from .decision_brief import compose_decision_brief
from .planner_draft import build_home_audio_plan
from .products import get_products
from .shopping_loop import persist_comparison
from .task_delegation import constraint_fields, reminder_fields


PLAN_REQUEST = re.compile(r"\b(?:plan (?:a |my )?|set up )home audio\b", re.I)
COMPARE_REQUEST = re.compile(r"\bcompare\b", re.I)
WATCH_REQUEST = re.compile(r"\b(?:watch|track|monitor)\s+(?:their|the|those)\b", re.I)
REMIND_REQUEST = re.compile(r"\bremind me\b", re.I)


def plan_compare_watch(session_id, conversation_id, message, product_ids, timezone_name):
    plan_word = PLAN_REQUEST.search(message)
    compare_word = COMPARE_REQUEST.search(message)
    watch_word = WATCH_REQUEST.search(message)
    reminder_word = REMIND_REQUEST.search(message)
    if not all((plan_word, compare_word, watch_word, reminder_word)):
        return None
    if not (plan_word.start() < compare_word.start() < watch_word.start() < reminder_word.start()):
        return None
    if not conversation_id:
        return {"status": "clarification", "message": "Open a Picki conversation to keep the plan and tasks together."}
    draft = build_home_audio_plan(session_id, message[:compare_word.start()], product_ids)
    if draft is None or not any(len(item.candidate_ids) >= 2 for item in draft.items):
        return {"status": "clarification", "message": "Give me a total budget with at least two catalog options to compare."}
    try:
        schedule = reminder_fields(message[reminder_word.start():], timezone_name)
    except ValueError as exc:
        return {"status": "clarification", "message": str(exc)}
    if not schedule.get("due_at"):
        return {"status": "clarification", "message": "When should I remind you to review the plan?"}
    constraints = constraint_fields(message[watch_word.start():reminder_word.start()])
    threshold = {key: constraints[key] for key in ("target_price_minor", "target_exclusive", "threshold_percent") if key in constraints}
    if not threshold:
        threshold = {"threshold_percent": 5}
    stable = sha256(encode_json([session_id, conversation_id, " ".join(message.casefold().split())]).encode()).hexdigest()
    comparison_id = f"cmp-{stable[:24]}"
    group_id = f"audio-plan:{stable}"
    try:
        with transaction(write=True) as conn:
            row = conn.execute("SELECT state_json FROM picki_conversations WHERE id=? AND session_id=?",
                               (conversation_id, session_id)).fetchone()
            if row is None or decode_json(row[0], {}).get("archivedAt"):
                raise HTTPException(404, "Conversation not found.")
            plan = create_plan(session_id, draft, idempotency_key=group_id, conn=conn)
            item = next(item for item in plan["items"] if len(item["candidate_ids"]) >= 2)
            prior = conn.execute("SELECT product_ids FROM agent_tasks WHERE session_id=? AND idempotency_key=?",
                                 (session_id, f"{group_id}:watch")).fetchone()
            ids = decode_json(prior[0], []) if prior else item["candidate_ids"][:3]
            products = get_products(ids)
            if len(products) < 2:
                raise HTTPException(422, "The compared catalog products are no longer available.")
            budget = plan["budget_minor"]
            brief = compose_decision_brief(products=products,
                shopping_context={"compare_request": "Compare by price", "session_budget_max": budget / 100 if budget else None})
            compare = brief["comparison_data"]
            if not conn.execute("SELECT 1 FROM comparisons WHERE id=? AND session_id=?", (comparison_id, session_id)).fetchone():
                persist_comparison(session_id, products, {"headline": "Home audio options", "verdict": brief["message"],
                    "winner_product_id": compare.get("winner_product_id"), "diffs": compare["rows"],
                    "evidence": brief["decision_brief"]["evidence"]}, conversation_id=conversation_id, conn=conn, comparison_id=comparison_id)
            compare["saved_comparison_id"] = comparison_id
            watch = create_task(session_id, {"kind": "price_tracking", "product_ids": ids,
                "idempotency_key": f"{group_id}:watch", **threshold}, conn=conn, conversation_id=conversation_id, task_group_id=group_id)
            reminder = create_task(session_id, {"kind": "reminder", "title": f"Review {plan['name']}",
                "idempotency_key": f"{group_id}:reminder", **{key: schedule[key] for key in ("due_at", "timezone") if key in schedule}},
                conn=conn, conversation_id=conversation_id, task_group_id=group_id)
            conn.executemany("INSERT OR IGNORE INTO shopping_plan_item_tasks(item_id,task_id) VALUES(?,?)",
                             [(item["id"], watch["id"]), (item["id"], reminder["id"])])
            tasks = [public(owned(conn, session_id, task["id"]), conn) for task in (watch, reminder)]
    except (ValidationError, StopIteration):
        return {"status": "clarification", "message": "Choose a plan with at least two catalog options and a valid future reminder."}
    reason = "I set a 5% price-drop alert." if threshold == {"threshold_percent": 5} else "I saved your watch target."
    return {"status": "created", "message": f"Created the plan, compared {len(products)} options and scheduled your reminder. {reason}",
            "plan_id": plan["id"], "plan_name": plan["name"], "plan_budget_minor": plan["budget_minor"], "plan_currency": plan["currency"],
            "comparison_id": comparison_id, "product_ids": ids, "task": tasks[0], "tasks": tasks, "structured_response": brief}

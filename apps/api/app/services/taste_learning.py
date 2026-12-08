from __future__ import annotations

import re
from typing import Any

from .conversation_context import context_for_api, load_context, save_context, update_from_message
from .taste_consolidator import apply_operations, delete_taste, list_taste, patch_taste
from .taste_extractor import extract_from_turn
from .taste_retriever import retrieve_for_task


_MEMORY_LIST = re.compile(r"(?:(?:show|list) (?:me )?my (?:saved )?(?:shopping )?preferences|what (?:are my preferences|do you remember about (?:me|my (?:shopping )?preferences))|(?:查看|列出|显示)(?:我(?:的)?)?(?:购物)?偏好)[.!?。！？]*", re.I)
_MEMORY_REMOVE = re.compile(r"(?:forget|remove|delete) (?:the |my )?(?:preference|memory)\s+(.+)|(?:删除|忘记)(?:购物)?偏好\s*(.+)", re.I)
_MEMORY_EDIT = re.compile(r"(?:update|change) (?:the |my )?(?:preference|memory)\s+(.+?)\s+to\s+(.+)|(?:更改|更新|修改)(?:购物)?偏好\s*(.+?)\s*(?:为|成)\s*(.+)", re.I)


def manage_chat_preferences(session_id: str, text: str) -> dict[str, Any] | None:
    show = _MEMORY_LIST.fullmatch(text)
    edit = _MEMORY_EDIT.fullmatch(text)
    remove = _MEMORY_REMOVE.fullmatch(text)
    if not (show or edit or remove):
        return None
    preferences = list_taste(session_id)
    if show:
        saved = [item["label"] for item in preferences if item["status"] == "active"]
        return {"status": "updated", "message": "Your saved preferences:\n" + "\n".join(f"• {label}" for label in saved)
                if saved else "You have no saved shopping preferences yet."}
    identifier, replacement = (edit[1] or edit[3], edit[2] or edit[4]) if edit else (remove[1] or remove[2], None)
    normalized = identifier.strip(" .'\"。！？，“”").casefold()
    matches = [item for item in preferences if normalized in (item["id"].casefold(), item["label"].casefold())]
    if len(matches) != 1:
        return {"status": "clarification", "message": "Ask to see your saved preferences, then use the exact label you want to change."}
    item = matches[0]
    if replacement is not None:
        label = replacement.strip(" .'\"。！？，“”")[:100]
        changed = patch_taste(session_id, item["id"], {"label": label, "category": item["category"]}) if label else None
        if changed:
            return {"status": "updated", "message": f"Updated preference to {changed['label']}.", "memory_updated": True}
    elif delete_taste(session_id, item["id"]):
        return {"status": "updated", "message": f"Removed preference {item['label']}.", "memory_updated": True}
    return {"status": "clarification", "message": "I couldn’t change that preference. Check its label in your privacy settings and try again."}


def process_turn(
    session_id: str,
    conversation_id: str,
    message: str,
    action: str,
    product_id: str | None,
) -> dict[str, Any]:
    context = load_context(conversation_id, session_id)
    context = update_from_message(context, message, product_id, action)
    save_context(conversation_id, session_id, context)

    extraction = extract_from_turn(message, action, conversation_id, context)
    taste_events = apply_operations(session_id, extraction.get("operations") or [])

    taste_saved = None
    updated_events = [
        item for item in taste_events
        if item.get("saved") or (item.get("reinforced") and item.get("source_type") == "explicit")
    ]
    if updated_events:
        labels = [str(item.get("label") or "") for item in updated_events if item.get("label")]
        taste_saved = {
            "ids": [str(item.get("id")) for item in updated_events if item.get("id")],
            "id": updated_events[0].get("id"),
            "labels": labels,
            "label": ", ".join(labels),
            "undoable": True,
            "source_type": updated_events[0].get("source_type", "explicit"),
        }
        taste_saved["acknowledgement"] = _acknowledgement(labels[0] if len(labels) == 1 else taste_saved["label"])

    retrieved = retrieve_for_task(
        session_id,
        category_hint=context.get("category_hint"),
        message=message,
        session_context=context,
    )
    return {
        "conversation_context": context_for_api(context, conversation_id),
        "taste_saved": taste_saved,
        "retrieved_taste": retrieved,
        "taste_acknowledgement": taste_saved.get("acknowledgement") if taste_saved else None,
    }


def _acknowledgement(label: str) -> str:
    mapping = {
        "Compatibility first": "I'll prioritize compatibility first, then price, when comparing products for you.",
        "Good value": "I'll prioritize value when comparing suitable products.",
        "Brand isn't a priority": "I'll treat brand as a soft preference, not a requirement.",
        "Value over brand prestige": "I'll prioritize value over brand when comparing suitable products.",
    }
    return mapping.get(label, f"I'll keep this in mind: {label}.")

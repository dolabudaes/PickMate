from __future__ import annotations

import math
import secrets
from sqlite3 import Connection, Row
from typing import Any
from urllib.parse import urlsplit

from ..db import db, decode_json, encode_json, execute, now_iso, one, query
from ..harness.agent_harness import PickiAgentHarness
from ..schemas import PickiComposerTool
from ..services.events import ensure_session
from ..services.products import get_product
from .shopping_primitives import (
    amazon_url,
    blank_session,
    card,
    parse_memory_candidate,
    reference_price,
)

agent_harness = PickiAgentHarness()


async def run_turn(session_id: str, conversation_id: str, message: str, action: str, product_id: str | None, *,
                   product_ids: list[str] | None = None, tool: PickiComposerTool | None = None) -> dict[str, Any]:
    ensure_session(session_id)
    action_message = message.strip() or {
        "cheaper": "Find a cheaper option than the current pick.",
        "different_style": "Show me a different style.",
        "compare": "Compare the current options.",
        "why_this": "Why is this the current pick?",
        "focus": "Focus on this product.",
        "promote": "Use this product as the current pick.",
    }.get(action, "Tell me what you are shopping for.")
    return await agent_harness.run_chat_turn(session_id, conversation_id, message if tool else action_message, product_id,
                                             product_ids=product_ids, tool=tool)


def list_memories(session_id: str) -> list[dict[str, Any]]:
    from .taste_consolidator import list_taste

    return list_taste(session_id)


def forget_memory(session_id: str, memory_id: str) -> dict[str, Any]:
    execute(
        "UPDATE preference_memories SET enabled=0, updated_at=? WHERE session_id=? AND id=?",
        (now_iso(), session_id, memory_id),
    )
    return {"id": memory_id, "enabled": False}


def memory_enabled(session_id: str) -> bool:
    row = one("SELECT memory_enabled FROM shopping_settings WHERE session_id=?", (session_id,))
    if not row:
        return True
    return bool(row["memory_enabled"])


def set_memory_enabled(session_id: str, enabled: bool) -> dict[str, Any]:
    ensure_session(session_id)
    execute(
        "INSERT INTO shopping_settings(session_id, memory_enabled, updated_at) VALUES(?,?,?) "
        "ON CONFLICT(session_id) DO UPDATE SET memory_enabled=excluded.memory_enabled, updated_at=excluded.updated_at",
        (session_id, 1 if enabled else 0, now_iso()),
    )
    return {"memory_enabled": enabled}


def save_pick(session_id: str, conversation_id: str | None, product_id: str, reason: str) -> dict[str, Any]:
    ensure_session(session_id)
    product = get_product(product_id)
    if not product:
        return {"saved": False, "reason": "Product was not found in the catalog."}
    price = (product.get("sourceFields") or {}).get("price")
    pick_id = f"pick-{secrets.token_hex(6)}"
    execute(
        "INSERT INTO saved_picks(id, session_id, product_id, conversation_id, reason, title, price, created_at) "
        "VALUES(?,?,?,?,?,?,?,?) "
        "ON CONFLICT(session_id, product_id) DO UPDATE SET reason=excluded.reason, conversation_id=excluded.conversation_id, title=excluded.title, price=excluded.price",
        (pick_id, session_id, product_id, conversation_id, reason, product.get("name"), price, now_iso()),
    )
    _event(session_id, conversation_id, product_id, "saved")
    return {"saved": True, "product_id": product_id, "title": product.get("name"), "reason": reason}


def list_saved(session_id: str) -> list[dict[str, Any]]:
    rows = query("SELECT * FROM saved_picks WHERE session_id=? ORDER BY created_at DESC", (session_id,))
    return [_saved_pick_payload(row, get_product(row["product_id"])) for row in rows]


def _saved_pick_payload(row: dict[str, Any] | Row, product: dict[str, Any] | None) -> dict[str, Any]:
    return {
        "id": row["id"],
        "product_id": row["product_id"],
        "conversation_id": row["conversation_id"],
        "reason": row["reason"],
        "title": row["title"],
        "price": row["price"],
        "created_at": row["created_at"],
        "product": product,
    }


def conversations_for_product(session_id: str, product_id: str) -> list[dict[str, Any]]:
    rows = query(
        "SELECT c.id, c.title, c.updated_at FROM conversation_products p "
        "JOIN picki_conversations c ON c.id = p.conversation_id AND c.session_id = p.session_id "
        "WHERE p.session_id=? AND p.product_id=? ORDER BY c.updated_at DESC",
        (session_id, product_id),
    )
    return [{"id": row["id"], "title": row["title"], "updated_at": row["updated_at"]} for row in rows]


def conversations_for_products(session_id: str, product_ids: list[str]) -> list[dict[str, Any]]:
    unique = list(dict.fromkeys(item for item in product_ids if item))
    if not unique:
        return []
    placeholders = ",".join("?" for _ in unique)
    rows = query(
        f"SELECT c.id, c.title, c.state_json, c.updated_at, COUNT(DISTINCT p.product_id) AS related_product_count "
        f"FROM conversation_products p JOIN picki_conversations c ON c.id=p.conversation_id AND c.session_id=p.session_id "
        f"WHERE p.session_id=? AND p.product_id IN ({placeholders}) "
        f"GROUP BY c.id, c.title, c.state_json, c.updated_at ORDER BY c.updated_at DESC, related_product_count DESC",
        (session_id, *unique),
    )
    return [{
        "id": row["id"],
        "title": row["title"],
        "updated_at": row["updated_at"],
        "related_product_count": int(row["related_product_count"]),
    } for row in rows if not decode_json(row.get("state_json"), {}).get("archivedAt")]


def create_comparison(session_id: str, product_ids: list[str], *, conversation_id: str | None = None) -> dict[str, Any]:
    from fastapi import HTTPException

    from .shopping_compare import explain_comparison

    if conversation_id is not None:
        conversation = one("SELECT state_json FROM picki_conversations WHERE id=? AND session_id=?", (conversation_id, session_id))
        if not conversation or decode_json(conversation["state_json"], {}).get("archivedAt"):
            raise HTTPException(status_code=404, detail="This conversation could not be found.")
    unique = list(dict.fromkeys(item for item in product_ids if item))
    if len(unique) < 2 or len(unique) > 4:
        raise HTTPException(status_code=400, detail="Select 2 to 4 products to compare.")
    products = [item for item in (get_product(product_id) for product_id in unique) if item]
    if len(products) != len(unique):
        raise HTTPException(status_code=400, detail="A selected product is not available in the current catalog.")
    context = _session_compare_context(session_id, products)
    enabled = memory_enabled(session_id)
    if enabled:
        from .taste_retriever import retrieve_for_task

        retrieved_taste = retrieve_for_task(
            session_id,
            category_hint=context.get("category_hint"),
            message="Compare products in the cart",
            session_context=context,
        )
    else:
        retrieved_taste = {"global": [], "category_specific": [], "session_constraints": {}, "priority_labels": []}
    explained = explain_comparison(
        products,
        shopping_context=context,
        retrieved_taste=retrieved_taste,
        memory_enabled=enabled,
    )
    return persist_comparison(session_id, products, explained, conversation_id=conversation_id)


def persist_comparison(session_id: str, products: list[dict[str, Any]], explained: dict[str, Any], *,
                       conversation_id: str | None = None, conn: Connection | None = None,
                       comparison_id: str | None = None) -> dict[str, Any]:
    from .shopping_compare import snapshot

    winner_id, verdict = explained.get("winner_product_id"), explained["verdict"]
    shots = [snapshot(item) for item in products]
    names = " vs ".join(str(item.get("name") or item.get("id"))[:28] for item in products[:3])
    comparison_id = comparison_id or f"cmp-{secrets.token_hex(6)}"
    ts = now_iso()
    payload = {"snapshots": shots, "explanation": explained}
    write = conn.execute if conn is not None else execute
    write(
        "INSERT INTO comparisons(id, session_id, title, verdict, winner_product_id, conversation_id, products_json, created_at) "
        "VALUES(?,?,?,?,?,?,?,?)",
        (comparison_id, session_id, names, verdict, winner_id, conversation_id, encode_json(payload), ts),
    )
    return _comparison_row({
        "id": comparison_id,
        "title": names,
        "verdict": verdict,
        "winner_product_id": winner_id,
        "conversation_id": conversation_id,
        "products_json": encode_json(payload),
        "created_at": ts,
    })


def list_comparisons(session_id: str) -> list[dict[str, Any]]:
    rows = query("SELECT * FROM comparisons WHERE session_id=? ORDER BY created_at DESC", (session_id,))
    return [_comparison_row(row) for row in rows]


def link_comparison(session_id: str, comparison_id: str, conversation_id: str) -> dict[str, Any]:
    from fastapi import HTTPException

    row = one("SELECT * FROM comparisons WHERE id=? AND session_id=?", (comparison_id, session_id))
    if not row:
        raise HTTPException(status_code=404, detail="This comparison could not be found.")
    execute("UPDATE comparisons SET conversation_id=? WHERE id=? AND session_id=?", (conversation_id, comparison_id, session_id))
    payload = decode_json(row.get("products_json"), {})
    product_ids = [str(item.get("product_id")) for item in (payload.get("snapshots") or []) if item.get("product_id")]
    if product_ids:
        from .conversation_context import load_context, save_context

        context = load_context(conversation_id, session_id)
        context["focus_product_ids"] = product_ids[:4]
        context["compared_product_ids"] = product_ids[:4]
        context["focused_product_id"] = row.get("winner_product_id") or product_ids[0]
        context["shopping_goal"] = "compare"
        save_context(conversation_id, session_id, context)
        for product_id in product_ids:
            execute(
                "INSERT OR IGNORE INTO conversation_products(conversation_id,session_id,product_id,created_at) VALUES(?,?,?,?)",
                (conversation_id, session_id, product_id, now_iso()),
            )
    row["conversation_id"] = conversation_id
    return _comparison_row(row)


def _session_compare_context(session_id: str, products: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    from .shopping_compare import relevant_compare_context

    product_ids = [str(item.get("id")) for item in (products or []) if item.get("id")]
    linked: set[str] = set()
    if product_ids:
        placeholders = ",".join("?" * len(product_ids))
        for row in query(
            f"SELECT conversation_id FROM conversation_products WHERE session_id=? AND product_id IN ({placeholders})",
            (session_id, *product_ids),
        ):
            if row.get("conversation_id"):
                linked.add(str(row["conversation_id"]))
        for row in query(
            f"SELECT p.conversation_id FROM cart_item_provenance p "
            f"JOIN cart_items c ON c.id = p.cart_item_id "
            f"WHERE c.session_id=? AND c.product_id IN ({placeholders}) AND p.conversation_id IS NOT NULL",
            (session_id, *product_ids),
        ):
            linked.add(str(row["conversation_id"]))
        for row in query(
            f"SELECT conversation_id FROM saved_picks WHERE session_id=? AND product_id IN ({placeholders}) AND conversation_id IS NOT NULL",
            (session_id, *product_ids),
        ):
            linked.add(str(row["conversation_id"]))

    conversations: list[dict[str, Any]] = []
    for row in query("SELECT id, title, state_json FROM picki_conversations WHERE session_id=?", (session_id,)):
        ctx_row = one("SELECT context_json FROM conversation_context WHERE conversation_id=?", (row["id"],))
        data = decode_json(ctx_row.get("context_json") if ctx_row else None, {})
        state = decode_json(row.get("state_json"), {})
        if not isinstance(data, dict):
            data = {}
        if not isinstance(state, dict):
            state = {}
        conversations.append({
            "id": row["id"],
            "title": row.get("title") or "",
            "need": state.get("need") or "",
            "requirements": data.get("requirements") or [],
            "devices": data.get("devices") or [],
            "use_cases": data.get("use_cases") or [],
            "goal": data.get("current_priority_override") or state.get("goal"),
            "category_hint": data.get("category_hint"),
            "linked": row["id"] in linked,
        })
    return relevant_compare_context(products or [], conversations)


def _comparison_row(row: dict[str, Any]) -> dict[str, Any]:
    raw = decode_json(row.get("products_json"), [])
    products = raw
    explanation = None
    if isinstance(raw, dict):
        products = raw.get("snapshots") or raw.get("products") or []
        explanation = raw.get("explanation")
    return {
        "id": row["id"],
        "title": row["title"],
        "verdict": row["verdict"],
        "winner_product_id": row.get("winner_product_id"),
        "conversation_id": row.get("conversation_id"),
        "products": products,
        "explanation": explanation,
        "created_at": row["created_at"],
    }


def add_note_memory(session_id: str, label: str) -> dict[str, Any]:
    ensure_session(session_id)
    text = label.strip()[:100]
    if not text or not memory_enabled(session_id):
        return {"saved": False}
    candidate = parse_memory_candidate(text)
    if candidate:
        existing = one(
            "SELECT id, label FROM preference_memories WHERE session_id=? AND facet=? AND value=? AND enabled=1",
            (session_id, candidate["facet"], candidate["value"]),
        )
        if existing:
            return {"id": existing["id"], "label": existing["label"], "saved": False}
        memory_id = f"mem-{secrets.token_hex(6)}"
        ts = now_iso()
        execute(
            "INSERT INTO preference_memories(id, session_id, facet, value, label, scope, confidence, evidence, source, enabled, created_at, updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,1,?,?)",
            (memory_id, session_id, candidate["facet"], candidate["value"], candidate["label"], candidate["scope"], 0.9, text, "explicit", ts, ts),
        )
        return {"id": memory_id, "label": candidate["label"], "saved": True}
    existing = one(
        "SELECT id FROM preference_memories WHERE session_id=? AND facet='note' AND label=? AND enabled=1",
        (session_id, text),
    )
    if existing:
        return {"id": existing["id"], "label": text, "saved": False}
    memory_id = f"mem-{secrets.token_hex(6)}"
    ts = now_iso()
    execute(
        "INSERT INTO preference_memories(id, session_id, facet, value, label, scope, confidence, evidence, source, enabled, created_at, updated_at) "
        "VALUES(?,?,?,?,?,?,?,?,?,1,?,?)",
        (memory_id, session_id, "note", text, text, "personal", 0.9, "Added in My Taste", "explicit", ts, ts),
    )
    return {"id": memory_id, "label": text, "saved": True}


CART_CONVERSATION = (
    "(SELECT conversation_id FROM cart_item_provenance WHERE cart_item_id=c.id "
    "AND conversation_id IS NOT NULL ORDER BY created_at DESC LIMIT 1) AS conversation_id"
)


def list_cart(session_id: str) -> list[dict[str, Any]]:
    rows = query(
        f"SELECT c.id, c.product_id, c.created_at, c.quantity, {CART_CONVERSATION}, "
        "(SELECT source_type FROM cart_item_provenance WHERE cart_item_id=c.id ORDER BY created_at DESC LIMIT 1) AS source_type "
        "FROM cart_items c WHERE c.session_id=? ORDER BY c.created_at DESC",
        (session_id,),
    )
    items = []
    for row in rows:
        product = get_product(row["product_id"])
        price = reference_price(product) if product else None
        merchant, purchase_url = _cart_listing(product) if product else (None, None)
        items.append({
            "id": row["id"],
            "product_id": row["product_id"],
            "conversation_id": row["conversation_id"],
            "source_type": row["source_type"] or "product",
            "created_at": row["created_at"],
            "title": product.get("name") if product else row["product_id"],
            "quantity": row["quantity"],
            "price": price if price is not None and math.isfinite(price) else None,
            "currency": product.get("currency") if product else None,
            "merchant": merchant,
            "purchase_url": purchase_url,
            "product": product,
        })
    return items


def _cart_listing(product: dict[str, Any]) -> tuple[str | None, str | None]:
    url = amazon_url(product)
    if not url:
        return None, None
    try:
        parsed = urlsplit(url)
        host = parsed.hostname
    except ValueError:
        return None, None
    if parsed.scheme != "https" or not host or parsed.username or parsed.password:
        return None, None
    merchant = "Amazon" if host == "amazon.com" or host.endswith(".amazon.com") else host.removeprefix("www.")
    return merchant, url


def add_cart_item(session_id: str, product_id: str, conversation_id: str | None, source_type: str) -> dict[str, Any]:
    ensure_session(session_id)
    product = get_product(product_id)
    if not product:
        return {"saved": False, "reason": "Product was not found in the catalog."}
    linked_conversation = conversation_id if source_type == "chat" and conversation_id else None
    timestamp = now_iso()
    with db() as conn:
        inserted = conn.execute(
            """INSERT INTO cart_items(id, session_id, product_id, created_at) VALUES(?,?,?,?)
               ON CONFLICT(session_id, product_id) DO NOTHING""",
            (f"cart-{secrets.token_hex(6)}", session_id, product_id, timestamp),
        ).rowcount
        cart_id = conn.execute(
            "SELECT id FROM cart_items WHERE session_id=? AND product_id=?", (session_id, product_id),
        ).fetchone()["id"]
        conn.execute(
            "INSERT INTO cart_item_provenance(id, cart_item_id, conversation_id, source_type, created_at) VALUES(?,?,?,?,?)",
            (f"prov-{secrets.token_hex(6)}", cart_id, linked_conversation, source_type or "product", timestamp),
        )
        conn.execute(
            "INSERT INTO interaction_events(id, session_id, conversation_id, product_id, event_type, created_at) VALUES(?,?,?,?,?,?)",
            (f"ix-{secrets.token_hex(6)}", session_id, linked_conversation, product_id, "saved", timestamp),
        )
    return {"saved": True, "id": cart_id, "product_id": product_id, "already": not inserted}


def remove_cart_item(session_id: str, product_id: str) -> dict[str, Any]:
    with db() as conn:
        _delete_cart_row(conn, session_id, product_id)
    return {"removed": product_id}


def _delete_cart_row(conn: Connection, session_id: str, product_id: str) -> None:
    conn.execute(
        "DELETE FROM cart_item_provenance WHERE cart_item_id IN (SELECT id FROM cart_items WHERE session_id=? AND product_id=?)",
        (session_id, product_id),
    )
    conn.execute("DELETE FROM cart_items WHERE session_id=? AND product_id=?", (session_id, product_id))


def set_cart_quantity(session_id: str, product_id: str, quantity: int) -> bool:
    return bool(execute(
        "UPDATE cart_items SET quantity=? WHERE session_id=? AND product_id=?",
        (quantity, session_id, product_id),
    ).rowcount)


def move_cart_item_to_wishlist(session_id: str, product_id: str) -> dict[str, Any] | None:
    product = get_product(product_id)
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        cart = conn.execute(
            f"SELECT c.id, {CART_CONVERSATION} FROM cart_items c WHERE c.session_id=? AND c.product_id=?",
            (session_id, product_id),
        ).fetchone()
        if cart:
            conn.execute(
                "INSERT INTO saved_picks(id, session_id, product_id, conversation_id, reason, title, price, created_at) "
                "VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(session_id, product_id) DO NOTHING",
                (f"pick-{secrets.token_hex(6)}", session_id, product_id, cart["conversation_id"], "Moved from Cart",
                 product.get("name") if product else product_id, reference_price(product) if product else None, now_iso()),
            )
            _delete_cart_row(conn, session_id, product_id)
        saved = conn.execute(
            "SELECT * FROM saved_picks WHERE session_id=? AND product_id=?", (session_id, product_id),
        ).fetchone()
    return _saved_pick_payload(saved, product) if saved else None


def remove_saved(session_id: str, product_id: str) -> dict[str, Any]:
    execute("DELETE FROM saved_picks WHERE session_id=? AND product_id=?", (session_id, product_id))
    return {"removed": product_id}


def load_session(conversation_id: str, session_id: str) -> dict[str, Any]:
    row = one("SELECT state_json FROM shopping_sessions WHERE conversation_id=? AND session_id=?", (conversation_id, session_id))
    if not row:
        return blank_session()
    state = decode_json(row["state_json"], {})
    if not isinstance(state, dict):
        return blank_session()
    return {**blank_session(), **state, "session_id": session_id}


def _payload(conversation_id: str, message: str, primary: dict[str, Any] | None, alternatives: list[dict[str, Any]], state: dict[str, Any], changes: list[str], memory_event: dict[str, Any] | None, apply_personal: bool = True) -> dict[str, Any]:
    style = state.get("style") if apply_personal and state.get("recipient") != "gift" else None
    budget = state.get("budget_max")
    return {
        "conversation_id": conversation_id,
        "message": message,
        "active_pick": card(primary, budget, style) if primary else None,
        "alternatives": [card(item, budget, style) for item in alternatives[:2]],
        "quick_actions": ["cheaper", "different_style", "compare", "why_this"] if primary else [],
        "changed_since_last_pick": changes,
        "memory_event": memory_event,
    }


def _persist(conversation_id: str, session_id: str, state: dict[str, Any], event_type: str, product_id: str | None, *, product_ids: list[str] | None = None) -> None:
    owner = one("SELECT session_id FROM shopping_sessions WHERE conversation_id=?", (conversation_id,))
    if owner and owner.get("session_id") != session_id:
        raise ValueError("Conversation belongs to another session")
    execute(
        "INSERT INTO shopping_sessions(conversation_id, session_id, state_json, updated_at) VALUES(?,?,?,?) "
        "ON CONFLICT(conversation_id) DO UPDATE SET state_json=excluded.state_json, updated_at=excluded.updated_at "
        "WHERE shopping_sessions.session_id=excluded.session_id",
        (conversation_id, session_id, encode_json(state), now_iso()),
    )
    _event(session_id, conversation_id, product_id, event_type)
    linked = [product_id, state.get("current_product_id"), *(state.get("alternative_ids") or []), *(product_ids or [])]
    seen: set[str] = set()
    ts = now_iso()
    for item in linked:
        if not item or item in seen:
            continue
        seen.add(str(item))
        execute(
            "INSERT OR IGNORE INTO conversation_products(conversation_id, session_id, product_id, created_at) VALUES(?,?,?,?)",
            (conversation_id, session_id, str(item), ts),
        )


def _event(session_id: str, conversation_id: str | None, product_id: str | None, event_type: str) -> None:
    execute(
        "INSERT INTO interaction_events(id, session_id, conversation_id, product_id, event_type, created_at) VALUES(?,?,?,?,?,?)",
        (f"ix-{secrets.token_hex(6)}", session_id, conversation_id, product_id, event_type, now_iso()),
    )


def _memory_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "facet": row["facet"],
        "value": row["value"],
        "label": row["label"],
        "scope": row["scope"],
        "source": row["source"],
        "evidence": row["evidence"],
        "enabled": bool(row["enabled"]),
        "updated_at": row["updated_at"],
    }

from __future__ import annotations

import secrets
from typing import Any

from .. import db as app_db
from ..services.products import get_product


def persist_proposal(
    session_id: str,
    action_type: str,
    payload: dict[str, Any],
    conversation_id: str | None = None,
) -> dict[str, Any]:
    proposal_id = f"prop-{secrets.token_hex(6)}"
    ts = app_db.now_iso()
    app_db.execute(
        "INSERT INTO agent_action_proposals(id,session_id,conversation_id,action_type,payload_json,status,result_json,created_at,updated_at) "
        "VALUES(?,?,?,?,?,'validated',NULL,?,?)",
        (proposal_id, session_id, conversation_id, action_type, app_db.encode_json(payload), ts, ts),
    )
    return {"proposal_id": proposal_id, "status": "validated", **payload, "requires_confirmation": True}


def execute_proposal(session_id: str, proposal_id: str) -> dict[str, Any]:
    with app_db.db() as conn:
        claimed = conn.execute(
            "UPDATE agent_action_proposals SET status='executing', updated_at=? "
            "WHERE id=? AND session_id=? AND status='validated'",
            (app_db.now_iso(), proposal_id, session_id),
        )
        conn.commit()
        row_raw = conn.execute(
            "SELECT * FROM agent_action_proposals WHERE id=? AND session_id=?", (proposal_id, session_id)
        ).fetchone()
    if not row_raw:
        return {"status": "failed", "reason": "Proposal was not found for this session."}
    row = dict(row_raw)
    if claimed.rowcount != 1:
        if row["status"] == "executed":
            return app_db.decode_json(row.get("result_json"), {"status": "executed"})
        return {"status": row["status"], "proposal_id": proposal_id}
    payload = app_db.decode_json(row.get("payload_json"), {})
    from ..services import shopping_loop as shopping

    results: list[dict[str, Any]] = []
    try:
        if row["action_type"] == "cart_update":
            for change in payload.get("changes") or []:
                if change.get("action") == "add":
                    results.append(shopping.add_cart_item(session_id, change["product_id"], row.get("conversation_id"), "chat"))
                elif change.get("action") == "remove":
                    results.append(shopping.remove_cart_item(session_id, change["product_id"]))
        elif row["action_type"] == "preference_update":
            for label in payload.get("preferences") or []:
                results.append(shopping.add_note_memory(session_id, label))
        else:
            raise ValueError("Unknown action type")
    except Exception as exc:
        app_db.execute(
            "UPDATE agent_action_proposals SET status='failed', result_json=?, updated_at=? WHERE id=? AND session_id=? AND status='executing'",
            (app_db.encode_json({"status": "failed", "reason": str(exc)}), app_db.now_iso(), proposal_id, session_id),
        )
        return {"status": "failed", "reason": str(exc)}
    result = {"status": "executed", "results": results}
    app_db.execute(
        "UPDATE agent_action_proposals SET status='executed', result_json=?, updated_at=? WHERE id=? AND session_id=? AND status='executing'",
        (app_db.encode_json(result), app_db.now_iso(), proposal_id, session_id),
    )
    return result


def save_to_saved_and_cart(
    session_id: str,
    conversation_id: str | None,
    product_id: str,
    reason: str,
) -> dict[str, Any]:
    """Atomically apply PickMate's composite Save action and verify both stores."""
    product = get_product(product_id)
    if not product:
        return {"saved": False, "verified": False, "product_id": product_id, "reason": "Product was not found in the catalog."}
    ts = app_db.now_iso()
    price = (product.get("sourceFields") or {}).get("price")
    with app_db.db() as conn:
        saved_existing = conn.execute(
            "SELECT id FROM saved_picks WHERE session_id=? AND product_id=?", (session_id, product_id)
        ).fetchone()
        cart_existing = conn.execute(
            "SELECT id FROM cart_items WHERE session_id=? AND product_id=?", (session_id, product_id)
        ).fetchone()
        pick_id = saved_existing["id"] if saved_existing else f"pick-{secrets.token_hex(6)}"
        cart_id = cart_existing["id"] if cart_existing else f"cart-{secrets.token_hex(6)}"
        conn.execute(
            "INSERT INTO saved_picks(id,session_id,product_id,conversation_id,reason,title,price,created_at) "
            "VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(session_id,product_id) DO UPDATE SET "
            "conversation_id=excluded.conversation_id,reason=excluded.reason,title=excluded.title,price=excluded.price",
            (pick_id, session_id, product_id, conversation_id, reason, product.get("name"), price, ts),
        )
        conn.execute(
            "INSERT OR IGNORE INTO cart_items(id,session_id,product_id,created_at) VALUES(?,?,?,?)",
            (cart_id, session_id, product_id, ts),
        )
        if not cart_existing:
            conn.execute(
                "INSERT INTO cart_item_provenance(id,cart_item_id,conversation_id,source_type,created_at) VALUES(?,?,?,?,?)",
                (f"prov-{secrets.token_hex(6)}", cart_id, conversation_id, "chat", ts),
            )
        if not (saved_existing and cart_existing):
            conn.execute(
                "INSERT INTO interaction_events(id,session_id,conversation_id,product_id,event_type,created_at) VALUES(?,?,?,?,?,?)",
                (f"ix-{secrets.token_hex(6)}", session_id, conversation_id, product_id, "saved", ts),
            )
        saved = conn.execute(
            "SELECT 1 FROM saved_picks WHERE session_id=? AND product_id=?", (session_id, product_id)
        ).fetchone()
        cart = conn.execute(
            "SELECT 1 FROM cart_items WHERE session_id=? AND product_id=?", (session_id, product_id)
        ).fetchone()
        verified = bool(saved and cart)
        if not verified:
            raise RuntimeError("Composite save verification failed")
        conn.commit()
    return {
        "saved": True,
        "verified": True,
        "product_id": product_id,
        "already": bool(saved_existing and cart_existing),
    }

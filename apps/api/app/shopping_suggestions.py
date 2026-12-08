from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from hashlib import sha256
from statistics import median

from pydantic import BaseModel

from .db import decode_json, encode_json, execute, one, now_iso
from .services.events import ensure_session
from .task_store import transaction


class ReplenishmentSuggestion(BaseModel):
    id: str
    asset_id: str
    product_name: str
    purchase_count: int
    interval_days: int
    estimated_due_on: date


def install_suggestion_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS shopping_suggestion_settings (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL CHECK(enabled IN (0, 1))
    )""")
    conn.execute("""CREATE TABLE IF NOT EXISTS dismissed_shopping_suggestions (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        suggestion_id TEXT NOT NULL, dismissed_at TEXT NOT NULL,
        PRIMARY KEY (session_id, suggestion_id)
    )""")


def suggestions_enabled(session_id: str) -> bool:
    row = one("SELECT enabled FROM shopping_suggestion_settings WHERE session_id=?", (session_id,))
    return bool(row and row["enabled"])


def set_suggestions_enabled(session_id: str, enabled: bool) -> None:
    ensure_session(session_id)
    execute("""INSERT INTO shopping_suggestion_settings(session_id, enabled) VALUES (?, ?)
        ON CONFLICT(session_id) DO UPDATE SET enabled=excluded.enabled""", (session_id, enabled))


def identity(details):
    if details.get("catalog_product_id"):
        return ("catalog", details["catalog_product_id"])
    if details.get("product_url"):
        return ("link", details["product_url"])
    if details.get("name") and details.get("merchant"):
        return ("manual", *(" ".join((details.get(field) or "").casefold().split())
                            for field in ("name", "model", "merchant")))
    return None


def candidate(key, purchases, today):
    if len(purchases) < 3:
        return None
    days = sorted(purchases)[-4:]
    gaps = [(later - earlier).days for earlier, later in zip(days, days[1:])]
    interval = round(median(gaps))
    if not 7 <= interval <= 365 or any(abs(gap - interval) > max(3, interval // 4) for gap in gaps):
        return None
    due = days[-1] + timedelta(days=interval)
    if not -interval <= (due - today).days <= min(14, max(2, interval // 5)):
        return None
    asset_id, name = purchases[days[-1]]
    suggestion_id = sha256(encode_json([key, days[-1].isoformat()]).encode()).hexdigest()[:32]
    return ReplenishmentSuggestion(id=suggestion_id, asset_id=asset_id, product_name=name,
                                   purchase_count=len(days), interval_days=interval, estimated_due_on=due)


def list_candidates(conn, session_id: str) -> list[ReplenishmentSuggestion]:
    if not conn.execute("SELECT 1 FROM shopping_suggestion_settings WHERE session_id=? AND enabled=1",
                        (session_id,)).fetchone():
        return []
    today = datetime.now(timezone.utc).date()
    assets = conn.execute("""SELECT id, details_json FROM owned_products WHERE session_id=?
        AND json_extract(details_json, '$.purchased_on') BETWEEN ? AND ?
        ORDER BY json_extract(details_json, '$.purchased_on') DESC, created_at DESC, id LIMIT 400""",
        (session_id, (today - timedelta(days=1460)).isoformat(), today.isoformat()))
    scheduled = {row[0] for row in conn.execute("""SELECT asset_id FROM agent_tasks WHERE session_id=?
        AND kind='replenishment' AND status IN ('active', 'blocked', 'failed', 'paused')""", (session_id,))}
    groups = defaultdict(dict)
    managed = set()
    for asset in assets:
        details = decode_json(asset["details_json"], {})
        key = identity(details)
        if key is None:
            continue
        if asset["id"] in scheduled:
            managed.add(key)
        purchased_on = date.fromisoformat(details["purchased_on"])
        groups[key].setdefault(purchased_on, (asset["id"], details["name"]))
    candidates = (candidate(key, purchases, today) for key, purchases in groups.items() if key not in managed)
    return sorted((item for item in candidates if item is not None), key=lambda item: (item.estimated_due_on, item.id))


def shopping_suggestions(session_id: str) -> list[ReplenishmentSuggestion]:
    with transaction() as conn:
        candidates = list_candidates(conn, session_id)
        if not candidates:
            return []
        dismissed = {row[0] for row in conn.execute(
            "SELECT suggestion_id FROM dismissed_shopping_suggestions WHERE session_id=?", (session_id,),
        )}
        return [item for item in candidates if item.id not in dismissed][:5]


def dismiss_shopping_suggestion(session_id: str, suggestion_id: str) -> bool:
    with transaction(write=True) as conn:
        if conn.execute("SELECT 1 FROM dismissed_shopping_suggestions WHERE session_id=? AND suggestion_id=?",
                        (session_id, suggestion_id)).fetchone():
            return True
        if not any(item.id == suggestion_id for item in list_candidates(conn, session_id)):
            return False
        conn.execute("INSERT INTO dismissed_shopping_suggestions VALUES (?, ?, ?)",
                     (session_id, suggestion_id, now_iso()))
        return True

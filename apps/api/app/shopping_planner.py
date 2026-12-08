"""Owner-scoped shopping goals with auditable changes and real task links."""
from contextlib import nullcontext
from datetime import date, datetime, time, timezone
from decimal import Decimal, ROUND_HALF_UP
from uuid import NAMESPACE_URL, uuid5
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from pydantic import ValidationError

from . import planner_models as models
from . import task_store
from .db import AUTHORIZED_CATEGORY, decode_json, encode_json, now_iso, product_query


def install_planner_schema(conn):
    for statement in (
        """CREATE TABLE IF NOT EXISTS shopping_plans (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            name TEXT NOT NULL, currency TEXT NOT NULL, budget_minor INTEGER, deadline TEXT,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS shopping_plans_owner ON shopping_plans(session_id, updated_at)",
        """CREATE TABLE IF NOT EXISTS shopping_plan_items (
            id TEXT PRIMARY KEY, plan_id TEXT NOT NULL REFERENCES shopping_plans(id) ON DELETE CASCADE,
            name TEXT NOT NULL, budget_minor INTEGER, candidate_ids TEXT NOT NULL,
            purchased_at TEXT, position INTEGER NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS shopping_plan_item_order ON shopping_plan_items(plan_id, position)",
        """CREATE TABLE IF NOT EXISTS shopping_plan_item_tasks (
            item_id TEXT NOT NULL REFERENCES shopping_plan_items(id) ON DELETE CASCADE,
            task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
            PRIMARY KEY (item_id, task_id))""",
        "CREATE INDEX IF NOT EXISTS shopping_plan_item_task ON shopping_plan_item_tasks(task_id)",
        """CREATE TABLE IF NOT EXISTS shopping_plan_activity (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            plan_id TEXT NOT NULL, plan_name TEXT NOT NULL, item_name TEXT,
            kind TEXT NOT NULL, created_at TEXT NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS shopping_plan_activity_owner ON shopping_plan_activity(session_id, created_at)",
    ):
        conn.execute(statement)


def catalog_records(ids):
    if not ids:
        return {}
    rows = product_query(
        f"SELECT product_id, title, price FROM products WHERE main_category=? AND product_id IN ({','.join('?' for _ in ids)})",
        (AUTHORIZED_CATEGORY, *ids),
    )
    return {
        row["product_id"]: {
            "id": row["product_id"],
            "name": row["title"] or row["product_id"],
            "currency": "USD",
            "reference_price_minor": (
                int((Decimal(str(row["price"])) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
                if row["price"] is not None else None
            ),
        }
        for row in rows
    }


def validate_candidates(ids):
    if len(catalog_records(ids)) != len(ids):
        raise HTTPException(422, "Choose candidate products from the PickMate catalog.")


def owned_plan(conn, session_id, plan_id):
    row = conn.execute("SELECT * FROM shopping_plans WHERE id=? AND session_id=?", (plan_id, session_id)).fetchone()
    if row is None:
        raise HTTPException(404, "Shopping plan not found.")
    return row


def owned_item(conn, plan_id, item_id):
    row = conn.execute("SELECT * FROM shopping_plan_items WHERE id=? AND plan_id=?", (item_id, plan_id)).fetchone()
    if row is None:
        raise HTTPException(404, "Shopping item not found.")
    return row


def public_plan(row):
    return {key: row[key] for key in row.keys() if key != "session_id"}


PLAN_SUMMARY = """SELECT p.*, COUNT(i.id) AS item_count, COUNT(i.purchased_at) AS completed_count,
    COALESCE(SUM(i.budget_minor), 0) AS allocated_minor
    FROM shopping_plans p LEFT JOIN shopping_plan_items i ON p.id = i.plan_id"""


def list_plans(session_id):
    with task_store.transaction() as conn:
        return [public_plan(row) for row in conn.execute(
            PLAN_SUMMARY + " WHERE p.session_id=? GROUP BY p.id ORDER BY p.updated_at DESC, p.id", (session_id,),
        )]


def detail(conn, session_id, plan_id):
    row = conn.execute(
        PLAN_SUMMARY + " WHERE p.session_id=? AND p.id=? GROUP BY p.id", (session_id, plan_id),
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Shopping plan not found.")
    items = conn.execute(
        "SELECT id,name,budget_minor,candidate_ids,purchased_at FROM shopping_plan_items WHERE plan_id=? ORDER BY position,id",
        (plan_id,),
    ).fetchall()
    all_ids = [decode_json(item["candidate_ids"], []) for item in items]
    catalog = catalog_records(sorted({candidate for ids in all_ids for candidate in ids}))
    linked = {}
    for task in conn.execute(
        """SELECT i.id AS item_id,t.id,t.title,t.kind,t.status,t.product_id FROM shopping_plan_item_tasks l
        JOIN shopping_plan_items i ON i.id=l.item_id JOIN agent_tasks t ON t.id=l.task_id
        WHERE i.plan_id=? AND t.session_id=? ORDER BY t.created_at DESC, t.id""", (plan_id, session_id),
    ):
        record = dict(task)
        linked.setdefault(record.pop("item_id"), []).append(record)
    return {
        **public_plan(row),
        "items": [{
            **dict(item), "candidate_ids": ids,
            "candidates": [catalog.get(product_id, {"id": product_id, "name": None}) for product_id in ids],
            "purchased": item["purchased_at"] is not None,
            "tasks": linked.get(item["id"], []),
        } for item, ids in zip(items, all_ids, strict=True)],
    }


def get_plan(session_id, plan_id):
    with task_store.transaction() as conn:
        return detail(conn, session_id, plan_id)


def record_change(conn, plan, kind, item_name=None):
    stamp = now_iso()
    conn.execute("UPDATE shopping_plans SET updated_at=? WHERE id=?", (stamp, plan["id"]))
    conn.execute(
        "INSERT INTO shopping_plan_activity(id,session_id,plan_id,plan_name,item_name,kind,created_at) VALUES(?,?,?,?,?,?,?)",
        (task_store.uid(), plan["session_id"], plan["id"], plan["name"], item_name, kind, stamp),
    )
    conn.execute(
        """DELETE FROM shopping_plan_activity WHERE id IN (
            SELECT id FROM shopping_plan_activity WHERE session_id=? ORDER BY created_at DESC,id LIMIT -1 OFFSET 200)""",
        (plan["session_id"],),
    )


def list_activity(session_id):
    with task_store.transaction() as conn:
        return [{**dict(row), "can_open": bool(row["can_open"])} for row in conn.execute(
            """SELECT a.id,a.plan_id,a.plan_name,a.item_name,a.kind,a.created_at,(p.id IS NOT NULL) AS can_open
            FROM shopping_plan_activity a LEFT JOIN shopping_plans p ON p.id=a.plan_id AND p.session_id=a.session_id
            WHERE a.session_id=? ORDER BY a.created_at DESC,a.id LIMIT 60""", (session_id,),
        )]


def insert_item(conn, plan_id, item, position):
    validate_candidates(item.candidate_ids)
    conn.execute(
        "INSERT INTO shopping_plan_items(id,plan_id,name,budget_minor,candidate_ids,position) VALUES(?,?,?,?,?,?)",
        (task_store.uid(), plan_id, item.name, item.budget_minor, encode_json(item.candidate_ids), position),
    )


def create_plan(session_id: str, body: models.PlanDraft, *, idempotency_key: str | None = None, conn=None):
    stamp = now_iso()
    plan_id = (uuid5(NAMESPACE_URL, encode_json(["pickmate-shopping-plan", session_id, idempotency_key])).hex
               if idempotency_key is not None else task_store.uid())
    deadline = body.deadline.isoformat() if body.deadline else None
    with (task_store.transaction(write=True) if conn is None else nullcontext(conn)) as conn:
        conn.execute("INSERT OR IGNORE INTO sessions(id,created_at,updated_at) VALUES(?,?,?)", (session_id, stamp, stamp))
        if idempotency_key is not None and conn.execute(
            "SELECT 1 FROM shopping_plans WHERE id=? AND session_id=?", (plan_id, session_id),
        ).fetchone():
            return detail(conn, session_id, plan_id)
        count = conn.execute("SELECT COUNT(*) FROM shopping_plans WHERE session_id=?", (session_id,)).fetchone()[0]
        if count >= models.MAX_PLANS:
            raise HTTPException(409, f"Remove a plan before creating more than {models.MAX_PLANS} shopping plans.")
        conn.execute(
            "INSERT INTO shopping_plans(id,session_id,name,currency,budget_minor,deadline,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
            (plan_id, session_id, body.name, body.currency, body.budget_minor, deadline, stamp, stamp),
        )
        for position, item in enumerate(body.items):
            insert_item(conn, plan_id, item, position)
        record_change(conn, owned_plan(conn, session_id, plan_id), "plan_created")
        return detail(conn, session_id, plan_id)


def update_plan(plan_id, body):
    with task_store.transaction(write=True) as conn:
        plan = owned_plan(conn, body.session_id, plan_id)
        changes = {key: value for key, value in body.model_dump(mode="json", exclude={"session_id"}, exclude_unset=True).items()
                   if value != plan[key]}
        if "currency" in changes:
            allocated = conn.execute(
                "SELECT 1 FROM shopping_plan_items WHERE plan_id=? AND budget_minor IS NOT NULL LIMIT 1", (plan_id,),
            ).fetchone()
            if changes.get("budget_minor", plan["budget_minor"]) is not None or allocated:
                raise HTTPException(422, "Clear the plan and item budgets before changing currency.")
        if changes:
            conn.execute(f"UPDATE shopping_plans SET {','.join(key + '=?' for key in changes)} WHERE id=?", (*changes.values(), plan_id))
            record_change(conn, owned_plan(conn, body.session_id, plan_id), "plan_updated")
        return detail(conn, body.session_id, plan_id)


def delete_plan(session_id, plan_id):
    with task_store.transaction(write=True) as conn:
        plan = owned_plan(conn, session_id, plan_id)
        record_change(conn, plan, "plan_deleted")
        conn.execute("DELETE FROM shopping_plans WHERE id=?", (plan_id,))


def create_item(plan_id, body):
    with task_store.transaction(write=True) as conn:
        plan = owned_plan(conn, body.session_id, plan_id)
        count, position = conn.execute(
            "SELECT COUNT(*), COALESCE(MAX(position),-1)+1 FROM shopping_plan_items WHERE plan_id=?", (plan_id,),
        ).fetchone()
        if count >= models.MAX_ITEMS:
            raise HTTPException(409, f"A plan can hold up to {models.MAX_ITEMS} items.")
        insert_item(conn, plan_id, body, position)
        record_change(conn, plan, "item_added", body.name)
        return detail(conn, body.session_id, plan_id)


def update_item(plan_id, item_id, body):
    with task_store.transaction(write=True) as conn:
        plan = owned_plan(conn, body.session_id, plan_id)
        item = owned_item(conn, plan_id, item_id)
        changes = body.model_dump(exclude={"session_id", "purchased"}, exclude_unset=True)
        if "candidate_ids" in changes:
            if changes["candidate_ids"] != decode_json(item["candidate_ids"], []):
                validate_candidates(changes["candidate_ids"])
            changes["candidate_ids"] = encode_json(changes["candidate_ids"])
        changes = {key: value for key, value in changes.items() if value != item[key]}
        kind = "item_updated"
        if body.purchased is not None and body.purchased != (item["purchased_at"] is not None):
            changes["purchased_at"] = now_iso() if body.purchased else None
            kind = "item_purchased" if body.purchased else "item_reopened"
        if changes:
            conn.execute(f"UPDATE shopping_plan_items SET {','.join(key + '=?' for key in changes)} WHERE id=?", (*changes.values(), item_id))
            record_change(conn, plan, kind, changes.get("name", item["name"]))
        return detail(conn, body.session_id, plan_id)


def delete_item(session_id, plan_id, item_id):
    with task_store.transaction(write=True) as conn:
        plan = owned_plan(conn, session_id, plan_id)
        item = owned_item(conn, plan_id, item_id)
        conn.execute("DELETE FROM shopping_plan_items WHERE id=?", (item_id,))
        record_change(conn, plan, "item_deleted", item["name"])
        return detail(conn, session_id, plan_id)


def reorder_items(plan_id, body):
    with task_store.transaction(write=True) as conn:
        plan = owned_plan(conn, body.session_id, plan_id)
        current = [row[0] for row in conn.execute(
            "SELECT id FROM shopping_plan_items WHERE plan_id=? ORDER BY position,id", (plan_id,),
        )]
        if len(current) != len(body.item_ids) or set(current) != set(body.item_ids):
            raise HTTPException(409, "The shopping checklist changed. Reload and try reordering again.")
        if current != body.item_ids:
            conn.executemany("UPDATE shopping_plan_items SET position=? WHERE id=?", enumerate(body.item_ids))
            record_change(conn, plan, "items_reordered")
        return detail(conn, body.session_id, plan_id)


def delegate_item(plan_id, item_id, body):
    with task_store.transaction(write=True) as conn:
        plan = owned_plan(conn, body.session_id, plan_id)
        item = owned_item(conn, plan_id, item_id)
        if item["purchased_at"] is not None:
            raise HTTPException(409, "Reopen this item before starting a watch.")
        payload = {"kind": body.kind, "idempotency_key": f"planner:{item_id}:{body.kind}:{body.product_id or ''}", "currency": "USD"}
        budget = item["budget_minor"] if plan["currency"] == "USD" else None
        if body.kind == "price_tracking":
            if body.product_id not in decode_json(item["candidate_ids"], []):
                raise HTTPException(422, "Select one of this item's catalog candidates.")
            target = body.target_price_minor if body.target_price_minor is not None else budget
            if target is None:
                raise HTTPException(422, "Enter a target price in USD for this listing.")
            payload.update(product_id=body.product_id, target_price_minor=target)
        else:
            if item["budget_minor"] is not None and budget is None:
                raise HTTPException(422, "Catalog prices use USD. An item budget in another currency cannot filter matches.")
            payload.update(query=item["name"], target_price_minor=budget, title=f"Watch for {item['name']}")
            if plan["deadline"]:
                try:
                    zone = ZoneInfo(body.timezone)
                    due = datetime.combine(date.fromisoformat(plan["deadline"]), time(23, 59, 59), zone).astimezone(timezone.utc)
                except (ValueError, OverflowError, ZoneInfoNotFoundError) as exc:
                    raise HTTPException(422, "Choose a valid deadline and time zone.") from exc
                if due <= datetime.now(timezone.utc):
                    raise HTTPException(422, "Update the plan deadline before starting this watch.")
                payload["due_at"] = due
        try:
            task = task_store.create_task(body.session_id, payload, conn=conn)
        except ValidationError as exc:
            raise HTTPException(422, "This item's criteria cannot be used for the selected watch.") from exc
        inserted = conn.execute(
            "INSERT OR IGNORE INTO shopping_plan_item_tasks(item_id,task_id) VALUES(?,?)", (item_id, task["id"]),
        )
        if inserted.rowcount:
            record_change(conn, plan, "task_linked", item["name"])
        return {"task": task, "plan": detail(conn, body.session_id, plan_id)}

"""Durable, owner-scoped shopping tasks. All state transitions are transactional."""
import json
from contextlib import closing, contextmanager, nullcontext
from datetime import datetime, timedelta, timezone
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import HTTPException

from .db import AUTHORIZED_CATEGORY, db, now_iso, product_one
from .offer_provider import SIMULATED_SOURCE, configured_offer_mode
from .owned_products import product_response
from .services.task_schedule_language import calendar_month
from .task_models import (
    ASSET_TASKS, LIST_FIELDS, MARKET_TASKS, NEED_FIELDS, REMINDERS,
    SCHEDULE_FIELDS, SIMULATED_MARKET_TASKS, TaskCreate, TaskPatch, schedule_utc, validate_calendar_cadence, validate_need,
    validate_price_target,
)


def install_task_schema(conn):
    statements = [
        """CREATE TABLE IF NOT EXISTS agent_tasks (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            kind TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, asset_id TEXT,
            idempotency_key TEXT, product_id TEXT, product_name TEXT, product_url TEXT,
            target_price_minor INTEGER, threshold_percent REAL, currency TEXT NOT NULL,
            current_price_minor INTEGER, starting_price_minor INTEGER, lowest_price_minor INTEGER,
            merchant TEXT, variant TEXT, condition TEXT, due_at TEXT, created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL, last_run_at TEXT, next_run_at TEXT, confirmed_savings_minor INTEGER,
            savings_confirmed_at TEXT, revision INTEGER DEFAULT 0, lease_id TEXT, lease_until TEXT,
            signal INTEGER, baseline_group TEXT, failures INTEGER DEFAULT 0,
            UNIQUE(session_id,idempotency_key))""",
        "CREATE INDEX IF NOT EXISTS agent_schedule ON agent_tasks(status,next_run_at)",
        "CREATE INDEX IF NOT EXISTS agent_owner ON agent_tasks(session_id,created_at)",
        """CREATE TABLE IF NOT EXISTS agent_task_runs (
            id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
            status TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, message TEXT, source TEXT, result TEXT)""",
        "CREATE INDEX IF NOT EXISTS agent_runs_history ON agent_task_runs(task_id,started_at)",
        """CREATE TABLE IF NOT EXISTS agent_observations (
            id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
            run_id TEXT NOT NULL REFERENCES agent_task_runs(id) ON DELETE CASCADE,
            price_minor INTEGER NOT NULL,currency TEXT NOT NULL,observed_at TEXT NOT NULL,merchant TEXT NOT NULL,
            source TEXT NOT NULL,source_url TEXT NOT NULL,in_stock INTEGER,shipping_minor INTEGER,total_minor INTEGER,
            variant TEXT,condition TEXT,offer_terms TEXT)""",
        "CREATE INDEX IF NOT EXISTS agent_offer_history ON agent_observations(task_id,observed_at)",
        "CREATE INDEX IF NOT EXISTS agent_offer_listing ON agent_observations(task_id,source_url,observed_at DESC)",
        """CREATE TABLE IF NOT EXISTS agent_notifications (
            id TEXT PRIMARY KEY,task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
            title TEXT NOT NULL,message TEXT NOT NULL,created_at TEXT NOT NULL,read_at TEXT)""",
        "CREATE INDEX IF NOT EXISTS agent_notification_history ON agent_notifications(task_id,created_at)",
    ]
    for sql in statements:
        conn.execute(sql)


def install_task_schema_v3(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(agent_tasks)")}
    for name, definition in (
        ("paid_price_minor", "INTEGER"),
        ("cadence_days", "INTEGER"),
        ("monitor_snapshot", "TEXT"),
    ):
        if name not in columns:
            conn.execute(f"ALTER TABLE agent_tasks ADD COLUMN {name} {definition}")


def install_task_schema_v5(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(agent_tasks)")}
    for name in (*sorted(NEED_FIELDS - {"min_rating", "rating_exclusive"}), "timezone", "snoozed_until", "product_ids"):
        if name not in columns:
            definition = "INTEGER" if name == "min_price_minor" else "TEXT"
            conn.execute(f"ALTER TABLE agent_tasks ADD COLUMN {name} {definition}")
    observations = {row[1] for row in conn.execute("PRAGMA table_info(agent_observations)")}
    if "product_id" not in observations:
        conn.execute("ALTER TABLE agent_observations ADD COLUMN product_id TEXT")
    conn.execute("""CREATE TABLE IF NOT EXISTS agent_need_matches (
        task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL, PRIMARY KEY (task_id, product_id))""")


def install_task_schema_v7(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(agent_tasks)")}
    if "conversation_id" not in columns:
        conn.execute("ALTER TABLE agent_tasks ADD COLUMN conversation_id TEXT REFERENCES picki_conversations(id) ON DELETE SET NULL")
    if "task_group_id" not in columns:
        conn.execute("ALTER TABLE agent_tasks ADD COLUMN task_group_id TEXT")
    conn.execute("CREATE INDEX IF NOT EXISTS agent_task_group ON agent_tasks(session_id,task_group_id)")


def install_task_schema_v9(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(agent_notifications)")}
    if "event_key" not in columns:
        conn.execute("ALTER TABLE agent_notifications ADD COLUMN event_key TEXT")
    conn.execute("""CREATE INDEX IF NOT EXISTS agent_notification_events
        ON agent_notifications(task_id,event_key,created_at DESC) WHERE event_key IS NOT NULL""")


def install_task_schema_v10(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(agent_tasks)")}
    if "cadence_months" not in columns:
        conn.execute("ALTER TABLE agent_tasks ADD COLUMN cadence_months INTEGER CHECK (cadence_months BETWEEN 1 AND 12)")
    if "cadence_anchor_day" not in columns:
        conn.execute("ALTER TABLE agent_tasks ADD COLUMN cadence_anchor_day INTEGER CHECK (cadence_anchor_day BETWEEN 1 AND 31)")


def install_task_schema_v11(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(agent_tasks)")}
    if "min_rating" not in columns:
        conn.execute("ALTER TABLE agent_tasks ADD COLUMN min_rating REAL CHECK (min_rating >= 0 AND min_rating <= 5)")
    if "rating_exclusive" not in columns:
        conn.execute("ALTER TABLE agent_tasks ADD COLUMN rating_exclusive INTEGER CHECK (rating_exclusive IN (0, 1))")


def install_task_schema_v12(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(agent_tasks)")}
    if "target_exclusive" not in columns:
        conn.execute("ALTER TABLE agent_tasks ADD COLUMN target_exclusive INTEGER CHECK (target_exclusive IN (0, 1))")


def install_task_schema_v8(conn):
    columns = {row[1] for row in conn.execute("PRAGMA table_info(agent_tasks)")}
    if "quote_mode" not in columns:
        conn.execute("ALTER TABLE agent_tasks ADD COLUMN quote_mode TEXT CHECK (quote_mode IN ('live','simulated'))")
        placeholders = ",".join("?" for _ in MARKET_TASKS)
        conn.execute(f"UPDATE agent_tasks SET quote_mode='live' WHERE kind IN ({placeholders})", tuple(MARKET_TASKS))
    observations = {row[1] for row in conn.execute("PRAGMA table_info(agent_observations)")}
    if "scenario" not in observations:
        conn.execute("ALTER TABLE agent_observations ADD COLUMN scenario TEXT")
    if "market_tick" not in observations:
        conn.execute("ALTER TABLE agent_observations ADD COLUMN market_tick INTEGER")
    conn.execute("""CREATE TRIGGER IF NOT EXISTS agent_tasks_quote_mode_immutable
        BEFORE UPDATE OF quote_mode ON agent_tasks WHEN OLD.quote_mode IS NOT NEW.quote_mode
        BEGIN SELECT RAISE(ABORT,'Task quote mode is immutable'); END""")
    conn.execute(f"""CREATE TRIGGER IF NOT EXISTS agent_observation_market_insert
        BEFORE INSERT ON agent_observations WHEN
            (NEW.source='{SIMULATED_SOURCE}') != (
                SELECT COALESCE(quote_mode='simulated',0) FROM agent_tasks WHERE id=NEW.task_id
            )
            OR (NEW.source='{SIMULATED_SOURCE}' AND (
                NEW.source_url<>'' OR NEW.product_id IS NULL OR NEW.scenario IS NULL OR NEW.market_tick IS NULL
            ))
        BEGIN SELECT RAISE(ABORT,'Quote source does not match task market'); END""")
    conn.execute("""CREATE TRIGGER IF NOT EXISTS agent_observation_identity_immutable
        BEFORE UPDATE ON agent_observations
        BEGIN SELECT RAISE(ABORT,'Quote observations are immutable'); END""")


@contextmanager
def transaction(*, write=False):
    with closing(db()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield conn


def uid():
    return uuid4().hex


def public(row, conn=None):
    internal = {
        "session_id",
        "revision",
        "lease_id",
        "lease_until",
        "signal",
        "failures",
        "baseline_group",
        "idempotency_key",
        "monitor_snapshot",
        "task_group_id",
    }
    result = {
        k: json.loads(row[k]) if k in LIST_FIELDS and row[k] is not None else row[k]
        for k in row.keys() if k not in internal
    }
    for field in ("rating_exclusive", "target_exclusive"):
        if result.get(field) is not None:
            result[field] = bool(result[field])
    if row["lease_id"] and row["lease_until"] and row["lease_until"] > now_iso():
        result["execution_state"] = "running"
    if conn is not None and "task_group_id" in row.keys() and row["task_group_id"]:
        result["related_task_ids"] = [item[0] for item in conn.execute(
            "SELECT id FROM agent_tasks WHERE session_id=? AND task_group_id=? AND id<>? ORDER BY created_at,id",
            (row["session_id"], row["task_group_id"], row["id"]),
        )]
    return result


def owned(conn, session_id, task_id):
    row = conn.execute(
        "SELECT * FROM agent_tasks WHERE id=? AND session_id=?", (task_id, session_id)
    ).fetchone()
    if row is None:
        raise HTTPException(404, "Task not found")
    return row


def replenishment_due(due_at, now, cadence_days):
    first = datetime.fromisoformat(due_at)
    current = datetime.fromisoformat(now)
    interval = timedelta(days=cadence_days)
    return (
        first if first > current else first + ((current - first) // interval + 1) * interval
    ).isoformat()


def recurring_reminder_due(due_at, now, cadence_days, timezone_name, *, cadence_months=None, cadence_anchor_day=None):
    zone = ZoneInfo(timezone_name) if timezone_name else timezone.utc
    anchor = datetime.fromisoformat(due_at).astimezone(zone)
    current = datetime.fromisoformat(now).astimezone(zone)
    if cadence_months:
        elapsed = (current.year - anchor.year) * 12 + current.month - anchor.month
        intervals = max(0, elapsed // cadence_months)

        def occurrence(index):
            day = calendar_month(anchor.date(), index * cadence_months, cadence_anchor_day) if index else anchor.date()
            return datetime.combine(day, anchor.timetz()).astimezone(timezone.utc)
    else:
        intervals = max(0, (current.date() - anchor.date()).days // cadence_days)

        def occurrence(index):
            return (anchor + timedelta(days=index * cadence_days)).astimezone(timezone.utc)

    candidate = occurrence(intervals)
    return (candidate if candidate > current.astimezone(timezone.utc) else occurrence(intervals + 1)).isoformat()


def next_due(kind, due_at, now, cadence_days=None, *, cadence_months=None, cadence_anchor_day=None,
             snoozed_until=None, timezone_name=None, last_run_at=None):
    if snoozed_until and (kind in REMINDERS or kind == "replenishment"):
        return max(now, snoozed_until)
    if kind in REMINDERS:
        if (cadence_days or cadence_months) and last_run_at:
            return max(now, recurring_reminder_due(due_at, last_run_at, cadence_days, timezone_name,
                                                   cadence_months=cadence_months, cadence_anchor_day=cadence_anchor_day))
        return max(now, due_at)
    if kind == "replenishment":
        return replenishment_due(due_at, now, cadence_days)
    return now


MAX_SCHEDULED_TASKS = 50


def check_capacity(conn, session_id):
    count = conn.execute(
        "SELECT COUNT(*) FROM agent_tasks WHERE session_id=? AND status IN ('active','blocked','failed')",
        (session_id,),
    ).fetchone()[0]
    if count >= MAX_SCHEDULED_TASKS:
        raise HTTPException(
            409,
            f"Pause or finish an existing task before scheduling more than {MAX_SCHEDULED_TASKS} tasks.",
        )


def create_task(session_id, payload, *, conn=None, conversation_id=None, task_group_id=None):
    values = payload.model_dump() if isinstance(payload, TaskCreate) else dict(payload)
    body = TaskCreate.model_validate({**values, "session_id": session_id})
    data = body.model_dump()
    product_ids = body.product_ids or (
        [body.product_id] if body.product_id and body.kind not in ASSET_TASKS else []
    )
    products = [
        product_one(
            """SELECT title,has_price=1 AND price>0 AS has_reference_price
            FROM products WHERE main_category=? AND product_id=?""",
            (AUTHORIZED_CATEGORY, product_id),
        )
        for product_id in product_ids
    ]
    if product_ids:
        if not all(products):
            message = "Unknown catalog product in this watch." if body.product_ids else "Unknown catalog product."
            raise HTTPException(422, message)
        data["product_name"] = products[0]["title"] if len(products) == 1 else None
    if body.kind in MARKET_TASKS:
        supports_simulation = (
            body.kind in SIMULATED_MARKET_TASKS and body.currency == "USD"
            and (body.kind in {"need_watch", "cart_deals"} or (products and all(product["has_reference_price"] for product in products)))
        )
        data["quote_mode"] = configured_offer_mode() if supports_simulation else "live"
    if body.kind == "need_watch":
        data["notify_on"] = body.notify_on or "new_match"
    for name in LIST_FIELDS:
        if data[name] is not None:
            data[name] = json.dumps(data[name])
    data["due_at"] = schedule_utc(body.due_at, body.timezone)
    now = now_iso()
    with (transaction(write=True) if conn is None else nullcontext(conn)) as conn:
        conn.execute(
            "INSERT OR IGNORE INTO sessions(id,created_at,updated_at) VALUES(?,?,?)",
            (session_id, now, now),
        )
        if body.idempotency_key:
            row = conn.execute(
                "SELECT * FROM agent_tasks WHERE session_id=? AND idempotency_key=?",
                (session_id, body.idempotency_key),
            ).fetchone()
            if row:
                return public(row, conn)
        if conversation_id is not None:
            chat = conn.execute("SELECT state_json FROM picki_conversations WHERE id=? AND session_id=?", (conversation_id, session_id)).fetchone()
            if not chat or json.loads(chat[0]).get("archivedAt"):
                raise HTTPException(404, "Conversation not found.")
            data["conversation_id"] = conversation_id
        if task_group_id is not None:
            data["task_group_id"] = task_group_id
        if body.kind == "cart_deals":
            if data["quote_mode"] != "simulated":
                raise HTTPException(422, "Cart price comparisons are available in the simulated market. Compare one product for available merchant prices.")
            cart = conn.execute(
                "SELECT product_id,quantity FROM cart_items WHERE session_id=? ORDER BY created_at DESC,product_id",
                (session_id,),
            ).fetchall()
            if not cart:
                raise HTTPException(422, "Add a product to your cart before comparing its prices.")
            data["monitor_snapshot"] = json.dumps({"cart": [dict(item) for item in cart]})
        asset = None
        if body.asset_id:
            asset_row = conn.execute(
                "SELECT * FROM owned_products WHERE id=? AND session_id=?",
                (body.asset_id, session_id),
            ).fetchone()
            if asset_row is None:
                raise HTTPException(404, "Owned product not found.")
            asset = product_response(asset_row)
        if body.kind == "price_adjustment":
            if asset.amount_minor is None or not asset.currency:
                raise HTTPException(422, "Record the actual purchase price and currency in My Stuff first.")
            if not (asset.catalog_product_id or asset.product_url):
                raise HTTPException(422, "Link the item to the catalog or record its product page in My Stuff first.")
            if asset.merchant and body.merchant and body.merchant.casefold() != asset.merchant.casefold():
                raise HTTPException(422, "Use the merchant recorded on this purchase.")
            data.update(
                product_id=asset.catalog_product_id,
                product_url=asset.product_url,
                product_name=asset.name,
                currency=asset.currency,
                merchant=asset.merchant or body.merchant,
                paid_price_minor=asset.amount_minor,
            )
        if body.kind == "replenishment":
            data.update(product_id=None, product_url=None, product_name=asset.name)
        if body.kind in REMINDERS and asset and not data["product_name"]:
            data["product_name"] = asset.name
        if body.kind in ASSET_TASKS and data["due_at"] and data["due_at"] <= now:
            raise HTTPException(422, "Choose a future date for this task.")
        if body.kind == "replenishment" and not data["due_at"]:
            data["due_at"] = (datetime.fromisoformat(now) + timedelta(days=body.cadence_days)).isoformat()
        label = body.kind.replace("_", " ").capitalize()
        subject = data["product_name"] or data["product_url"] or "Shopping"
        if body.kind == "price_adjustment":
            label = "Price adjustment watch"
        elif body.kind == "cart_deals":
            label, subject = "Find Deals", "Cart prices"
        elif body.kind == "replenishment":
            label = "Replenishment reminder"
        elif body.kind == "need_watch":
            label = "Smart Watch"
            category = body.category
            if category and category.startswith("path:"):
                path = json.loads(category.removeprefix("path:"))
                category = path[-1] if path else "Uncategorized"
            subject = body.query or category or subject
        elif body.product_ids and len(body.product_ids) > 1:
            label, subject = "Price Watch", f"{len(body.product_ids)} products"
        data.update(
            id=uid(),
            title=body.title or f"{label} · {subject}"[:240],
            status="active",
            created_at=now,
            updated_at=now,
            next_run_at=next_due(body.kind, data["due_at"], now, body.cadence_days),
        )
        check_capacity(conn, session_id)
        conn.execute(
            f"INSERT INTO agent_tasks ({','.join(data)}) VALUES ({','.join('?' for _ in data)})",
            tuple(data.values()),
        )
        if body.kind == "price_tracking" and data["quote_mode"] == "simulated":
            from .task_worker import initialize_price_watch

            initialize_price_watch(conn, dict(owned(conn, session_id, data["id"])), product_ids, now)
        return public(owned(conn, session_id, data["id"]), conn)


def create_linked_tasks(session_id, payloads, conversation_id, group_id):
    with transaction(write=True) as conn:
        created = [create_task(session_id, payload, conn=conn, conversation_id=conversation_id, task_group_id=group_id)
                   for payload in payloads]
        return [public(owned(conn, session_id, task["id"]), conn) for task in created]


def tasks_for(conn, session_id):
    return [
        public(row, conn)
        for row in conn.execute(
            "SELECT * FROM agent_tasks WHERE session_id=? ORDER BY created_at DESC",
            (session_id,),
        )
    ]


def list_tasks(session_id):
    with transaction() as conn:
        return tasks_for(conn, session_id)


def recent_task_runs(session_id):
    with transaction() as conn:
        return [dict(row) for row in conn.execute(
            """SELECT t.id AS task_id,t.title,r.status,r.started_at,r.finished_at,r.message,r.source
            FROM agent_task_runs r JOIN agent_tasks t ON t.id=r.task_id
            WHERE t.session_id=? AND r.status IN ('succeeded','failed','blocked')
            ORDER BY COALESCE(r.finished_at,r.started_at) DESC LIMIT 8""",
            (session_id,),
        )]


def task_detail(session_id, task_id):
    with transaction() as conn:
        task = public(owned(conn, session_id, task_id), conn)
        runs = []
        for row in conn.execute(
            "SELECT * FROM agent_task_runs WHERE task_id=? ORDER BY started_at DESC,rowid DESC LIMIT 100",
            (task_id,),
        ):
            runs.append(
                {
                    **dict(row),
                    "result": json.loads(row["result"]) if row["result"] else None,
                }
            )
        offers = []
        for row in conn.execute(
            """SELECT * FROM agent_observations WHERE task_id=? AND (source=?)=?
            ORDER BY observed_at DESC,rowid DESC LIMIT 500""",
            (task_id, SIMULATED_SOURCE, task["quote_mode"] == "simulated"),
        ):
            offers.append(
                {
                    **dict(row),
                    "source_url": row["source_url"] or None,
                    "in_stock": bool(row["in_stock"])
                    if row["in_stock"] is not None
                    else None,
                }
            )
        return {"task": task, "runs": runs, "observations": offers}


def update_task(task_id, patch: TaskPatch, *, conn=None, remove_product_id=None):
    changes = patch.model_dump(exclude_unset=True, exclude={"session_id"})
    with (transaction(write=True) if conn is None else nullcontext(conn)) as conn:
        row = owned(conn, patch.session_id, task_id)
        kind = row["kind"]
        now = now_iso()
        reminder = kind in REMINDERS
        snoozable = reminder or kind == "replenishment"
        timezone_name = changes.get("timezone", row["timezone"])
        if "due_at" in changes:
            if patch.due_at is None and kind in REMINDERS | ASSET_TASKS:
                raise HTTPException(422, "A deadline is required")
            changes["due_at"] = schedule_utc(patch.due_at, timezone_name)
            if kind in ASSET_TASKS and changes["due_at"] != row["due_at"] and changes["due_at"] <= now:
                raise HTTPException(422, "Choose a future date for this task.")
        if "cadence_days" in changes and not (reminder or (kind == "replenishment" and patch.cadence_days)):
            raise HTTPException(422, "Enter a valid reminder cadence.")
        if reminder and (changes.get("due_at", row["due_at"]) != row["due_at"] or
                         changes.get("cadence_months", row["cadence_months"]) is None):
            changes.setdefault("cadence_anchor_day", None)
        try:
            validate_calendar_cadence(kind, *(changes.get(key, row[key]) for key in
                                            ("cadence_days", "cadence_months", "cadence_anchor_day")))
            if "target_price_minor" in changes and changes["target_price_minor"] is None:
                changes.setdefault("target_exclusive", None)
            validate_price_target(kind, changes.get("target_price_minor", row["target_price_minor"]),
                                  changes.get("target_exclusive", row["target_exclusive"]))
        except ValueError as error:
            raise HTTPException(422, str(error)) from error
        if "snoozed_until" in changes:
            if not snoozable or changes.get("status", row["status"]) == "completed":
                raise HTTPException(422, "Snooze an open reminder.")
            snooze = schedule_utc(patch.snoozed_until, timezone_name)
            if snooze and (snooze <= now or snooze < (row["next_run_at"] or row["due_at"])):
                raise HTTPException(422, "Choose a future time at or after the next reminder.")
            changes["snoozed_until"] = snooze
        if kind == "need_watch":
            try:
                validate_need({**public(row), **changes})
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from exc
            if "notify_on" in changes and not patch.notify_on:
                changes["notify_on"] = "new_match"
        elif NEED_FIELDS & changes.keys():
            raise HTTPException(422, "Catalog match conditions apply to Smart Watch.")
        for name in LIST_FIELDS & changes.keys():
            if changes[name] is not None:
                changes[name] = json.dumps(changes[name])
        if kind == "price_adjustment" and "merchant" in changes and changes["merchant"] != row["merchant"]:
            raise HTTPException(422, "The merchant for this watch comes from the purchase in My Stuff.")
        if any(k in changes and changes[k] is None for k in ("status", "title")):
            raise HTTPException(422, "Status and title must have values")
        if remove_product_id is not None:
            if kind != "price_tracking" or not row["product_ids"] or row["status"] == "completed":
                raise HTTPException(422, "Choose an open multi-product Price Watch.")
            products = json.loads(row["product_ids"])
            if remove_product_id not in products:
                return public(row, conn)
            remaining = [item for item in products if item != remove_product_id]
            if not remaining:
                raise HTTPException(422, "End this watch to stop following its only remaining product.")
            evidence = json.loads(row["monitor_snapshot"] or "{}")
            evidence.pop(remove_product_id, None)
            current = [value["current_price_minor"] for value in evidence.values() if value.get("current_price_minor") is not None]
            lowest = [value["lowest_price_minor"] for value in evidence.values() if value.get("lowest_price_minor") is not None]
            changes.update(product_ids=json.dumps(remaining), monitor_snapshot=json.dumps(evidence),
                           current_price_minor=min(current, default=None), lowest_price_minor=min(lowest, default=None))
            if row["title"] == f"Price Watch · {len(products)} products":
                changes["title"] = f"Price Watch · {len(remaining)} {'product' if len(remaining) == 1 else 'products'}"
        changes = {k: v for k, v in changes.items() if row[k] != v}
        if not changes:
            return public(row, conn)
        if snoozable and "due_at" in changes:
            changes.setdefault("snoozed_until", None)
        if "confirmed_savings_minor" in changes:
            if row["quote_mode"] == "simulated" and patch.confirmed_savings_minor is not None:
                raise HTTPException(422, "Savings from the simulated market cannot be confirmed.")
            changes["savings_confirmed_at"] = (
                now if patch.confirmed_savings_minor is not None else None
            )
        if {"merchant", "variant", "condition"} & changes.keys():
            changes.update(
                current_price_minor=None,
                starting_price_minor=None,
                lowest_price_minor=None,
                baseline_group=None,
                signal=None,
            )
        target_changed = {"target_price_minor", "threshold_percent", "target_exclusive"} & changes.keys()
        if target_changed:
            changes["signal"] = None
        if row["product_ids"] and {"merchant", "variant", "condition"} & changes.keys():
            changes["monitor_snapshot"] = None
        elif row["product_ids"] and target_changed:
            state = json.loads(row["monitor_snapshot"] or "{}")
            for product in state.values():
                product["signal"] = None
            changes["monitor_snapshot"] = json.dumps(state)
        if kind == "alternative_monitoring" and "target_price_minor" in changes:
            changes["monitor_snapshot"] = None
        status = changes.get("status", row["status"])
        if row["status"] in {"paused", "completed"} and status == "active":
            check_capacity(conn, patch.session_id)
        if status in {"paused", "completed"}:
            changes["next_run_at"] = None
            if snoozable and status == "completed":
                changes["snoozed_until"] = None
        elif reminder and not (SCHEDULE_FIELDS | {"status"}) & changes.keys() and row["next_run_at"]:
            changes["next_run_at"] = row["next_run_at"]
        elif kind != "replenishment" or {"status", "due_at", "cadence_days", "snoozed_until"} & changes.keys():
            changes["next_run_at"] = next_due(
                kind, changes.get("due_at", row["due_at"]), now,
                changes.get("cadence_days", row["cadence_days"]),
                cadence_months=changes.get("cadence_months", row["cadence_months"]),
                cadence_anchor_day=changes.get("cadence_anchor_day", row["cadence_anchor_day"]),
                snoozed_until=changes.get("snoozed_until", row["snoozed_until"]),
                timezone_name=timezone_name,
                last_run_at=None if "due_at" in changes else row["last_run_at"],
            )
        if row["lease_id"]:
            conn.execute(
                "UPDATE agent_task_runs SET status='cancelled', finished_at=?, message='Task changed during check.' WHERE id=? AND status='running'",
                (now, row["lease_id"]),
            )
        changes.update(
            revision=row["revision"] + 1,
            updated_at=now,
            lease_id=None,
            lease_until=None,
            failures=0,
        )
        conn.execute(
            f"UPDATE agent_tasks SET {','.join(k+'=?' for k in changes)} WHERE id=?",
            (*changes.values(), task_id),
        )
        return public(owned(conn, patch.session_id, task_id), conn)


def update_task_statuses(session_id, task_ids, status):
    patch = TaskPatch(session_id=session_id, status=status)
    with transaction(write=True) as conn:
        return [update_task(task_id, patch, conn=conn) for task_id in task_ids]


def delete_task(session_id, task_id):
    with transaction(write=True) as conn:
        owned(conn, session_id, task_id)
        conn.execute("DELETE FROM agent_tasks WHERE id=?", (task_id,))


def mark_read(session_id, notification_id):
    with transaction(write=True) as conn:
        notice = conn.execute(
            """SELECT n.task_id,n.event_key,n.message,t.kind FROM agent_notifications n
            JOIN agent_tasks t ON t.id=n.task_id WHERE n.id=? AND t.session_id=?""",
            (notification_id, session_id),
        ).fetchone()
        if notice is None:
            raise HTTPException(404, "Notification not found")
        now = now_iso()
        if notice["event_key"] is not None or notice["kind"] == "price_tracking":
            conn.execute(
                """UPDATE agent_notifications SET read_at=COALESCE(read_at,?)
                WHERE task_id=? AND event_key IS ? AND (event_key IS NOT NULL OR message=?)""",
                (now, notice["task_id"], notice["event_key"], notice["message"]),
            )
        else:
            conn.execute("UPDATE agent_notifications SET read_at=COALESCE(read_at,?) WHERE id=?", (now, notification_id))
        return dict(
            conn.execute(
                "SELECT id,task_id,title,message,created_at,read_at FROM agent_notifications WHERE id=?", (notification_id,)
            ).fetchone()
        )


def home(session_id):
    with transaction() as conn:
        tasks = tasks_for(conn, session_id)
        notifications = [
            dict(row)
            for row in conn.execute(
                """WITH events AS (
                    SELECT n.*,COALESCE(n.event_key,CASE WHEN t.kind='price_tracking'
                        THEN 'legacy:' || n.message ELSE n.id END) AS grouped_event
                    FROM agent_notifications n JOIN agent_tasks t ON t.id=n.task_id WHERE t.session_id=?
                ), ranked AS (
                    SELECT *,ROW_NUMBER() OVER (PARTITION BY task_id,grouped_event ORDER BY created_at DESC,id DESC) AS position
                    FROM events
                )
                SELECT id,task_id,title,message,created_at,read_at FROM ranked
                WHERE position=1 ORDER BY created_at DESC,id DESC LIMIT 100""",
                (session_id,),
            )
        ]
        month = datetime.now(timezone.utc).strftime("%Y-%m")
        savings = sum(
            t["confirmed_savings_minor"] or 0
            for t in tasks
            if t["currency"] == "USD"
            and t["quote_mode"] != "simulated"
            and (t["savings_confirmed_at"] or "").startswith(month)
        )
        counts = {
            s: sum(t["status"] == s for t in tasks)
            for s in ("active", "completed", "failed", "blocked", "paused")
        }
        return dict(
            tasks=tasks,
            notifications=notifications,
            counts=counts,
            confirmed_savings_minor=savings,
            currency="USD",
            offer_mode=configured_offer_mode(),
        )

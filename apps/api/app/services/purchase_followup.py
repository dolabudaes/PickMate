"""Record an explicitly reported catalog purchase and its requested follow-up."""
from datetime import datetime, timezone
from hashlib import sha256
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from pydantic import ValidationError

from .. import task_store
from ..db import AUTHORIZED_CATEGORY, encode_json, product_query
from ..owned_products import OwnedProductInput, insert_owned_product
from .linked_shopping_tasks import NEGATION, REMINDER_REQUEST
from .planner_draft import STEREO_CABLE, USD_AMOUNT, dollars
from .products import get_products
from .task_schedule_language import local_wall_time

REPORTED_PURCHASE = re.compile(r"^I\s+(?:just\s+)?(?:bought|purchased)\s+", re.I)
PURCHASE_AMOUNT = re.compile(r"\bfor\s+" + USD_AMOUNT + r"(?!\w|[.,]\d)", re.I)
RETURN_CHECK = re.compile(r"\b(?:check|confirm|look up)\s+(?:the\s+|my\s+)?return (?:deadline|window)\b", re.I)
ACCESSORY_SEARCH = re.compile(
    r"^(?:please\s+)?(?:help me\s+)?(?:find|show me|look for)\s+(?:some\s+)?compatible accessories\b", re.I,
)
OPTICAL_CABLE = """LOWER(title) LIKE '%toslink%' AND LOWER(title) LIKE '%optical%cable%'
    AND LOWER(title) NOT LIKE '%mini%' AND LOWER(title) NOT LIKE '%adapter%'"""


def record_purchase_followup(session_id, conversation_id, message, product_ids, timezone_name):
    from .task_delegation import reminder_fields

    if not REPORTED_PURCHASE.search(message) or not (intent := REMINDER_REQUEST.search(message)):
        return None
    reported = message[:intent.start()]
    if not RETURN_CHECK.search(message[intent.end():]):
        return None
    if NEGATION.search(re.split(r"[.!?;]", reported)[-1]):
        return {"status": "clarification", "message": "What would you like me to record about this purchase?"}
    if not re.search(r"\btoday\b", reported, re.I) or not (price := PURCHASE_AMOUNT.search(reported)):
        return {"status": "clarification", "message": "What did you pay, and did you buy it today?"}
    if len(product_ids) != 1:
        return {"status": "clarification", "message": "Attach the single catalog product you bought so I can link the reminder."}
    products = get_products(list(product_ids), include_evidence=False)
    if len(products) != 1:
        return {"status": "clarification", "message": "Choose the purchased product from the catalog."}
    product = products[0]
    try:
        schedule = reminder_fields(message[intent.start():], timezone_name)
        due = schedule.get("due_at")
        zone_name = schedule.get("timezone", timezone_name)
        if not due or not zone_name or schedule.get("cadence_days") or schedule.get("cadence_months"):
            return {"status": "clarification", "message": "When should I remind you to check the return deadline? Give me one date or say how many days from now."}
        zone = ZoneInfo(zone_name)
        current = datetime.now(zone)
        due_at = datetime.fromisoformat(due)
        if due_at.tzinfo is None:
            due_at = local_wall_time(due_at.date(), due_at.time(), zone)
        if due_at.astimezone(timezone.utc) <= current.astimezone(timezone.utc):
            return {"status": "clarification", "message": "Choose a reminder time in the future."}
        purchased_on = current.date()
        asset_input = OwnedProductInput(
            name=product["name"][:160], catalog_product_id=product["id"], image_url=f"/media/product/{product['id']}",
            purchased_on=purchased_on, amount_minor=dollars(price), currency="USD",
        )
        key = "purchase-followup:" + sha256(encode_json([
            conversation_id, product["id"], purchased_on.isoformat(), asset_input.amount_minor, due_at.isoformat(),
        ]).encode()).hexdigest()
        with task_store.transaction(write=True) as conn:
            existing = conn.execute("SELECT * FROM agent_tasks WHERE session_id=? AND idempotency_key=?", (session_id, key)).fetchone()
            if existing:
                if not conn.execute("SELECT 1 FROM owned_products WHERE id=? AND session_id=?", (existing["asset_id"], session_id)).fetchone():
                    return {"status": "clarification", "message": "The earlier purchase entry was removed. You can add it again from My Stuff."}
                task = task_store.public(existing, conn)
            else:
                now = task_store.now_iso()
                conn.execute("INSERT OR IGNORE INTO sessions(id,created_at,updated_at) VALUES(?,?,?)", (session_id, now, now))
                asset = insert_owned_product(conn, session_id, asset_input)
                task = task_store.create_task(session_id, {
                    "kind": "reminder", "title": "Check the return deadline", "asset_id": asset.id, "product_id": product["id"],
                    "idempotency_key": key, "due_at": due_at, "timezone": zone_name,
                }, conn=conn, conversation_id=conversation_id)
    except ZoneInfoNotFoundError:
        return {"status": "clarification", "message": "Choose a valid IANA time zone for the follow-up reminder."}
    except (HTTPException, ValueError) as error:
        if isinstance(error, HTTPException) and error.status_code not in {404, 409, 422}:
            raise
        detail = error.detail if isinstance(error, HTTPException) else (
            error.errors()[0]["msg"] if isinstance(error, ValidationError) else str(error)
        )
        return {"status": "clarification", "message": detail}
    return {"status": "created", "message": "I saved your purchase and scheduled a reminder to check the retailer’s return deadline.",
            "task": task, "asset_id": task["asset_id"]}


def compatible_accessories(message, product_ids):
    if not ACCESSORY_SEARCH.search(message):
        return None
    if len(product_ids) != 1:
        return {"status": "clarification", "message": "Attach the one catalog product you want to connect."}
    products = get_products(list(product_ids), include_evidence=False)
    if not products:
        return {"status": "clarification", "message": "I couldn't load the product’s listed connections. What model are you connecting?"}
    specs = products[0].get("sourceFields", {}).get("features", [])
    facts = []
    refs = []
    for pattern, filters, label in (
        (r"\bRCA\b", STEREO_CABLE, "3.5 mm to stereo RCA for a source with a 3.5 mm audio output"),
        (r"\b(?:optical|toslink)\b", OPTICAL_CABLE, "Optical TOSLINK if both devices have full-size optical ports"),
    ):
        feature = next((line for line in specs if re.search(pattern, line, re.I) and re.search(r"\binputs?\b", line, re.I)
                        and not re.search(r"\b(?:without|not|no)\b", line, re.I)), None)
        if not feature:
            continue
        accessory = product_query(
            f"SELECT product_id,title FROM products WHERE main_category=? AND ({filters}) AND price>0 "
            "ORDER BY rating_number DESC, price, product_id LIMIT 1", (AUTHORIZED_CATEGORY,),
        )
        if accessory:
            facts.append({"text": feature})
            refs.append({"product_id": accessory[0]["product_id"], "title": accessory[0]["title"], "spec_line": label})
    if not refs:
        return {"status": "clarification", "message": "I couldn’t verify a matching input and cable in the catalog. What device and output are you connecting?"}
    summary = "These catalog cables are options for the listed inputs. Check the connector type on both devices before buying."
    return {"status": "updated", "message": summary, "structured_response": {
        "message": summary, "primary_message": summary, "key_facts": list({fact["text"]: fact for fact in facts}.values()), "product_refs": refs,
    }}

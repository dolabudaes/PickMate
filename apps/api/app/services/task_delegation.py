"""Interpret explicit shopping requests and dispatch only supported, validated actions."""

from __future__ import annotations

from datetime import date, datetime, time, timezone
from decimal import Decimal
from hashlib import sha256
import logging
import re
import secrets
from typing import Any, Literal
from urllib.parse import urlsplit, urlunsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from ..db import db, decode_json, encode_json, now_iso, one
from ..harness.agent_llm import AgentModelClient, llm_allowed
from ..owned_products import OwnedProductInput, create_owned_product, get_owned_product, list_owned_products
from ..schemas import PickiComposerTool
from ..task_models import ASSET_TASKS, REMINDERS, Kind
from .conversation_context import load_context, save_context
from .products import get_product, list_products
from .linked_shopping_tasks import (REMINDER_REQUEST, catalog_ids_in_domain, compared_watch_group,
                                    pending_linked_request, requested_catalog_domain)
from .task_management_chat import RECENT_WORK, TASK_LIST, mutate_conversation_task
from .task_schedule_language import IANA_ZONE, IN_DAYS, MONTHLY, RELATIVE_DATE, relative_schedule, reminder_title, strip_reminder_timing

logger = logging.getLogger(__name__)

LINK = re.compile(r"https?://[^\s<>\[\]{}（）]+", re.I)
ASIN_PATH = re.compile(r"/(?:dp|gp/product)/([A-Z0-9]{10})(?:/|$)", re.I)
SKU = re.compile(r"\bB[A-Z0-9]{9}\b", re.I)
PRICE = re.compile(
    r"\$\s*(\d{1,7}(?:,\d{3})*(?:\.\d{1,2})?)|"
    r"(\d{1,7}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:USD\b|dollars?\b|美元|美金)|"
    r"(?:under|below|less than|at most|up to|低于|不超过|降到)\s*(\d{1,7}(?:\.\d{1,2})?)(?![\d.%％])",
    re.I,
)
PERCENT = re.compile(r"(\d{1,3}(?:\.\d{1,2})?)\s*[%％]")
DATE = re.compile(r"\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b")
REFERENCE = re.compile(r"\b(?:this|that|it|first|second|third|your pick)\b|这[款个件]|那[款个件]|第[一二三]", re.I)
WATCH = re.compile(
    r"^\s*(?:(?:could|can|would) you\s+)?(?:please\s+)?(?:track|monitor|watch)\s+|"
    r"\b(?:please|help me)\s+(?:track|monitor|watch)\s+|\bkeep an eye on\b|"
    r"\b(?:alert me|notify me|let me know when)\b.{0,60}\b(?:price|drops?|below|cheaper|stock|available)\b|"
    r"追踪|跟踪|(?:请)?(?:帮我)?监控|持续关注|(?:请)?(?:帮我)?盯着|(?:请)?帮我关注.{1,72}(?:价格|库存)|降价提醒|低于.{0,14}(通知|提醒)|到货提醒",
    re.I,
)
CART_REFERENCE = re.compile(r"\bin (?:my|the|this) (?:shopping )?cart\b|\bmy (?:shopping )?cart\b|购物车", re.I)
CART_PRICE_REQUEST = re.compile(
    r"^(?:请)?(?:帮我)?关注.{0,45}购物车[^。；;\n]{0,65}(?:价格|(?:低于|降到|不超过)\s*\d)",
    re.I,
)
CART_ITEM_COUNT = re.compile(
    r"\b([0-9]{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:products?|items?|listings?|speakers?|soundbars?|earbuds?|headphones?|cables?)\b|"
    r"购物车(?:[里中内]的?|的)?(?:这|那)?([0-9]{1,3}|[一二两三四五六七八九十])[件款个样]", re.I,
)
ITEM_COUNTS = {word: count for count, word in enumerate("one two three four five six seven eight nine ten".split(), 1)}
ITEM_COUNTS.update({word: count for count, word in enumerate("一二三四五六七八九十", 1)})
ITEM_COUNTS["两"] = 2
INFORMATIONAL_START = re.compile(
    r"^\s*(?:(?:please\s+)?(?:do not|don['’]t|never)\b|(?:how|why|when|what)\b|"
    r"(?:请)?(?:不要|别|不用|无需)|(?:怎么|如何|为什么))", re.I,
)
DEAL_OFFER_REQUEST = re.compile(r"\b(?:shipping|delivered total|landed cost|coupon|promo code)\b|运费|优惠券|到手价", re.I)
DEAL_SKILL_REQUEST = re.compile(r"\b(?:find|look for|check|show)\b.{0,30}\b(?:deals?|offers?|discounts?)\b|(?:找|看看|查).{0,14}(?:优惠|折扣|好价)", re.I)
DEAL_CART_REQUEST = re.compile(
    r"^\s*(?:please\s+)?(?:find|compare|show|check|look for|help me find)\b.{0,90}\b(?:cheaper|less expensive|lower|lowest|prices?|deals?|discounts?|save)\b"
    r"|^\s*(?:how can i|can you help me)\s+save\b", re.I,
)
DEAL_PRODUCT_REQUEST = re.compile(
    r"^\s*(?:please\s+)?(?:find|show|check|look for)\b.{0,35}\b(?:cheaper (?:price|seller|store|offer|way to buy)|(?:a better|the best|lowest) (?:deal|price))\b",
    re.I,
)
COMPARE_OFFERS = re.compile(r"\b(?:compare prices|cheapest (?:store|seller|place)|across (?:stores|retailers|merchants)|where can i buy.{0,35}(?:cheapest|lowest))\b|全网比价|哪个平台.{0,10}最便宜|在哪.{0,10}买最便宜", re.I)
RECURRING = re.compile(
    r"\bshopping digest\b|\b(?:weekly|every week)\b.{0,45}\b(?:digest|summary|updates?|changes)\b|"
    r"\b(?:digest|summary|updates?)\b.{0,45}\b(?:weekly|every week)\b|每周.{0,22}(整理|汇总|关注|变化|动态)|购物周报",
    re.I,
)
ALTERNATIVE_MONITOR = re.compile(
    r"\b(?:monitor|track|watch|keep an eye (?:out )?for|notify me about)\b.{0,60}\balternatives?\b|"
    r"\balternatives?\b.{0,70}\b(?:monitor|track|let me know|notify me)\b|"
    r"(?:持续|跟踪|追踪|提醒|关注).{0,20}替代(?:品|方案)|替代(?:品|方案).{0,14}(?:提醒|告诉我|有新)",
    re.I,
)
NEED_WATCH = re.compile(
    r"^\s*(?:please\s+)?(?:watch for|keep an eye out for|keep (?:looking|searching) for|set up a smart watch for)\s+|"
    r"^\s*(?:请)?(?:持续寻找|帮我持续寻找|创建智能监控)[：:\s]*",
    re.I,
)
RATING_CONDITION = re.compile(
    r"(?:\bwith\s+(?:an?\s+)?|\band\s+)?\b(?:an?\s+)?(?:minimum\s+)?(?:average\s+)?rating\s+"
    r"(?:to\s+)?(?:(?P<comparison>above|over|higher than|greater than|at least|of at least|of)\s+)?"
    r"(?P<stars>\d{1,2}(?:\.\d+)?)(?:\s*(?:/\s*5|out of 5|stars?))?", re.I,
)
ADJUSTMENT = re.compile(r"\b(?:price adjustment|price protection|post-purchase price drop)\b|价保|价格保护|补差价", re.I)
REPLENISHMENT = re.compile(r"\b(?:replenish|refill|to restock|replace|reorder|replenishment|need more)\b|补充|补货|更换|续购", re.I)
CADENCE = re.compile(
    r"\bevery\s+(?:(\d{1,3})\s+)?(days?|weeks?)\b|\b(daily|weekly)\b|"
    r"每\s*(\d{1,3})?\s*(天|日|周|星期)",
    re.I,
)
RETURN = re.compile(r"\breturn (?:window|deadline|reminder)\b|退货期限|退货提醒|退货截止", re.I)
WARRANTY = re.compile(r"\bwarrant(?:y|ies)\b|保修", re.I)
REMIND = re.compile(r"\b(?:remind|set a reminder)\b|提醒|记一下|记下", re.I)
GENERAL_REMIND = re.compile(r"\b(?:remind me to|(?:set|create|schedule) (?:a )?(?:shopping )?reminder(?: (?:to|for))?)\s+|(?:请)?提醒我", re.I)
REMINDER_DATE = re.compile(
    r"(?<!\d)(20\d{2})[-/](\d{1,2})[-/](\d{1,2})"
    r"(?:(?:T|\s+(?:at\s+)?)\s*(\d{1,2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?)?"
    r"(?:\s+([A-Za-z_]+(?:/[A-Za-z0-9_+-]+)+|UTC))?", re.I,
)
SAVE = re.compile(r"\b(?:save|bookmark)\b|收藏|保存", re.I)
STOCK = re.compile(r"\b(?:in stock|back in stock|stock|availability|restock)\b|库存|缺货|有货|到货|补货", re.I)
RECORD = re.compile(r"\b(?:record|log|add|remember)\b.{0,60}\b(?:bought|purchased|own)\b|(?:记一下|记下|记录|添加).{0,24}(?:买了|购入|拥有)|(?:买了|购入).{0,32}(?:记一下|记下|记录)", re.I)
CARE_PURCHASE = re.compile(r"^\s*(?:i\s+(?:just\s+)?(?:bought|purchased|own)\b|我(?:刚)?(?:买了|购入|拥有))", re.I)
POSSIBLE_DELEGATION = re.compile(r"\b(?:follow|keep me posted|ping me|check back|tell me when|on my radar)\b|有变化告诉我|跟进|隔几天|到时告诉我|有更好.{0,10}告诉我", re.I)
CONFIRM = re.compile(r"^(?:yes|confirm|go ahead|do it|确认|好|好的|可以|创建|执行)[.!。！\s]*$", re.I)
CANCEL = re.compile(r"^(?:cancel|never mind|stop|算了|取消|先不用)[.!。！\s]*$", re.I)
MERCHANTS = {"amazon.com", "bestbuy.com", "walmart.com", "target.com", "bhphotovideo.com", "newegg.com"}


class TaskPlan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Kind = Field(description="Use price_tracking for a named product's price. Use need_watch only for unspecified products that match a category or set of needs.")
    name: str | None = Field(default=None, max_length=120, description="Product or purchase name from the request, including its brand when provided.")
    merchant: str | None = Field(default=None, max_length=100, description="An explicitly requested seller or store. A brand in the product name is not a seller.")
    variant: str | None = Field(default=None, max_length=100, description="Explicitly requested product version, such as its size or color.")
    condition: Literal["new", "used", "refurbished"] | None = Field(default=None, description="Physical item condition, only when specified by the shopper.")


def merchant_listing(raw: str) -> tuple[str, str | None]:
    parts = urlsplit(raw.rstrip(".,;!?，。！；"))
    hostname = (parts.hostname or "").lower()
    base = hostname.removeprefix("www.")
    if parts.scheme not in {"http", "https"} or base not in MERCHANTS or parts.username or parts.password or parts.port not in {None, 80, 443}:
        raise ValueError("Paste a full product link from Amazon US, Best Buy, Walmart, Target, B&H, or Newegg.")
    match = ASIN_PATH.search(parts.path) if base == "amazon.com" else None
    if match:
        product_id = match.group(1).upper()
        return f"https://www.amazon.com/dp/{product_id}", product_id
    if not parts.path.strip("/"):
        raise ValueError("Paste a product page rather than the store homepage.")
    return urlunsplit(("https", f"www.{base}", parts.path, "", "")), None


def explicit_kind(message: str) -> Kind | None:
    if CART_REFERENCE.search(message) and DEAL_CART_REQUEST.search(message):
        return "cart_deals"
    if reminder := REMINDER_REQUEST.search(message):
        prefix = message[:reminder.start()]
        subject = message[reminder.end():].lstrip()
        # A dated reminder to manage a watch in the future is a reminder,
        # even when its subject contains a price-tracking term.
        if (not prefix.strip() or ((RELATIVE_DATE.search(prefix) or REMINDER_DATE.search(prefix)) and not WATCH.search(prefix))) and re.match(
            r"(?:to\s+)?(?:pause|resume|cancel|stop)\b|暂停|恢复|取消|停止", subject, re.I,
        ):
            return "reminder"
    if ADJUSTMENT.search(message) and (WATCH.search(message) or REMIND.search(message)):
        return "price_adjustment"
    if REMINDER_REQUEST.search(message) and MONTHLY.search(message):
        return "reminder"
    if REPLENISHMENT.search(message) and REMIND.search(message):
        return "replenishment"
    if ALTERNATIVE_MONITOR.search(message):
        return "alternative_monitoring"
    if RECURRING.search(message):
        return "shopping_digest"
    if REMIND.search(message):
        if RETURN.search(message):
            return "return_reminder"
        if WARRANTY.search(message):
            return "warranty_reminder"
    if NEED_WATCH.search(message) and not (LINK.search(message) or SKU.search(message) or REFERENCE.search(message)):
        return "need_watch"
    if WATCH.search(message) or CART_PRICE_REQUEST.search(message):
        return "stock_tracking" if STOCK.search(message) else "price_tracking"
    if COMPARE_OFFERS.search(message) or DEAL_PRODUCT_REQUEST.search(message):
        return "price_comparison"
    if re.search(r"^\s*(?:please\s+)?(?:research\b|(?:check|analyze|summari[sz]e|look up)\s+(?:the\s+)?(?:negative\s+|positive\s+|customer\s+|archived\s+)?reviews?\s+(?:of|for|on)\b)|帮我调研|做一个商品调研", message, re.I):
        return "product_research"
    if re.search(r"^\s*(?:please\s+)?(?:search alternatives for|find alternatives to)\b|帮我查找替代品|替代品调研", message, re.I):
        return "alternative_search"
    if REMINDER_REQUEST.search(message):
        return "reminder"
    return None


def price_in_cents(message: str) -> int | None:
    match = PRICE.search(message)
    if not match:
        return None
    amount = Decimal(next(value for value in match.groups() if value is not None).replace(",", ""))
    return int(amount * 100) if amount > 0 else None


def target_is_exclusive(message: str) -> bool | None:
    if match := PRICE.search(message):
        amount_group = next(index for index, value in enumerate(match.groups(), 1) if value is not None)
        prefix = message[:match.start(amount_group)]
        if re.search(r"(?:\b(?:at most|up to|at or below)|不超过)\s*\$?\s*$", prefix, re.I):
            return False
        if re.search(r"(?:\b(?:under|below|less than)|低于)\s*\$?\s*$", prefix, re.I):
            return True
    return None


def is_price_threshold_reply(text: str) -> bool:
    text = text.rstrip(".!。！").strip()
    amount = re.sub(r"^(?:when\s+(?:it\s+)?(?:drops\s+)?(?:to\s+)?|under\s+|below\s+|at most\s+|低于\s*|不超过\s*|降到\s*)", "", text, flags=re.I)
    percent = re.sub(r"(?:\s+(?:lower|less|off|drop)|\s*降幅)$", "", text, flags=re.I)
    return bool(PRICE.fullmatch(text) or PRICE.fullmatch(amount) or PERCENT.fullmatch(percent))


def cart_watch_products(session_id: str, text: str, attachments: list[str], *, catalog_labels=()) -> list[str]:
    from .shopping_loop import list_cart

    cart_ids = [row["product_id"] for row in list_cart(session_id) if row.get("product")]
    if catalog_labels:
        cart_ids = catalog_ids_in_domain(cart_ids, catalog_labels)
    selected = attachments or cart_ids
    if not selected or len(selected) > 5 or (attachments and not set(attachments).issubset(cart_ids)):
        return []
    count_match = CART_ITEM_COUNT.search(text)
    if count_match:
        count = next(value for value in count_match.groups() if value).casefold()
        if len(selected) != (int(count) if count.isdecimal() else ITEM_COUNTS[count]):
            return []
    elif not attachments and len(selected) > 1 and re.search(r"\b(?:these|those|some)\b|[这那]几", text, re.I):
        return []
    return selected


def deadline(message: str) -> datetime | None:
    match = DATE.search(message)
    if not match:
        return None
    try:
        return datetime.combine(date(*map(int, match.groups())), time(9), tzinfo=timezone.utc)
    except ValueError:
        return None


def explicit_cadence(message: str) -> int | None:
    match = CADENCE.search(message)
    if not match:
        return None
    number, period, fixed, localized_number, localized_period = match.groups()
    days = int(number or localized_number or 1)
    if (period or "").casefold().startswith("week") or (fixed or "").casefold() == "weekly" or localized_period in {"周", "星期"}:
        days *= 7
    return days


def reminder_fields(message: str, fallback_timezone: str | None = None) -> dict[str, Any]:
    fields: dict[str, Any] = {}
    match = REMINDER_DATE.search(message)
    if match:
        year, month, day, hour, minute, second, offset, timezone_name = match.groups()
        if not timezone_name and not offset:
            timezone_name = fallback_timezone
        try:
            if timezone_name:
                ZoneInfo(timezone_name)
                fields["timezone"] = timezone_name
            timestamp = f"{int(year):04}-{int(month):02}-{int(day):02}T{int(hour or 9):02}:{int(minute or 0):02}:{int(second or 0):02}{(offset or '').upper()}"
            fields["due_at"] = datetime.fromisoformat(timestamp).isoformat()
        except (ValueError, ZoneInfoNotFoundError):
            pass
    if not match and (RELATIVE_DATE.search(message) or IN_DAYS.search(message) or MONTHLY.search(message)):
        fields.update(relative_schedule(message, fallback_timezone))
    elif match and fields.get("due_at") and (monthly := MONTHLY.search(message)):
        fields["cadence_months"] = int(monthly["months"] or 1)
    if (cadence := explicit_cadence(message)) is not None:
        fields["cadence_days"] = cadence
    if intent := REMINDER_REQUEST.search(message):
        subject = message[intent.end():]
        subject = REMINDER_DATE.sub(" ", subject, count=1)
        subject = CADENCE.sub(" ", subject, count=1)
        subject = re.sub(r"\s+\b(?:starting|on|at)\s*$", "", subject, flags=re.I).strip(" .，。")
        subject = strip_reminder_timing(subject)
        if subject:
            fields["title"] = reminder_title(subject)
    return fields


def need_watch_fields(message: str, *, selected: bool = False) -> dict[str, Any]:
    intent = NEED_WATCH.search(message)
    if not intent and not selected:
        return {}
    criteria = message[intent.end():] if intent else message
    fields = {}
    if rating := RATING_CONDITION.search(criteria):
        fields["min_rating"] = float(rating["stars"])
        fields["rating_exclusive"] = (rating["comparison"] or "").casefold() in {"above", "over", "higher than", "greater than"}
        criteria = criteria[:rating.start()] + ' ' + criteria[rating.end():]
    if brands := re.search(r"\b(?:by|from)\s+([A-Za-z][A-Za-z0-9&' ,\-]*?)"
                           r"(?=\s+\b(?:under|below|at most|with|before|until|for)\b|[.$，。]|$)", criteria, re.I):
        fields["brands"] = [brand.strip()[:120] for brand in re.split(r"\s+(?:or|and)\s+|\s*,\s*", brands[1], flags=re.I)[:10]]
        criteria = criteria[:brands.start()] + ' ' + criteria[brands.end():]
    query = re.split(
        r"\b(?:under|below|at most|before|until|by|with|for)\b|[$，。,.]|低于|不超过|直到",
        criteria, maxsplit=1, flags=re.I,
    )[0]
    query = re.sub(r"^\s*(?:(?:a|an|the|new)\s+)+", "", query, flags=re.I).strip()
    category = {
        "soundbar": "Soundbar", "soundbars": "Soundbar", "sound bar": "Soundbar", "sound bars": "Soundbar",
        "bluetooth speaker": "Portable Bluetooth Speakers", "bluetooth speakers": "Portable Bluetooth Speakers",
        "speaker": "Speaker", "speakers": "Speaker", "receiver": "Receiver", "receivers": "Receiver",
        "amplifier": "Amplifier", "amplifiers": "Amplifier", "cable": "Cable", "cables": "Cable",
    }.get(query.casefold())
    if (specs := re.search(r"\bwith\s+(.+?)(?=\s+\b(?:under|below|at most|before|until|by|for)\b|\.(?=\s|$)|[，。]|$)", criteria, re.I)):
        fields["required_specs"] = re.split(r"\s+and\s+|,\s*", specs[1].strip(), maxsplit=4, flags=re.I)
    if (use_case := re.search(r"\bfor\s+(.+?)(?=\s+\b(?:under|below|at most|before|until|by|with)\b|[.，。]|$)", criteria, re.I)):
        fields["use_case"] = use_case[1].strip()[:180]
    if category:
        return {**fields, "category": category, "title": f"Smart Watch · {category}"}
    if query and query.casefold() not in {"anything", "something", "item", "items"}:
        return {**fields, "query": query[:180], "title": f"Smart Watch · {query[:160]}"}
    return {}


def owned_product_for_task(session_id: str, message: str, product_id: str | None, owned_product_id: str | None = None):
    if owned_product_id:
        return get_owned_product(session_id, owned_product_id)
    products = list_owned_products(session_id)
    lower = message.casefold()
    matching = [
        product for product in products
        if product.id.casefold() in lower or (
            re.search(r"[\u3400-\u9fff]", product.name) and product.name.casefold() in lower
            or re.search(r"(?<!\w)" + re.escape(product.name.casefold()) + r"(?!\w)", lower)
        )
    ]
    if not matching and product_id:
        matching = [product for product in products if product.catalog_product_id == product_id]
    return matching[0] if len(matching) == 1 else None


def constraint_fields(message: str) -> dict[str, Any]:
    fields: dict[str, Any] = {}
    price = price_in_cents(message)
    if price is not None:
        fields["target_price_minor"] = price
        if (exclusive := target_is_exclusive(message)) is not None:
            fields["target_exclusive"] = exclusive
    percent = PERCENT.search(message)
    if percent and 0 < float(percent.group(1)) < 100:
        fields["threshold_percent"] = float(percent.group(1))
    due = deadline(message)
    if due:
        fields["due_at"] = due.isoformat()
    for pattern, result in [
        (r"\brefurbished\b|翻新", "refurbished"),
        (r"\bused\b|二手", "used"),
        (r"\b(?:new only|brand new)\b|只要全新|全新", "new"),
    ]:
        if re.search(pattern, message, re.I):
            fields["condition"] = result
            break
    for matcher, merchant in [
        (r"\bamazon\b|亚马逊", "Amazon"), (r"\bbest\s*buy\b|百思买", "Best Buy"),
        (r"\bwalmart\b|沃尔玛", "Walmart"), (r"\bnewegg\b|新蛋", "Newegg"),
    ]:
        if re.search(r"(?:from|at|on|商家|仅限|只看)\s*(?:" + matcher + ")", message, re.I):
            fields["merchant"] = merchant
            break
    return fields


def product_name_hint(message: str) -> str:
    text = LINK.sub("", message)
    text = PRICE.sub("", text)
    text = PERCENT.sub("", text)
    text = re.split(r"\b(?:and|when|if|until|for under)\b|[,，]|低于|降到|恢复库存|降价后", text, maxsplit=1, flags=re.I)[0]
    text = re.sub(r"^(?:please\s+|could you\s+|帮我|请帮我|请)", "", text, flags=re.I)
    text = re.sub(r"^(?:(?:(?:track|monitor|watch|keep an eye (?:out )?for)\s+(?:cheaper\s+)?alternatives?\s+(?:for|to)|track|monitor|watch|check|compare prices (?:for|of)|keep an eye on|save|bookmark|research|look up reviews for|search alternatives for|find alternatives to))\s+|^(?:持续关注|关注|追踪|跟踪|收藏|保存|调研)", "", text, flags=re.I)
    text = re.sub(r"\s+(?:prices?|listing|product|cost)$|的价格$|的库存$", "", text, flags=re.I).strip(" .，。")
    return text[:120] if len(text) >= 3 and not REFERENCE.fullmatch(text) and not re.fullmatch(r"(?:the price|price|商品|价格|商品价格)", text, re.I) else ""


def find_listing(message: str, product_id: str | None, session_id: str, conversation_id: str | None, hint: str = "") -> tuple[dict | None, str | None, list[dict]]:
    link = LINK.search(message)
    if link:
        url, asin = merchant_listing(link.group())
        return (get_product(asin) if asin else None), url, []
    sku = SKU.search(message)
    if sku:
        product = get_product(sku.group().upper())
        if product:
            return product, None, []
    if product_id and (not hint or REFERENCE.search(message)):
        item = get_product(product_id)
        if item:
            return item, None, []
    if conversation_id and REFERENCE.search(message):
        from .shopping_conversation_state import load_shopping_state, resolve_product_references

        references = resolve_product_references(
            message, product_id=product_id, shop_state=load_shopping_state(conversation_id, session_id),
            session_context=load_context(conversation_id, session_id),
        )
        if references and (item := get_product(references[0])):
            return item, None, []
    if hint:
        candidates = list_products(q=hint, limit=4)
        exact = [product for product in candidates if product.get("name", "").lower() == hint.lower()]
        if len(exact) == 1:
            return exact[0], None, []
        if len(candidates) == 1:
            return candidates[0], None, []
        return None, None, candidates
    return None, None, []


def update_pending(session_id: str, conversation_id: str | None, plan: dict | None) -> None:
    if conversation_id:
        context = load_context(conversation_id, session_id)
        if plan:
            context["pending_task_delegation"] = plan
        else:
            context.pop("pending_task_delegation", None)
        save_context(conversation_id, session_id, context)


async def model_task_plan(message: str) -> TaskPlan | None:
    if not llm_allowed():
        return None
    tool = {"type": "function", "function": {
        "name": "propose_shopping_task",
        "description": "Propose a background shopping task explicitly requested by the shopper.",
        "parameters": TaskPlan.model_json_schema(),
    }}
    instructions = (
        "Identify the kind and subject of an explicitly delegated shopping task. "
        "Omit optional fields the user did not give. The condition field only accepts the physical item condition. "
        "The application reads targets, dates, and cadence directly from the request. Do not put them in tool arguments. "
        'For example, for "Keep me posted when SoundCore Motion 300 is below $75", call the tool with '
        '{"kind":"price_tracking","name":"SoundCore Motion 300"}. '
        "Use need_watch only for finding any products that meet an open-ended need. "
        "Alternative monitoring recurs and alternative search runs once. A price adjustment watch applies to an existing purchase. "
        "Never execute a purchase. Call the tool only for a delegated task."
    )
    messages = [{"role": "system", "content": instructions}, {"role": "user", "content": message}]
    try:
        result = await AgentModelClient().propose_background_task(messages, [tool])
        calls = [call for call in result["tool_calls"] if call["name"] == "propose_shopping_task"]
        if len(calls) != 1:
            return None
        plan = TaskPlan.model_validate(calls[0]["arguments"])
        if plan.merchant and not re.search(
            r"(?:\b(?:from|at|on)\s+(?:the\s+)?|(?:商家|仅限|只看)\s*)"
            + re.escape(plan.merchant) + r"(?!\w)", message, re.I,
        ):
            plan.merchant = None
        if plan.variant and plan.variant.casefold() not in message.casefold():
            plan.variant = None
        plan.condition = constraint_fields(message).get("condition")
        return plan
    except (ValueError, TypeError, KeyError, RuntimeError):
        logger.info("Shopping task proposal unavailable", exc_info=False)
        return None
    except Exception:
        logger.warning("Shopping task model request failed", exc_info=False)
        return None


async def delegate_shopping(
    session_id: str, message: str, product_id: str | None = None, conversation_id: str | None = None,
    *, product_ids: list[str] | None = None, timezone_name: str | None = None, tool: PickiComposerTool | None = None,
    owned_product_id: str | None = None, request_id: str | None = None,
) -> dict:
    from ..harness.actions import save_to_saved_and_cart
    from ..task_store import create_task
    from .planner_draft import CHAT_PLAN_REQUEST, build_home_audio_plan, draft_from_chat
    from .purchase_followup import compatible_accessories, record_purchase_followup
    from .taste_learning import manage_chat_preferences

    text = message.strip()
    if not text:
        return {"status": "unmatched"}
    if preference_result := manage_chat_preferences(session_id, text):
        return preference_result
    if INFORMATIONAL_START.search(text) and not (TASK_LIST.search(text) or RECENT_WORK.search(text)
                                           or (CART_REFERENCE.search(text) and DEAL_CART_REQUEST.search(text))):
        return {"status": "unmatched"}
    attached = product_ids or ([product_id] if product_id else [])
    if not owned_product_id and (followup := record_purchase_followup(session_id, conversation_id, text, attached, timezone_name)):
        return followup
    if accessories := compatible_accessories(text, attached):
        return accessories
    if changed := mutate_conversation_task(session_id, conversation_id, text, timezone_name, attached_product_ids=attached):
        return changed
    kind = explicit_kind(text)
    if draft := build_home_audio_plan(session_id, text, attached):
        from ..shopping_planner import create_plan

        try:
            plan = create_plan(session_id, draft, idempotency_key=encode_json([conversation_id, " ".join(text.casefold().split()), attached]))
        except HTTPException as error:
            if error.status_code != 409:
                raise
            return {"status": "clarification", "message": error.detail}
        summary = ("I saved a home audio shopping plan with catalog options you can review and edit."
                   if any(item["candidate_ids"] for item in plan["items"])
                   else "I saved your home audio plan. I couldn’t find compatible bookshelf speakers within your budget.")
        return {"status": "plan_created", "message": summary,
                "plan_id": plan["id"], "plan_name": plan["name"], "plan_budget_minor": plan["budget_minor"], "plan_currency": plan["currency"]}
    if CHAT_PLAN_REQUEST.search(text) or (tool == "planner" and not (kind or CANCEL.fullmatch(text) or CONFIRM.fullmatch(text))):
        draft = await draft_from_chat(text, list(dict.fromkeys(product_ids or ([product_id] if product_id else []))))
        return {
            "status": "plan_draft",
            "message": "I drafted a shopping plan. Review and save it in Shopping Planner." if draft.items
            else "I started a plan from your goal. You can add the items and save it in Shopping Planner.",
            "plan_draft": draft.model_dump(mode="json"),
        }
    context = load_context(conversation_id, session_id) if conversation_id else {}
    attachments = list(dict.fromkeys(product_ids or []))
    if compound := pending_linked_request(session_id, conversation_id, text, context, attachments or ([product_id] if product_id else []), timezone_name, tool, request_id=request_id):
        return compound
    unfinished = context.get("pending_task_delegation") or {}
    linked = context.get("linked_listing") or {}
    if len(attachments) == 1:
        product_id = attachments[0]
    if unfinished and CANCEL.fullmatch(text):
        update_pending(session_id, conversation_id, None)
        return {"status": "clarification", "message": "I cleared that unfinished task."}

    matches_selected_tool = (
        tool is None
        or (tool == "price" and unfinished.get("kind") == "price_tracking")
        or (tool == "deals" and unfinished.get("kind") == "price_comparison")
        or (tool == "reminders" and unfinished.get("kind") == "reminder")
        or (tool == "smart" and unfinished.get("kind") == "need_watch")
        or (tool == "research" and unfinished.get("kind") == "product_research")
        or (tool == "care" and unfinished.get("kind") in REMINDERS | ASSET_TASKS)
    )
    pending = unfinished if matches_selected_tool else {}

    link = LINK.search(text)
    if not kind and not pending:
        if tool == "price" and (is_price_threshold_reply(text) or LINK.fullmatch(text) or SKU.fullmatch(text)):
            kind = "price_tracking"
        elif tool == "deals" and (DEAL_OFFER_REQUEST.search(text) or DEAL_SKILL_REQUEST.search(text)):
            kind = "price_comparison"
        elif tool == "reminders" and not (CANCEL.fullmatch(text) or CONFIRM.fullmatch(text)):
            kind = "reminder"
        elif tool in {"smart", "research"} and not (CANCEL.fullmatch(text) or CONFIRM.fullmatch(text)):
            kind = {"smart": "need_watch", "research": "product_research"}[tool]
    derived_cart_products = False
    if kind == "price_tracking" and CART_REFERENCE.search(text) and not (link or SKU.search(text)):
        resolved_cart = cart_watch_products(session_id, text, attachments or ([product_id] if product_id else []),
                                            catalog_labels=requested_catalog_domain(text))
        if not resolved_cart:
            return {"status": "clarification", "message": "Select the exact products from your cart. A Price Watch can follow up to five products."}
        derived_cart_products = not attachments
        attachments = resolved_cart
        product_id = attachments[0] if len(attachments) == 1 else None
    elif kind == "price_tracking" and not (link or SKU.search(text)):
        group = compared_watch_group(text, attached, context)
        if group == []:
            return {"status": "clarification", "message": "Select the exact products for this Price Watch."}
        if group:
            derived_cart_products = not attachments
            attachments = group
            product_id = None

    if kind == "replenishment" and GENERAL_REMIND.search(text) and not owned_product_for_task(session_id, text, product_id, owned_product_id):
        kind = "reminder"
    if SAVE.search(text) and (link or SKU.search(text) or (linked.get("product_id") and REFERENCE.search(text))) and kind is None:
        try:
            product, _, _ = find_listing(text, product_id or linked.get("product_id"), session_id, conversation_id)
        except ValueError as error:
            return {"status": "unsupported", "message": str(error)}
        if not product:
            return {"status": "unsupported", "message": "This listing is outside the current catalog. You can still enter its supported store URL when starting a tracking task."}
        save_to_saved_and_cart(session_id, conversation_id, product["id"], "Saved from a product link")
        return {"status": "saved", "message": "Saved to My Picks from the catalog listing.", "product": product}

    if not kind and not pending and (RECORD.search(text) or tool == "care" and CARE_PURCHASE.search(text)):
        name = re.split(r"(?:\b(?:bought|purchased|own)\b|买了|购入|拥有)", text, maxsplit=1, flags=re.I)[-1]
        name = re.sub(r"[,，].*$|\b(?:yesterday|today)\b|昨天|今天", "", name, flags=re.I).strip(" .，。")[:160]
        if len(name) >= 2:
            asset = create_owned_product(session_id, OwnedProductInput(name=name))
            return {"status": "recorded", "message": f"Added {asset.name} to My Stuff.", "asset_id": asset.id}

    if not kind and not pending and (tool == "memory" or re.match(r"^\s*(?:please\s+)?remember that\b", text, re.I)):
        from .taste_learning import process_turn

        memory = process_turn(session_id, conversation_id, text, "message", product_id)
        if memory.get("taste_saved"):
            return {"status": "saved", "message": memory["taste_acknowledgement"], "taste_saved": memory["taste_saved"]}
        return {"status": "clarification", "message": "Tell me a lasting shopping preference to remember, or ask to see your saved preferences."}
    if not kind and not pending and tool == "care":
        return {"status": "clarification", "message": "Tell me what you bought, or attach a purchase and tell me which follow-up to schedule."}

    if kind:
        plan = {"kind": kind, "idempotency_key": secrets.token_hex(16)}
        if kind == "replenishment":
            plan["requires_confirmation"] = True
    elif pending:
        plan = dict(pending)
        kind = plan["kind"]
    elif POSSIBLE_DELEGATION.search(text) and (proposal := await model_task_plan(text)):
        plan = {
            **proposal.model_dump(exclude_none=True),
            "requires_confirmation": True, "idempotency_key": secrets.token_hex(16),
        }
        kind = proposal.kind
    elif link and not pending and LINK.fullmatch(text.rstrip(".,;!?，。！；")):
        try:
            product, url, _ = find_listing(text, product_id, session_id, conversation_id)
        except ValueError as error:
            return {"status": "unsupported", "message": str(error)}
        if conversation_id:
            context["linked_listing"] = {"product_id": product["id"] if product else None, "product_url": url}
            save_context(conversation_id, session_id, context)
        if product:
            return {"status": "clarification", "product": product, "message": "I matched this link to the product catalog. Ask me to save it or track its price."}
        if url:
            update_pending(session_id, conversation_id, {"kind": "price_tracking", "product_url": url, "idempotency_key": secrets.token_hex(16)})
        return {"status": "clarification", "message": "I recognized the store link. Give me a target price or percentage change to start tracking it."}
    else:
        return {"status": "unmatched"}

    if (
        plan.get("requires_confirmation") and CONFIRM.fullmatch(text)
        or pending.get("requires_confirmation") and kind == pending.get("kind") and explicit_kind(text)
    ):
        plan.pop("requires_confirmation", None)

    if kind == "replenishment" and not CONFIRM.fullmatch(text):
        plan["requires_confirmation"] = True
    constraints = constraint_fields(text)
    if kind in ASSET_TASKS:
        due = deadline(text)
        if due:
            plan["due_at"] = (
                due.replace(hour=23, minute=59, second=59).isoformat()
                if kind == "price_adjustment" else due.isoformat()
            )
        if kind == "price_adjustment" and "condition" in constraints:
            plan["condition"] = constraints["condition"]
        if kind == "replenishment" and (cadence := explicit_cadence(text)) is not None:
            plan["cadence_days"] = cadence
        if not plan.get("asset_id"):
            asset = owned_product_for_task(session_id, text, product_id, owned_product_id)
            if not asset:
                update_pending(session_id, conversation_id, plan)
                return {"status": "clarification", "message": "Which purchase should I use? Enter its name as shown in My Stuff."}
            plan["asset_id"] = asset.id
            plan["name"] = asset.name
        if kind == "price_adjustment" and not plan.get("due_at"):
            update_pending(session_id, conversation_id, plan)
            return {"status": "clarification", "message": "Until what date should I check for a lower matched offer? Enter the deadline as YYYY-MM-DD."}
        if kind == "replenishment":
            if not 1 <= plan.get("cadence_days", 0) <= 365:
                update_pending(session_id, conversation_id, plan)
                return {"status": "clarification", "message": "How often should I remind you? Enter an interval from 1 to 365 days, such as “every 30 days”."}
            if plan.get("requires_confirmation"):
                update_pending(session_id, conversation_id, plan)
                if not conversation_id:
                    return {"status": "clarification", "message": "Open a Picki conversation or My Stuff to confirm this recurring reminder."}
                starting = f" starting {plan['due_at'][:10]}" if plan.get("due_at") else ""
                return {"status": "clarification", "message": f"Reply “confirm” to schedule a reminder for {plan['name']} every {plan['cadence_days']} days{starting}."}
    elif kind not in REMINDERS | {"need_watch", "cart_deals"}:
        if kind != "price_tracking":
            constraints.pop("target_exclusive", None)
        plan.update(constraints)
    if kind == "reminder":
        topic_or_time = tool == "reminders" or (pending and pending.get("kind") == "reminder")
        if zone_answer := IANA_ZONE.fullmatch(text):
            timezone_name = zone_answer.group()
        reminder_text = plan.get("pending_reminder_text", text) if zone_answer else text
        try:
            plan.update(reminder_fields(reminder_text, timezone_name or plan.get("timezone")))
            if not zone_answer or plan.get("due_at"):
                plan.pop("pending_reminder_text", None)
        except ValueError as error:
            if RELATIVE_DATE.search(reminder_text) or IN_DAYS.search(reminder_text) or MONTHLY.search(reminder_text):
                plan["pending_reminder_text"] = reminder_text
            update_pending(session_id, conversation_id, plan)
            return {"status": "clarification", "message": str(error)}
        if topic_or_time and not plan.get("title") and not REMINDER_REQUEST.search(reminder_text) and not CONFIRM.fullmatch(text):
            subject = strip_reminder_timing(REMINDER_DATE.sub(" ", reminder_text))
            if subject:
                plan["title"] = reminder_title(subject)
        if plan.get("name") and not plan.get("title"):
            plan["title"] = plan["name"]
        if product_id and len(attachments) <= 1:
            plan["product_id"] = product_id
        if not plan.get("title") or not plan.get("due_at"):
            update_pending(session_id, conversation_id, plan)
            return {"status": "clarification", "message": "What should I remind you about, and when? Include a date and time such as 2027-04-03 at 09:30 America/New_York."}
    elif kind in REMINDERS:
        try:
            plan.update({key: value for key, value in reminder_fields(text, timezone_name).items() if key in {"due_at", "timezone"}})
        except ValueError as error:
            update_pending(session_id, conversation_id, plan)
            return {"status": "clarification", "message": str(error)}
    if kind in REMINDERS and owned_product_id:
        asset = get_owned_product(session_id, owned_product_id)
        if not asset:
            return {"status": "clarification", "message": "That purchase is no longer in My Stuff."}
        plan["asset_id"] = asset.id
        if kind in {"return_reminder", "warranty_reminder"} and not plan.get("due_at"):
            recorded_deadline = asset.return_by if kind == "return_reminder" else asset.warranty_until
            if recorded_deadline and timezone_name:
                try:
                    plan.update(due_at=datetime.combine(recorded_deadline, time(9), ZoneInfo(timezone_name)).isoformat(), timezone=timezone_name)
                except ZoneInfoNotFoundError:
                    return {"status": "clarification", "message": "Choose a valid time zone for this reminder."}
    if kind == "price_tracking" and owned_product_id:
        asset = get_owned_product(session_id, owned_product_id)
        if not asset or not asset.catalog_product_id or product_id != asset.catalog_product_id:
            return {"status": "clarification", "message": "Link the purchase to its catalog product before tracking its price."}
        plan["asset_id"] = asset.id
    if kind == "need_watch":
        plan.update(need_watch_fields(text, selected=tool == "smart"))
        plan.update({key: value for key, value in constraints.items() if key in {"target_price_minor", "target_exclusive", "due_at"}})
        if not (plan.get("query") or plan.get("category")):
            query = (plan.get("name") or text).strip() if pending or plan.get("name") else ""
            if query and not (PRICE.search(query) or CONFIRM.fullmatch(query)):
                plan["query"] = query[:180]
            else:
                update_pending(session_id, conversation_id, plan)
                return {"status": "clarification", "message": "What product type or search terms should I watch for?"}
    needs_product = kind in {"price_tracking", "price_comparison", "stock_tracking", "product_research", "alternative_search", "alternative_monitoring"}
    if linked and REFERENCE.search(text) and not link and not product_id:
        product_id = linked.get("product_id")
        if linked.get("product_url"):
            plan.setdefault("product_url", linked["product_url"])
    if needs_product and len(attachments) > 1 and not (link or SKU.search(text)):
        if kind != "price_tracking" or len(attachments) > 5:
            return {"status": "clarification", "message": "Select the exact product for this task. A Price Watch can follow up to five attached products."}
        plan.pop("product_id", None)
        plan.pop("product_url", None)
        plan.pop("product_name", None)
        plan["product_ids"] = attachments
    if needs_product and not plan.get("product_ids") and (
        link or product_id or not (plan.get("product_id") or plan.get("product_url"))
    ):
        hint = str(plan.get("name") or (product_name_hint(text) if not (PRICE.fullmatch(text) or CONFIRM.fullmatch(text)) else ""))
        if attachments and product_id:
            hint = ""
        try:
            product, url, candidates = find_listing(text, product_id, session_id, conversation_id, hint)
        except (ValueError, UnicodeError) as error:
            update_pending(session_id, conversation_id, plan)
            return {"status": "clarification", "message": str(error)}
        if product:
            plan["product_id"] = product["id"]
            plan["product_name"] = product["name"]
        elif not url and not plan.get("product_id"):
            update_pending(session_id, conversation_id, plan)
            matches = ", ".join(str(item["id"]) for item in candidates)
            message = f"Which listing should I use? Choose an exact catalog ID ({matches}) or paste the full product link." if matches else "Which product should I follow? Paste the full store link, catalog ID, or select a product from the catalog."
            return {"status": "clarification", "message": message}
        if url and kind in {"product_research", "alternative_search", "alternative_monitoring"} and not product:
            update_pending(session_id, conversation_id, plan)
            return {"status": "clarification", "message": "This check uses the installed catalog. Choose a product from the catalog or enter its exact catalog ID."}
        if url:
            plan["product_url"] = url
    if kind == "price_tracking" and not (plan.get("target_price_minor") or plan.get("threshold_percent")):
        update_pending(session_id, conversation_id, plan)
        return {"status": "clarification", "message": "What price or percentage drop should trigger an alert? For example, $180 or 10% lower.",
                **({"product_ids": attachments} if derived_cart_products else {})}
    if kind in REMINDERS and not plan.get("due_at"):
        update_pending(session_id, conversation_id, plan)
        return {"status": "clarification", "message": "What date should I use for the reminder? Enter it as YYYY-MM-DD."}
    if plan.get("requires_confirmation"):
        update_pending(session_id, conversation_id, plan)
        return {"status": "clarification", "message": "I can create a background task for this request. Reply “confirm” to start it."}

    payload = {name: value for name, value in plan.items() if name not in {"name", "requires_confirmation", "pending_reminder_text"}}
    if kind in REMINDERS and request_id and conversation_id:
        digest = sha256(encode_json([conversation_id, request_id, kind, text, attachments, product_id, owned_product_id]).encode()).hexdigest()
        payload["idempotency_key"] = f"reminder:{digest}"
    if kind in {"return_reminder", "warranty_reminder"}:
        subject = plan.get("name") or product_name_hint(text)
        if subject and not DATE.search(subject):
            label = "Return" if kind == "return_reminder" else "Warranty"
            payload["title"] = f"{label} reminder · {subject}"[:160]
    try:
        task = create_task(session_id, payload, conversation_id=conversation_id)
    except (ValidationError, ValueError, HTTPException) as error:
        if isinstance(error, HTTPException):
            if error.status_code not in {404, 409, 422}:
                raise
            detail = error.detail
        else:
            detail = error.errors()[0]["msg"] if isinstance(error, ValidationError) else str(error)
        update_pending(session_id, conversation_id, plan)
        return {"status": "clarification", "message": detail}
    update_pending(session_id, conversation_id, None)
    message = "Task created. Open My Tasks to see its next run and results."
    if task["quote_mode"] == "simulated":
        message = "Task created in the simulated market. Open My Tasks to see its next run and results."
    if kind == "replenishment":
        message = "Replenishment reminder scheduled. Open My Tasks to see the next reminder."
    if kind in REMINDERS:
        message = "Reminder scheduled."
    return {"status": "created", "message": message, "task": task,
            **({"product_ids": attachments} if derived_cart_products else {})}


def record_delegated_turn(
    session_id: str, conversation_id: str, message: str, result: dict, *, product_ids: list[str] | None = None,
) -> None:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT state_json FROM picki_conversations WHERE id=? AND session_id=?", (conversation_id, session_id),
        ).fetchone()
        if not row:
            return
        state = decode_json(row["state_json"], {})
        if not isinstance(state, dict):
            state = {}
        messages = state.get("messages")
        if not isinstance(messages, list):
            messages = []
        if len(messages) >= 2 and all(isinstance(entry, dict) for entry in messages[-2:]) and messages[-2].get("text") == message:
            previous = messages[-1]
            previous_ids = [entry.get("id") for entry in previous.get("agentTasks") or [previous.get("agentTask")] if isinstance(entry, dict)]
            current_ids = [entry["id"] for entry in result.get("tasks") or [result.get("task")] if isinstance(entry, dict)]
            if (result["status"] == "created" and current_ids and current_ids == previous_ids) or (
                result.get("removed_product_id") and result["removed_product_id"] == previous.get("removedProductId")
            ) or (
                result.get("plan_id") and result["plan_id"] == previous.get("planId")
            ) or (
                result.get("asset_id") and result["asset_id"] == previous.get("ownedAssetId") and
                (result.get("task") or {}).get("id") == (previous.get("agentTask") or {}).get("id")
            ):
                return
        if not messages or not isinstance(messages[-1], dict) or messages[-1].get("from") != "you" or messages[-1].get("text") != message:
            messages.append({"id": f"you-{secrets.token_hex(8)}", "from": "you", "text": message})
        now = now_iso()
        if product_ids:
            messages[-1]["productIds"] = product_ids
            conn.executemany(
                """INSERT OR IGNORE INTO conversation_products
                (conversation_id, session_id, product_id, created_at) VALUES(?,?,?,?)""",
                ((conversation_id, session_id, product_id, now) for product_id in product_ids),
            )
        reply = {"id": f"picki-{secrets.token_hex(8)}", "from": "picki", "text": result["message"]}
        if result.get("task"):
            reply["agentTask"] = result["task"]
        if result.get("tasks"):
            reply["agentTasks"] = result["tasks"]
        if result.get("removed_product_id"):
            reply["removedProductId"] = result["removed_product_id"]
        if result.get("activity"):
            reply["agentActivity"] = result["activity"]
        if result.get("product"):
            reply["product"] = result["product"]
        if result.get("asset_id"):
            reply["ownedAssetId"] = result["asset_id"]
        if result.get("plan_draft"):
            reply["planDraft"] = result["plan_draft"]
        if result.get("plan_id"):
            reply.update({"planId": result["plan_id"], "planName": result.get("plan_name"),
                          "planBudgetMinor": result.get("plan_budget_minor"), "planCurrency": result.get("plan_currency")})
        if result.get("structured_response"):
            reply["structured"] = result["structured_response"]
        if result.get("taste_saved"):
            reply["tasteSaved"] = result["taste_saved"]
        messages.append(reply)
        state["messages"] = messages[-100:]
        conn.execute(
            "UPDATE picki_conversations SET state_json=?, updated_at=? WHERE id=? AND session_id=?",
            (encode_json(state), now, conversation_id, session_id),
        )

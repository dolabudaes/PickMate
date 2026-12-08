"""Turn a shopping goal into an editable draft without writing to the workspace."""
from datetime import date
from decimal import Decimal, InvalidOperation
import logging
import re

from pydantic import Field

from ..db import AUTHORIZED_CATEGORY, product_query, query
from ..harness.agent_llm import AgentModelClient, llm_allowed
from ..planner_models import Item, PlanDraft
from .products import get_products
from .taste_retriever import retrieve_for_task

logger = logging.getLogger(__name__)

DATE = re.compile(r"\b20\d{2}-\d{2}-\d{2}\b")
USD_NUMBER = r"(?:\d{1,3}(?:,\d{3}){1,2}|\d{1,9})(?:\.\d{1,2})?"
USD_AMOUNT = rf"(?:\$\s*({USD_NUMBER})|({USD_NUMBER})\s*(?:USD\b|美元|美金))"
TOTAL_BUDGET = re.compile(r"(?:\b(?:total budget|budget)(?:\s+of)?|预算|总预算)\s*[:：]?\s*" + USD_AMOUNT, re.I)
ITEM_PRICE = re.compile(r"\(\s*" + USD_AMOUNT + r"\s*\)\s*$", re.I)
PLAN_REQUEST = re.compile(
    r"^(?:(?:please\s+)?(?:help me\s+)?(?:create|make|draft|organize)\s+(?:a\s+)?(?:shopping\s+)?(?:plan|list)\s*(?:for\s+)?[：:]?\s*|"
    r"(?:请)?(?:帮我)?(?:创建|列出|制定|整理)(?:一份|一个)?(?:购物|采购)?(?:计划|清单)[：:]?\s*)", re.I,
)
CHAT_PLAN_REQUEST = re.compile(
    r"^(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:help\s+me\s+)?"
    r"(?:create|make|draft|organize|organise|build|put together|plan)\b[^.!?\n]{0,95}"
    r"\b(?:shopping (?:plan|checklist|list)|purchase plan|purchases)\b|"
    r"^(?:请)?(?:帮我)?(?:把.{1,42})?(?:创建|列出|制定|整理|安排|做|转成).{0,22}(?:购物|采购|购买)(?:计划|清单)",
    re.I,
)
HOME_AUDIO_PLAN = re.compile(
    r"^(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:help\s+me\s+)?"
    r"(?:plan|set up|put together|build)\s+(?:an?\s+|my\s+)?home (?:audio|stereo|sound) setup\b", re.I,
)
CEILING = re.compile(r"\b(?:under|below|up to|at most)\s*" + USD_AMOUNT, re.I)
BOOKSHELF = """LOWER(json_extract(data,'$.categories')) LIKE '%bookshelf speakers%'
    AND (LOWER(title) LIKE '%powered%' OR LOWER(title) LIKE '%active%') AND LOWER(data) LIKE '%rca%'"""
STEREO_CABLE = """LOWER(title) LIKE '%rca%' AND LOWER(title) LIKE '%cable%'
    AND (LOWER(title) LIKE '%3.5mm%' OR LOWER(title) LIKE '%3.5 mm%')
    AND LOWER(title) NOT LIKE '%female%' AND LOWER(title) NOT LIKE '%rca jack%'"""


class SuggestedItem(Item):
    candidate_ids: list[str] = Field(default_factory=list, max_length=0)


class SuggestedPlan(PlanDraft):
    items: list[SuggestedItem] = Field(default_factory=list, max_length=12)


def dollars(match):
    text = next(group for group in match.groups() if group is not None)
    return int(Decimal(text.replace(",", "")) * 100)


def build_home_audio_plan(session_id: str, message: str, product_ids=()) -> PlanDraft | None:
    """Build an editable, budgeted starter from this shopper's cart and the catalog."""
    budget_match = TOTAL_BUDGET.search(message) or CEILING.search(message)
    if not HOME_AUDIO_PLAN.search(message.strip()) or not budget_match:
        return None
    budget = dollars(budget_match)
    if not 0 < budget <= 10**12:
        return None
    cart = query("SELECT product_id FROM cart_items WHERE session_id=? ORDER BY created_at DESC, product_id LIMIT 60", (session_id,))
    preferred = list(dict.fromkeys([*product_ids, *(row["product_id"] for row in cart)]))
    taste = retrieve_for_task(session_id, category_hint="speakers", message=message, session_context={})
    memories = taste["category_specific"] + taste["global"]
    compact = any(pref.get("facet") == "style" and pref.get("value") == "compact" for pref in memories)
    budget_hint = next((pref.get("value") for pref in memories if pref.get("facet") == "budget"), None)
    try:
        preferred_spend = max(0, min(budget, int(Decimal(budget_hint) * 100))) if budget_hint else 0
    except (InvalidOperation, ValueError, OverflowError):
        preferred_spend = 0

    def shortlist(filters, ceiling, limit):
        # Use a fixed catalog filter and bind every value supplied by the shopper.
        priority = "CASE product_id " + " ".join(f"WHEN ? THEN {index}" for index in range(len(preferred)))
        order = f"{priority} ELSE {len(preferred)} END, " if preferred else ""
        params = [AUTHORIZED_CATEGORY, ceiling, *preferred]
        if filters == BOOKSHELF:
            if preferred_spend:
                order += "CASE WHEN ROUND(price*100)<=? THEN 0 ELSE 1 END, "
                params.append(preferred_spend)
            if compact:
                order += "CASE WHEN LOWER(title) LIKE '%compact%' OR LOWER(json_extract(data,'$.features')) LIKE '%compact%' THEN 0 ELSE 1 END, "
        rows = product_query(
            f"SELECT product_id FROM products WHERE main_category=? AND price>0 AND ROUND(price*100)<=? AND ({filters}) "
            f"ORDER BY {order} rating_number DESC, price, product_id LIMIT ?",
            (*params, limit),
        )
        return [row["product_id"] for row in rows]

    cable_budget = min(budget // 10, 5000)
    speakers = shortlist(BOOKSHELF, budget - cable_budget, 3)
    cables = shortlist(STEREO_CABLE, cable_budget, 2) if speakers else []
    if not speakers:
        speakers = shortlist(BOOKSHELF, budget, 3)
    items = [Item(name="Powered bookshelf speakers", budget_minor=budget - (cable_budget if cables else 0), candidate_ids=speakers)]
    if cables:
        items.append(Item(name="3.5 mm to RCA audio cable", budget_minor=cable_budget, candidate_ids=cables))
    return PlanDraft(name="Home audio setup", budget_minor=budget, items=items)


def local_draft(goal):
    goal = PLAN_REQUEST.sub("", goal).strip() or goal
    deadline = None
    if matched := DATE.search(goal):
        try:
            deadline = date.fromisoformat(matched[0])
        except ValueError:
            pass
    total = TOTAL_BUDGET.search(goal)
    title, separator, checklist = re.split(r"([：:]|\n)", goal, maxsplit=1) if re.search(r"[：:\n]", goal) else (goal, "", "")
    if total and total.start() < len(title):
        title = title[:total.start()]
        separator = ""
    title = re.sub(r"(?:\b(?:by|before)\s+|截止(?:到)?\s*)20\d{2}-\d{2}-\d{2}.*$", "", title, flags=re.I)
    title = title.strip(" .。;；，,-") or "Shopping plan"
    items = []
    if separator and checklist:
        budget = TOTAL_BUDGET.search(checklist)
        if budget:
            checklist = checklist[:budget.start()]
        checklist = re.sub(r"(?:\b(?:by|before)\s+|截止(?:到)?\s*)20\d{2}-\d{2}-\d{2}.*$", "", checklist, flags=re.I)
        for part in re.split(r",(?!\d{3}\b)|[，、;；\n]", checklist):
            text = re.sub(r"^\s*(?:[-*•]\s+|\d+[.)、]\s*|and\s+)", "", part, flags=re.I).strip(" .。-\t")
            amount = ITEM_PRICE.search(text)
            name = (text[:amount.start()] if amount else text).strip()
            if name:
                items.append(Item(name=name[:160], budget_minor=dollars(amount) if amount else None))
            if len(items) == 12:
                break
    return PlanDraft(name=title[:160], budget_minor=dollars(total) if total else None, deadline=deadline, items=items)


async def draft_plan(goal: str) -> PlanDraft:
    partial = local_draft(goal)
    if partial.items or not llm_allowed():
        return partial
    tool = {"type": "function", "function": {
        "name": "draft_shopping_plan",
        "description": "Suggest an editable checklist for a personal shopping goal.",
        "parameters": SuggestedPlan.model_json_schema(),
    }}
    messages = [
        {"role": "system", "content": (
            "Create a short shopping checklist. Write generated titles and suggested items in English. "
            "Preserve the shopper's explicit item names, wording, and constraints. "
            "For an open-ended shopping goal you may suggest useful item names. Use budgets and deadlines only "
            "when explicitly stated. Budget amounts are in minor units of the specified currency. No catalog IDs, "
            "prices, purchases, provider results, or scheduled tasks."
        )},
        {"role": "user", "content": goal},
    ]
    try:
        result = await AgentModelClient().propose_background_task(messages, [tool])
        proposals = [call for call in result["tool_calls"] if call["name"] == "draft_shopping_plan"]
        if len(proposals) == 1:
            return SuggestedPlan.model_validate(proposals[0]["arguments"])
    except Exception:
        logger.info("Shopping plan drafting model unavailable", exc_info=False)
    return partial


async def draft_from_chat(message: str, product_ids: list[str]) -> PlanDraft:
    draft = await draft_plan(message)
    if not product_ids:
        return draft
    for product in get_products(product_ids, include_evidence=False):
        reference = product["id"]
        title = product["name"]
        matching = [item for item in draft.items if item.name.casefold() in title.casefold()]
        if len(matching) == 1 and len(matching[0].candidate_ids) < 8:
            if reference not in matching[0].candidate_ids:
                matching[0].candidate_ids.append(reference)
        else:
            draft.items.append(Item(name=title[:160], candidate_ids=[reference]))
    return draft

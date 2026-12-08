from __future__ import annotations

import re
from typing import Any

STYLE_LABELS = {"minimal": "You like clean, minimal designs", "bold": "You like bolder designs", "value": "You look for good value"}
STYLE_TERMS = {"minimal": ["compact", "slim", "minimal", "clean", "simple", "sleek"], "bold": ["rgb", "party", "colorful", "bold"], "value": ["value", "budget"]}
EPHEMERAL = re.compile(r"only for today|just for today|just today|this time only|only this once|temporary budget|not my usual|for now only", re.I)
LASTING = re.compile(r"\b(usually|always|in general|my style|i tend to|from now on|for future purchases|remember that)\b", re.I)
TASTE = re.compile(r"\b(i like|i love|i prefer|i'm into|i am into)\b", re.I)
MINIMAL = re.compile(r"minimal|clean look|cleaner look|clean design|simple design|sleek", re.I)
BOLD = re.compile(r"\bbold\b|colorful|statement piece|rgb", re.I)
VALUE = re.compile(r"good value|bang for the buck|性价比", re.I)


def blank_session() -> dict[str, Any]:
    return {"query": "speaker", "budget_max": None, "budget_ephemeral": False, "style": None, "recipient": "self", "current_product_id": None, "alternative_ids": [], "rejected_product_ids": [], "memory_mentioned": False, "goal": ""}


def budget_amount(text: str) -> float | None:
    match = re.search(r"(?:under|below|less than|around|about|budget|[$¥￥])\s*[$¥￥]?\s*(\d+(?:\.\d+)?)", text, re.I)
    if not match:
        match = re.search(r"[$¥￥]\s*(\d+(?:\.\d+)?)", text)
    return float(match.group(1)) if match else None


def parse_memory_candidate(text: str) -> dict[str, str] | None:
    if EPHEMERAL.search(text or ""):
        return None
    budget = budget_amount(text or "")
    if budget is not None and LASTING.search(text or ""):
        return {"facet": "budget", "value": str(int(budget)), "label": f"You usually shop under {_money(budget)}", "scope": "personal"}
    style = _style(text or "")
    if style and (LASTING.search(text or "") or TASTE.search(text or "")):
        return {"facet": "style", "value": style, "label": STYLE_LABELS.get(style, style), "scope": "personal"}
    return None


def card(product: dict[str, Any], budget: float | None, style: str | None) -> dict[str, Any]:
    price = reference_price(product)
    return {"product": product, "product_id": product.get("id"), "why_for_you": why_for_you(product, budget, style), "one_caution": one_caution(product), "reference_price": price, "price_label": "Catalog reference price" if price is not None else None, "price_verified_at": product.get("dataUpdatedAt"), "amazon_url": amazon_url(product)}


def why_for_you(product: dict[str, Any], budget: float | None, style: str | None) -> str:
    price = reference_price(product)
    parts: list[str] = []
    if budget is not None and price is not None and price <= budget:
        parts.append(f"It fits a {_money(budget)} budget")
    elif price is not None:
        parts.append(f"Catalog price is {_money(price)}")
    rating = product.get("rating") or 0
    rating_count = int(product.get("reviewCount") or 0)
    if rating and rating_count:
        parts.append(f"rated {float(rating):.1f}/5 from {rating_count:,} marketplace ratings")
    if style == "minimal" and _style_hits(product, "minimal"):
        parts.append("the listing text leans compact and simple")
    sentence = parts[0] if parts else "This is the strongest catalog match I can support"
    if len(parts) > 1:
        sentence = f"{parts[0]}, and it is {parts[1]}"
    return sentence.rstrip(".") + "."


def one_caution(product: dict[str, Any]) -> str:
    themes = [str(item).strip() for item in product.get("negativeThemes") or [] if str(item).strip()]
    if themes:
        return re.sub(r"^Product feature:\s*", "", themes[0], flags=re.I)[:140]
    rating_count = int(product.get("reviewCount") or 0)
    if 0 < rating_count < 20:
        label = "rating" if rating_count == 1 else "ratings"
        return f"The listing has {rating_count} marketplace {label}."
    if reference_price(product) is None:
        return "This row has no catalog price, so I can’t confirm it fits a budget."
    return "Catalog price is a reference, not a live Amazon deal."


def reference_price(product: dict[str, Any]) -> float | None:
    try:
        amount = float((product.get("sourceFields") or {}).get("price"))
    except (TypeError, ValueError):
        return None
    return amount if amount > 0 else None


def amazon_url(product: dict[str, Any]) -> str | None:
    details = (product.get("sourceFields") or {}).get("details") or {}
    for key, value in details.items() if isinstance(details, dict) else []:
        if str(key).lower() in {"url", "amazon_url", "product_url"} and isinstance(value, str) and value.startswith("https://"):
            return value
    product_id = str(product.get("id") or "")
    return f"https://www.amazon.com/dp/{product_id}" if re.fullmatch(r"[A-Z0-9]{10}", product_id) else None


def _style(text: str) -> str | None:
    if MINIMAL.search(text):
        return "minimal"
    if BOLD.search(text):
        return "bold"
    if VALUE.search(text):
        return "value"
    return None


def _style_hits(product: dict[str, Any], style: str) -> int:
    source = product.get("sourceFields") or {}
    text = " ".join(str(item) for item in [product.get("name") or "", product.get("description") or "", *(source.get("features") or []), *(source.get("description") or [])]).lower()
    return sum(1 for term in STYLE_TERMS.get(style, []) if term in text)


def _money(amount: float) -> str:
    return f"${amount:.0f}" if abs(amount - round(amount)) < 0.001 else f"${amount:.2f}"

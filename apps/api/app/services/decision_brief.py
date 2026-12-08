from __future__ import annotations

import re
from typing import Any

from .review_provider import fetch_review_intelligence
from .shopping_compare import (
    _compat_first,
    _needs_120,
    _needs_60,
    _needs_dvi,
    _taste_labels,
    _wants_value,
    connector_kind,
    explain_comparison,
    listed_product_specs,
    listed_refresh,
    listed_video,
    product_kind,
    reference_amount,
    short_name,
)

DECISION_RE = re.compile(
    r"which (product|item|one|cable) should i buy|should i (buy|choose)|"
    r"worth it|extra cost|which is better|best choice|recommend between",
    re.I,
)

SWITCHES = (
    {"id": "prioritize_fit", "label": "Prioritize compatibility", "message": "Prioritize compatibility with my setup."},
    {"id": "prioritize_value", "label": "Prioritize value", "message": "After my requirements are met, prioritize value."},
    {"id": "prioritize_quality", "label": "Prioritize quality", "message": "Prioritize quality over the lowest price."},
)


def is_decision_moment(message: str, reply_type: str | None = None, products: list[dict[str, Any]] | None = None) -> bool:
    if reply_type in {"CLARIFICATION", "PREFERENCE_UPDATE", "ACTION_RESULT", "DISCOVERY", "GENERAL_FALLBACK", "REVIEWS"}:
        return False
    if DECISION_RE.search(message or ""):
        return True
    if reply_type == "COMPARE" and products:
        return True
    return False


def compose_decision_brief(
    *,
    products: list[dict[str, Any]],
    shopping_context: dict[str, Any] | None = None,
    retrieved_taste: dict[str, Any] | list[str] | None = None,
    memory_enabled: bool = True,
    reply_type: str = "COMPARE",
) -> dict[str, Any] | None:
    candidates = [item for item in products if item and item.get("id")][:4]
    if len(candidates) < 1:
        return None
    context = dict(shopping_context or {})
    labels = _taste_labels(retrieved_taste) if memory_enabled else []
    explained = explain_comparison(
        candidates,
        shopping_context=context,
        retrieved_taste=retrieved_taste if memory_enabled else [],
        memory_enabled=memory_enabled,
    )
    winner_id = explained.get("winner_product_id")
    winner = next((item for item in candidates if item.get("id") == winner_id), None)
    others = [item for item in candidates if item.get("id") != winner_id]
    loser = others[0] if others else None
    video_comparison = all(product_kind(item) in {"hdmi_cable", "hdmi_dvi"} for item in candidates)
    review_intel = {item["id"]: fetch_review_intelligence(item) for item in candidates}
    evidence = _collect_evidence(candidates, context, video_comparison, review_intel)
    reviews = _review_bundle(candidates, context if video_comparison else {}, review_intel)
    taste_used = _taste_actually_used(explained, labels, memory_enabled, context, winner) if video_comparison else None
    take = _compose_take(
        winner=winner,
        loser=loser,
        context=context,
        explained=explained,
        reviews=reviews,
        taste_used=taste_used,
        labels=labels,
    ) if video_comparison else explained["verdict"]
    angles = _angles(winner, loser, context, reviews, taste_used, video_comparison)
    gap = reviews.get("gap") if not reviews.get("available") else None
    refs = [_ref(item, "primary" if item.get("id") == winner_id else "alternative") for item in candidates]
    comparison = _comparison_data(candidates, winner_id, explained["diffs"]) if len(candidates) >= 2 else None
    change = _change_condition(context, winner, loser) if video_comparison else "Share your budget and must-have features to narrow the choice."
    if comparison and explained.get("required_input"):
        comparison["required_input"] = explained["required_input"]
        change = "Review the listed inputs and archived reviews for the exact model."
    actions = _actions(winner, loser)
    return {
        "response_type": reply_type if reply_type not in {None, "GENERAL_FALLBACK"} else "DECISION_BRIEF",
        "primary_message": take,
        "message": take,
        "product_refs": refs,
        "comparison_data": comparison,
        "suggested_actions": actions,
        "direct_recommendation": _card_title(winner) if winner else None,
        "decision_brief": {
            "angles": angles,
            "review": {
                "available": bool(reviews.get("available")),
                "lines": reviews.get("lines") or [],
                "quotes": reviews.get("quotes") or [],
            } if reviews.get("available") or reviews.get("gap") else None,
            "gap": gap,
            "change_condition": change,
            "switches": list(SWITCHES),
            "evidence": evidence,
            "winner_product_id": winner_id,
        },
        "key_facts": [],
        "important_drawbacks": [],
        "detail_sections": explained.get("detail_sections", []),
        "decision_highlight": None,
        "evidence_status": "catalog",
        "customer_review_summary": (reviews.get("lines") or [None])[0],
        "product_comparisons": (comparison or {}).get("summary"),
    }


def candidate_products(
    primary: dict[str, Any] | None,
    alternatives: list[dict[str, Any]],
    comparison_products: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    explicit = len(comparison_products) >= 2
    products = comparison_products if explicit else [primary, *alternatives]
    seen: dict[str, dict[str, Any]] = {}
    for item in products:
        if item and item.get("id") and str(item["id"]) not in seen:
            seen[str(item["id"])] = item
    return list(seen.values())[:4 if explicit else 2]


def _collect_evidence(products: list[dict[str, Any]], context: dict[str, Any], video_comparison: bool, review_intel: dict[str, Any]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for product in products:
        pid = str(product.get("id") or "")
        if video_comparison:
            video = listed_video(product)
            rows.append({
                "source": "catalog",
                "product_id": pid,
                "evidence_type": "listed_specification",
                "claim": f"Listed video specification: {video}",
                "availability": "verified" if video != "Not listed" else "unavailable",
                "decision_relevance": "decisive" if _needs_120(context) or _needs_60(context) or _needs_dvi(context) else "supporting",
            })
        elif specs := listed_product_specs(product):
            rows.append({
                "source": "catalog",
                "product_id": pid,
                "evidence_type": "listed_specification",
                "claim": " · ".join(f"{label}: {value}" for label, value in specs),
                "availability": "verified",
                "decision_relevance": "supporting",
            })
        connector = connector_kind(product) if video_comparison else "Not listed"
        if connector != "Not listed":
            rows.append({
                "source": "catalog",
                "product_id": pid,
                "evidence_type": "listed_specification",
                "claim": f"Listed connector: {connector}",
                "availability": "verified",
                "decision_relevance": "decisive" if _needs_dvi(context) else "supporting",
            })
        price = reference_amount(product)
        rows.append({
            "source": "catalog",
            "product_id": pid,
            "evidence_type": "catalog_price",
            "claim": f"Catalog reference price: ${price:.2f}" if price is not None else "No catalog price is available",
            "availability": "verified" if price is not None else "unavailable",
            "decision_relevance": "supporting",
        })
        intel = review_intel[pid]
        review = next(iter(intel.get("sources") or []), None)
        rows.append({
            "source": intel.get("provider") or "catalog",
            "product_id": pid,
            "review_id": review.get("review_id") if review else None,
            "evidence_type": "customer_review",
            "claim": review.get("snippet") if review else "No verified written review is available in the catalog",
            "availability": "verified" if review else "unavailable",
            "decision_relevance": "supporting" if review else "gap",
        })
    return rows[:16]


def _review_bundle(products: list[dict[str, Any]], context: dict[str, Any], review_intel: dict[str, Any]) -> dict[str, Any]:
    tokens = [token for token in ("120", "60", "dvi", "1080", "hdmi", "gaming") if token in _req_blob(context)]
    quotes: list[dict[str, Any]] = []
    lines: list[str] = []
    available = False
    for product in products:
        intel = review_intel[product["id"]]
        sources = [row for row in (intel.get("sources") or []) if (row.get("snippet") or "").strip()]
        if not sources:
            continue
        available = True
        relevant = [row for row in sources if not tokens or any(token in (row.get("snippet") or "").lower() for token in tokens)]
        pick = (relevant or sources)[0]
        quotes.append({"product_id": product.get("id"), "review_id": pick.get("review_id"), "snippet": pick.get("snippet")})
        if not tokens:
            lines.append(f"The catalog includes written reviews for {short_name(product)}.")
        elif relevant:
            lines.append(f"Catalog reviews for {short_name(product)} mention details relevant to this use case.")
        else:
            lines.append(f"{short_name(product)} has catalog reviews, but they do not directly verify this requirement.")
    if not available:
        return {
            "available": False,
            "lines": [],
            "quotes": [],
            "gap": "No verified written review is available, so I will not treat a rating as evidence of reliability or durability.",
        }
    return {"available": True, "lines": lines, "quotes": quotes, "gap": None}


def _req_blob(context: dict[str, Any]) -> str:
    return " ".join([
        str(context.get("need") or ""),
        str(context.get("goal") or ""),
        " ".join(str(x) for x in (context.get("requirements") or [])),
        " ".join(str(x) for x in (context.get("devices") or [])),
        str(context.get("current_priority_override") or ""),
    ]).lower()


def _taste_actually_used(
    explained: dict[str, Any],
    labels: list[str],
    memory_enabled: bool,
    context: dict[str, Any],
    winner: dict[str, Any] | None,
) -> str | None:
    if not memory_enabled or not winner:
        return None
    if _compat_first(labels) and (_needs_dvi(context) or _needs_120(context)):
        return "compatibility"
    if _wants_value(context, labels) and not _needs_120(context) and not _needs_dvi(context):
        return "value"
    return None


def _compose_take(
    *,
    winner: dict[str, Any] | None,
    loser: dict[str, Any] | None,
    context: dict[str, Any],
    explained: dict[str, Any],
    reviews: dict[str, Any],
    taste_used: str | None,
    labels: list[str],
) -> str:
    need_dvi = _needs_dvi(context)
    need_120 = _needs_120(context)
    need_60 = _needs_60(context)
    want_value = _wants_value(context, labels)
    wname = _spoken(winner, loser) if winner else "either product"
    lname = _spoken(loser, winner) if loser else "the other product"
    sentences: list[str] = []

    if need_dvi and winner and product_kind(winner) == "hdmi_dvi":
        sentences.append(f"{wname} is the better fit for the current older monitor.")
        sentences.append(
            f"It is listed as HDMI-to-DVI with {listed_video(winner)} video support, matching the 1080p connection you described."
        )
        if loser and product_kind(loser) == "hdmi_cable":
            sentences.append(f"A regular HDMI cable cannot connect directly to this monitor's DVI port, so {lname} is not a substitute.")
    elif need_120 and winner and listed_refresh(winner) == 120:
        sentences.append(f"If 4K 120Hz remains a hard requirement, keep {wname}.")
        if loser:
            sentences.append(
                f"It lists {_video(winner)}, while {lname} costs less and lists {_video(loser)}."
            )
        delta = _delta(winner, loser)
        extra = f" The catalog price difference is ${delta:.2f}; this is not a live checkout quote." if delta else ""
        sentences.append(f"Based on verified specifications, it is the better fit for this gaming setup.{extra}")
        if loser and float(loser.get("rating") or 0) > float(winner.get("rating") or 0):
            sentences.append("A higher rating on the cheaper cable is not a reason to drop the 120Hz requirement.")
    elif (need_60 or want_value) and winner:
        sentences.append(f"{wname} is the better fit for this use case.")
        if need_60:
            sentences.append(f"It lists {_video(winner)}, meets the 4K 60Hz need, and costs less than {lname}.")
            sentences.append("If you do not need 120Hz, there is no reason to pay for the higher refresh-rate specification.")
        else:
            sentences.append(f"Among products that meet the current need, its catalog price is lower than {lname}.")
    elif winner:
        sentences.append(explained.get("verdict") or f"Based on the listed specifications, I would choose {wname}.")
    else:
        sentences.append("It is too early to choose because the connector type or refresh-rate target is not clear enough.")

    if taste_used == "compatibility":
        sentences.append("This also applies your long-term preference to put compatibility first.")
    elif taste_used == "value":
        sentences.append("This also fits your habit of meeting the use requirements before optimizing price.")

    if reviews.get("available"):
        sentences.append("The catalog includes written reviews, but they do not prove performance with your device.")
    else:
        sentences.append(reviews.get("gap") or "No verified written review is available, so I will not use a rating as reliability evidence.")

    sentences.append(_change_condition(context, winner, loser))
    text = " ".join(item for item in sentences if item)
    words = text.split()
    if len(words) > 120:
        text = " ".join(words[:118]).rstrip(".,") + "."
    return text


def _angles(
    winner: dict[str, Any] | None,
    loser: dict[str, Any] | None,
    context: dict[str, Any],
    reviews: dict[str, Any],
    taste_used: str | None,
    video_comparison: bool,
) -> list[dict[str, str]]:
    rows: list[dict[str, str]] = []
    if video_comparison and winner and _needs_dvi(context):
        rows.append({"id": "fit", "title": "Connector fit", "body": f"{_spoken(winner, loser)} is listed as HDMI-to-DVI and matches this monitor's connector."})
    elif video_comparison and winner and _needs_120(context):
        rows.append({"id": "refresh", "title": "Video specification", "body": f"{_spoken(winner, loser)} lists {_video(winner)}. This is based on catalog information, not unverified device testing."})
    elif video_comparison and winner:
        rows.append({"id": "listed", "title": "Listed specification", "body": f"{_spoken(winner, loser)} lists {_video(winner)}."})
    if winner and loser and reference_amount(winner) is not None and reference_amount(loser) is not None:
        delta = _delta(winner, loser)
        rows.append({"id": "price", "title": "Price tradeoff", "body": f"The catalog price difference is ${delta:.2f}. This is a reference difference, not a live checkout quote."})
    if reviews.get("available") and reviews.get("quotes"):
        quote = reviews["quotes"][0]
        rows.append({"id": "reviews", "title": "Review evidence", "body": f"Catalog review excerpt: “{(quote.get('snippet') or '')[:140]}”"})
    elif reviews.get("gap"):
        rows.append({"id": "gap", "title": "Evidence gap", "body": reviews["gap"]})
    if taste_used == "compatibility":
        rows.append({"id": "taste", "title": "Your preference", "body": "The current constraints align with your confirmed compatibility-first preference, so it affected ranking."})
    elif taste_used == "value":
        rows.append({"id": "taste", "title": "Your preference", "body": "Your value preference affects ranking only after the use requirements are met."})
    # keep 2–3 most useful
    preferred = [row for row in rows if row["id"] in {"fit", "refresh", "price", "reviews", "gap"}]
    extra = [row for row in rows if row not in preferred]
    return (preferred + extra)[:3]


def _change_condition(context: dict[str, Any], winner: dict[str, Any] | None, loser: dict[str, Any] | None) -> str:
    if _needs_dvi(context):
        return "This choice would change if the monitor actually uses HDMI rather than DVI."
    if _needs_120(context):
        return "This choice would change if you decide to stay at 60Hz."
    if _needs_60(context) or context.get("current_priority_override") == "find_cheaper":
        return "This choice would change if 120Hz becomes a hard requirement."
    if winner and loser:
        return "This choice would change if the connector or refresh-rate target changes."
    return "More detail about the device and use case could change this choice."


def _actions(winner: dict[str, Any] | None, loser: dict[str, Any] | None) -> list[dict[str, Any]]:
    actions = []
    if winner:
        actions.append({"id": "save", "label": "Save to My Picks", "kind": "message", "message": "Save this product to My Picks."})
    if winner and loser:
        actions.append({"id": "compare", "label": "Continue in My Picks", "kind": "message", "href": "/saved", "message": "Open My Picks"})
    actions.append({"id": "ask", "label": "Continue with Picki", "kind": "message", "message": "What else should I know before buying?"})
    return actions[:3]


def _comparison_data(products: list[dict[str, Any]], winner_id: str | None, rows: list[dict[str, Any]]) -> dict[str, Any]:
    columns = []
    for item in products:
        columns.append({
            "product_id": item.get("id"),
            "title": _card_title(item),
            "price": reference_amount(item),
        })
    return {
        "winner_product_id": winner_id,
        "columns": columns,
        "rows": rows[:5],
        "summary": "This comparison uses key specifications listed in the catalog.",
    }


def _ref(product: dict[str, Any], role: str) -> dict[str, Any]:
    features = (product.get("sourceFields") or {}).get("features") or []
    spec_line = f"{connector_kind(product)} · {listed_video(product)}" if product_kind(product) in {"hdmi_cable", "hdmi_dvi"} else (features[0][:140] if features else "")
    return {
        "product_id": product.get("id"),
        "role": role,
        "title": _card_title(product),
        "brand": product.get("brand"),
        "price": reference_amount(product),
        "spec_line": spec_line,
    }


def _card_title(product: dict[str, Any]) -> str:
    return (product.get("name") or "Product")[:64]


def _spoken(product: dict[str, Any] | None, other: dict[str, Any] | None = None) -> str:
    if not product:
        return "this product"
    return short_name(product)


def _video(product: dict[str, Any]) -> str:
    return listed_video(product).replace("@", " ")


def _delta(left: dict[str, Any] | None, right: dict[str, Any] | None) -> float | None:
    a = reference_amount(left) if left else None
    b = reference_amount(right) if right else None
    if a is None or b is None:
        return None
    return abs(a - b)

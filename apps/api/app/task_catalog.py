"""Research and alternative monitoring against the installed catalog snapshot."""
import json
import re
import sqlite3
from decimal import Decimal
from unicodedata import normalize

from .db import AUTHORIZED_CATEGORY, decode_json, product_one, product_query
from .offer_provider import OfferError
from .task_models import maximum_price
from .services.catalog_review_analysis import review_analysis
from .services.products import CATALOG_CATEGORY_PATH, catalog_conditions, ecom_review_payload, get_product
from .services.shopping_compare import snapshot


ALTERNATIVE_MONITOR_LIMIT = 20
TRACKED_ALTERNATIVE_LIMIT = 200
NEED_RESULT_LIMIT = 24
PORTABLE_SPEAKER_CATEGORY = "Portable Bluetooth Speakers"
SPEAKER_TERM = r"\b(?:loud)?speakers?\b"
SPEAKER_ACCESSORY_TERM = r"\b(?:cases?|covers?|sleeves?|pouches?|skins?|mounts?|stands?|chargers?|adapters?|cables?|accessor(?:y|ies))\b"
SPEAKER_BUNDLE = re.compile(rf"{SPEAKER_TERM}.*\b(?:with|bundle[ds]?|includes?|and|plus)\b.*{SPEAKER_ACCESSORY_TERM}")
SPEAKER_ACCESSORY_LISTING = re.compile(
    rf"{SPEAKER_ACCESSORY_TERM} (?:for|fits?|to fit|compatible with|designed for|made for)\b"
    rf"|{SPEAKER_TERM}(?: (?:protective|travel|carrying|hard|soft|storage|replacement|charging|wall))* {SPEAKER_ACCESSORY_TERM}"
)


def evidence_text(value):
    return " ".join(re.findall(r"[^\W_]+", normalize("NFKC", str(value)).casefold()))


def speaker_accessory_listing(title):
    return bool(SPEAKER_ACCESSORY_LISTING.search(title) and not SPEAKER_BUNDLE.search(title))


def need_candidates(task, *, catalog_price_filter=True):
    """Match user constraints against the authorized catalog's published fields."""
    maximum = maximum_price(task)
    where, params = catalog_conditions(
        category=task["category"],
        min_price=task["min_price_minor"] / 100 if catalog_price_filter and task["min_price_minor"] is not None else None,
        max_price=maximum / 100 if catalog_price_filter and maximum is not None else None,
        min_rating=task["min_rating"] if task.get("min_rating") is not None and not task.get("rating_exclusive") else None,
    )
    if task.get("min_rating") is not None and task.get("rating_exclusive"):
        where += " AND average_rating > ?"
        params += (task["min_rating"],)
    brands = {name.casefold() for name in json.loads(task["brands"] or "[]")}
    query = evidence_text(task["query"] or "")
    query_terms = set(query.split())
    speaker_request = re.search(SPEAKER_TERM, evidence_text(task["category"] or "") + " " + query) and not re.search(
        SPEAKER_ACCESSORY_TERM, query
    )
    requirements = json.loads(task["required_specs"] or "[]")
    if task["use_case"]:
        requirements.append(task["use_case"])
    phrases = [evidence_text(value) for value in requirements]
    try:
        rows = product_query(
            f"""SELECT product_id,title,brand,price,average_rating,{CATALOG_CATEGORY_PATH} AS category_path,
                CASE WHEN json_valid(data) THEN json_extract(data,'$.features') END AS features,
                CASE WHEN json_valid(data) THEN json_extract(data,'$.description') END AS description,
                CASE WHEN json_valid(data) THEN json_extract(data,'$.details') END AS details
                FROM products WHERE {where}
                ORDER BY has_price DESC, price ASC, rating_number DESC, product_id""",
            params,
        )
    except (sqlite3.Error, RuntimeError) as exc:
        raise OfferError("The installed catalog is unavailable. Picki will retry.") from exc
    matches = []
    for row in rows:
        brand = row["brand"].strip()
        if brands and brand.casefold() not in brands:
            continue
        category = json.loads(row["category_path"])
        title = evidence_text(row["title"])
        # The archive sometimes places a compatible accessory under the device it fits.
        if (
            speaker_request and PORTABLE_SPEAKER_CATEGORY in category
            and speaker_accessory_listing(title)
        ):
            continue
        fields = [brand, *category]
        for field in ("features", "description", "details"):
            value = decode_json(row[field], row[field])
            if isinstance(value, list):
                fields.extend(value)
            elif isinstance(value, dict):
                fields.extend(f"{key} {entry}" for key, entry in value.items() if entry is not None)
            else:
                fields.append(value)
        evidence = [title, *(evidence_text(value) for value in fields if value)]
        if not query_terms <= set(" ".join(evidence).split()) or any(
            not phrase or not any(f" {phrase} " in f" {text} " for text in evidence) for phrase in phrases
        ):
            continue
        price = row["price"]
        matches.append({
            "product_id": row["product_id"],
            "title": row["title"],
            "brand": brand,
            "category_path": category,
            "reference_price_minor": int(round(Decimal(str(price)) * 100)) if price is not None else None,
            "currency": "USD",
            "rating": row["average_rating"],
        })
    return matches


def same_category_replacements(product_id, *, limit=12):
    """Shortlist cheaper catalog listings with the same complete category path."""
    try:
        original = product_one(
            "SELECT title, json_extract(data,'$.categories') AS categories FROM products WHERE main_category=? AND product_id=?",
            (AUTHORIZED_CATEGORY, product_id),
        )
        speaker = (original and PORTABLE_SPEAKER_CATEGORY in decode_json(original["categories"], [])
                   and not speaker_accessory_listing(evidence_text(original["title"])))
        matches = product_query(
            """SELECT p.product_id,p.title,p.average_rating
            FROM products p JOIN products original ON original.product_id=?
            WHERE p.main_category=? AND original.main_category=p.main_category AND p.has_price=1
            AND p.price>0 AND p.price<original.price AND json_array_length(original.data,'$.categories')>=3
            AND json_extract(p.data,'$.categories')=json_extract(original.data,'$.categories')
            ORDER BY p.price ASC,p.rating_number DESC,p.product_id LIMIT ?""",
            (product_id, AUTHORIZED_CATEGORY, -1 if speaker else limit),
        )
        return [row for row in matches if not speaker_accessory_listing(evidence_text(row["title"]))][:limit] if speaker else matches
    except (sqlite3.Error, RuntimeError) as exc:
        raise OfferError("The catalog is temporarily unavailable.") from exc


def research_evidence(item):
    details = item["sourceFields"].get("details")
    specifications = [
        {"key": str(key)[:100], "value": str(value)[:240]}
        for key, value in (details.items() if isinstance(details, dict) else ())
        if isinstance(value, (str, int, float)) and str(value).strip()
    ][:12]
    ratings = product_query(
        "SELECT rating, COUNT(*) AS count FROM reviews WHERE product_id=? GROUP BY rating",
        (item["id"],),
    )
    lower_reviews = [
        ecom_review_payload(row) for row in product_query(
            """SELECT * FROM reviews WHERE product_id=? AND rating BETWEEN 1 AND 3
            AND (TRIM(title) != '' OR TRIM(text) != '')
            ORDER BY rating, verified_purchase DESC, helpful_vote DESC, review_id LIMIT 3""",
            (item["id"],),
        )
    ]
    review_count = sum(row["count"] for row in ratings)
    return {
        **review_analysis(item["id"]),
        "specifications": specifications,
        "review_count": review_count,
        "review_sample_count": review_count,
        "rating_count": item["sourceFields"].get("ratingNumber"),
        "rating_distribution": [
            {"rating": int(row["rating"]), "count": row["count"]}
            for row in ratings if row["rating"] in {1, 2, 3, 4, 5}
        ],
        "negative_review_excerpts": [
            {"id": row["id"], "content": row["content"][:320], "rating": row["rating"]}
            for row in lower_reviews
        ],
    }


def research(task):
    try:
        item = get_product(task["product_id"])
        if not item:
            raise OfferError(
                "This product is unavailable in the installed catalog.", blocked=True
            )
        summary = snapshot(item)
        category = product_one(
            "SELECT json_extract(data,'$.categories') AS path FROM products WHERE product_id=? AND main_category=?",
            (item["id"], AUTHORIZED_CATEGORY),
        )
        result = {
            "product": summary,
            "catalog_updated_at": item.get("dataUpdatedAt"),
            "source": "Amazon Home Audio & Theater catalog snapshot",
            "category_path": json.loads(category["path"] or "[]") if category else [],
        }
        if task["kind"] == "product_research":
            result.update(research_evidence(item))
            result["features"] = item["sourceFields"]["features"][:8]
            result["review_excerpts"] = [
                {"id": r["id"], "content": r["content"][:320], "rating": r["rating"]}
                for r in item["reviews"][:3]
            ]
            problems = result["negative_themes"]
            message = (f"The most frequently matched concern was {problems[0]['label'].lower()} "
                       f"({problems[0]['review_count']} lower-rated archived reviews)." if problems
                       else f"Reviewed {result['review_count']} archived reviews and the listed specifications.")
        else:
            # Match the catalog's full category path so cables, speakers and accessories stay distinct.
            monitoring = task["kind"] == "alternative_monitoring"
            budget = task["target_price_minor"] if monitoring else None
            if budget is not None and task["currency"] != item["currency"]:
                raise OfferError("The catalog uses a different currency from the monitor budget.", blocked=True)
            rows = product_query(
                """SELECT p.product_id,p.title,p.price,
                p.average_rating
                FROM products p JOIN products original ON original.product_id=?
                WHERE p.main_category=? AND original.main_category=p.main_category AND p.has_price=1
                AND p.price>0 AND p.price<original.price AND json_array_length(original.data,'$.categories')>=3
                AND json_extract(p.data,'$.categories')=json_extract(original.data,'$.categories')
                AND (? IS NULL OR ROUND(p.price * 100) <= ?)
                ORDER BY p.price ASC,p.rating_number DESC,p.product_id LIMIT ?""",
                (item["id"], AUTHORIZED_CATEGORY, budget, budget, ALTERNATIVE_MONITOR_LIMIT if monitoring else 5),
            )
            result["alternatives"] = [
                {
                    "product_id": r["product_id"],
                    "title": r["title"],
                    "reference_price": r["price"],
                    "rating": r["average_rating"],
                    "currency": item["currency"],
                }
                for r in rows
            ]
            if monitoring:
                result["scope"] = "same_category_path"
                result["candidate_limit"] = ALTERNATIVE_MONITOR_LIMIT
                message = f"Checked {len(rows)} lower-priced candidates in the same catalog category. Prices are catalog references. Compatibility has not been verified."
            else:
                message = f"Found {len(rows)} lower-priced catalog listings in the same category. Prices are catalog references."
        return message, result
    except (sqlite3.Error, RuntimeError) as exc:
        raise OfferError(
            "The installed catalog is unavailable. Picki will retry."
        ) from exc


def alternative_changes(snapshot, candidates, live_checks, budget):
    state = json.loads(snapshot) if snapshot else {}
    if "catalog" not in state:
        state = {"catalog": state, "live": {}}
    recorded = state["catalog"]
    live = state["live"]
    material = []
    for candidate in candidates:
        candidate_id = candidate["product_id"]
        price = int(round(Decimal(str(candidate["reference_price"])) * 100))
        previous = recorded.get(candidate_id)
        if previous is None:
            if len(recorded) >= TRACKED_ALTERNATIVE_LIMIT:
                continue
            recorded[candidate_id] = price
            if snapshot:
                material.append({"change": "new_candidate", **candidate})
        elif price * 100 <= previous * 95:
            material.append({"change": "lower_reference_price", **candidate})
            recorded[candidate_id] = price
    for check in live_checks:
        if check["status"] != "verified":
            continue
        listing = json.dumps([
            check["product_id"], check["currency"], check["source_url"],
            check["merchant"].casefold(), check["variant"].casefold(), check["condition"].casefold(),
        ])
        total = check["total_minor"]
        observed_at = check["observed_at"]
        previous = live.get(listing)
        if not previous:
            if len(live) < TRACKED_ALTERNATIVE_LIMIT:
                live[listing] = {"baseline": total, "latest": total, "observed_at": observed_at}
            continue
        if observed_at < previous["observed_at"] or (
            observed_at == previous["observed_at"] and total != previous["latest"]
        ):
            check["status"] = "inconsistent_observation"
            continue
        baseline = previous["baseline"]
        crossed_budget = budget is not None and total <= budget < baseline
        dropped = total < baseline and total * 100 <= baseline * 95
        if (budget is None or total <= budget) and (dropped or crossed_budget):
            material.append({"change": "lower_verified_total", **check})
            previous["baseline"] = total
        previous.update(latest=total, observed_at=observed_at)
    return json.dumps(state), material

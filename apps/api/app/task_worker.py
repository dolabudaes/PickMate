"""Execute persisted tasks independently of the HTTP server."""
import argparse
import json
import time
from contextlib import nullcontext
from datetime import datetime, timedelta

from .config import production_mode
from .db import AUTHORIZED_CATEGORY, init_db, now_iso, product_one
from .manage import database_lock
from .offer_provider import SIMULATED_SOURCE, OfferError, alternative_live_limit, fetch_offers
from .push_delivery import deliver_one, queue_notice
from .simulated_market import MarketClock, SimulatedOfferProvider
from .task_catalog import NEED_RESULT_LIMIT, alternative_changes, need_candidates, research, same_category_replacements
from .task_models import CATALOG_TASKS, OFFER_TASKS, REMINDERS, maximum_price
from .task_store import recurring_reminder_due, replenishment_due, transaction, uid

INITIAL_PRICE_HISTORY_TICKS = 7


def later(now, **delta):
    return (datetime.fromisoformat(now) + timedelta(**delta)).isoformat()


def claim():
    now = now_iso()
    with transaction(write=True) as conn:
        row = conn.execute(
            """SELECT * FROM agent_tasks WHERE status IN ('active','blocked','failed')
            AND next_run_at<=? AND (lease_until IS NULL OR lease_until<=?) ORDER BY next_run_at,id LIMIT 1""",
            (now, now),
        ).fetchone()
        if row is None:
            return None
        if row["lease_id"]:
            conn.execute(
                """UPDATE agent_task_runs SET status='interrupted',finished_at=?,message='Worker lease expired.'
                WHERE id=? AND status='running'""",
                (now, row["lease_id"]),
            )
        run = uid()
        conn.execute(
            "UPDATE agent_tasks SET lease_id=?,lease_until=? WHERE id=?",
            (run, later(now, minutes=2), row["id"]),
        )
        conn.execute(
            "INSERT INTO agent_task_runs(id,task_id,status,started_at) VALUES(?,?,'running',?)",
            (run, row["id"], now),
        )
        return {**dict(row), "lease_id": run}


def notify(conn, task, message, now, *, title=None, event_key=None):
    message = labeled_message(task, message)
    notice_id = uid()
    conn.execute(
        "INSERT INTO agent_notifications(id,task_id,title,message,created_at,event_key) VALUES(?,?,?,?,?,?)",
        (notice_id, task["id"], title or task["title"], message, now, event_key),
    )
    queue_notice(conn, task["session_id"], notice_id, now)


def notify_price_condition(conn, task, now, *, product_ids, message, currency):
    terms = [
        sorted(product_ids) or [task["product_url"]], currency, task["target_price_minor"], task["threshold_percent"],
    ]
    if task.get("target_exclusive"):
        terms.append("below")
    key = "price:" + json.dumps(terms, separators=(",", ":"))
    percentage_only = task["target_price_minor"] is None and task["threshold_percent"] is not None
    notify(conn, task, message, now, title="Price dropped" if percentage_only else "Target reached", event_key=key)


def labeled_message(task, message):
    if task.get("quote_mode") == "simulated" and not message.startswith("Simulated market"):
        return f"Simulated market · {message}"
    return message


def matches(task, offer):
    if (offer.provider_source == SIMULATED_SOURCE) != (task.get("quote_mode") == "simulated"):
        return False
    field = "product_id" if task["product_id"] else "product_url"
    if getattr(offer, field) != task[field] or offer.currency != task["currency"]:
        return False
    return all(
        not task[k] or task[k].casefold() == (getattr(offer, k) or "").casefold()
        for k in ("merchant", "variant", "condition")
    )


def group(offer):
    return json.dumps([(s or "").casefold() for s in (offer.variant, offer.condition)])


def listing_identity(offer):
    return (
        offer.provider_source,
        offer.product_id,
        offer.source_url,
        offer.merchant.casefold(),
        group(offer),
        offer.offer_terms or "",
    )


def record_quote(conn, task, offer):
    # Cached source responses recur across polls. Store each observation once and
    # reject time regressions so an older price cannot trigger a fresh alert.
    observed_at = offer.observed_at.isoformat()
    previous = conn.execute(
        """SELECT observed_at,price_minor,shipping_minor,in_stock FROM agent_observations
        WHERE task_id=? AND source=? AND source_url=? AND merchant=? COLLATE NOCASE AND variant IS ? COLLATE NOCASE
        AND condition IS ? COLLATE NOCASE AND offer_terms IS ?
        AND (product_id IS ? OR (product_id IS NULL AND ?=0)) ORDER BY observed_at DESC LIMIT 1""",
        (
            task["id"],
            offer.provider_source,
            offer.source_url or "",
            offer.merchant,
            offer.variant,
            offer.condition,
            offer.offer_terms,
            offer.product_id,
            bool(task["product_ids"]),
        ),
    ).fetchone()
    if previous and previous["observed_at"] >= observed_at:
        return tuple(previous) == (
            observed_at,
            offer.price_minor,
            offer.shipping_minor,
            offer.in_stock,
        )
    data = offer.model_dump(exclude={"product_url", "discount_minor"})
    data.update(
        id=uid(),
        task_id=task["id"],
        run_id=task["lease_id"],
        source=offer.provider_source,
        source_url=offer.source_url or "",
        observed_at=offer.observed_at.isoformat(),
        total_minor=offer.total,
    )
    conn.execute(
        f"INSERT INTO agent_observations ({','.join(data)}) VALUES ({','.join('?' for _ in data)})",
        tuple(data.values()),
    )
    return True


def latest_offers(offers):
    latest = {}
    conflicts = set()
    for offer in offers:
        key = listing_identity(offer)
        if key not in latest or offer.observed_at > latest[key].observed_at:
            latest[key] = offer
            conflicts.discard(key)
        elif offer.observed_at == latest[key].observed_at and (
            offer.price_minor, offer.shipping_minor, offer.in_stock
        ) != (
            latest[key].price_minor, latest[key].shipping_minor, latest[key].in_stock
        ):
            conflicts.add(key)
    return [offer for key, offer in latest.items() if key not in conflicts]


def verified_results(conn, task, offers, now, *, notify_price=True, next_simulated_check=None):
    result = {}
    if task["kind"] == "price_comparison" and getattr(offers, "coverage", None):
        result["coverage"] = offers.coverage
    matched = [offer for offer in offers if matches(task, offer)]
    if not matched:
        raise OfferError(
            "No current quote matches the requested product, currency and filters."
        )
    matched = [offer for offer in latest_offers(matched) if record_quote(conn, task, offer)]
    if not matched:
        raise OfferError(
            "No newer or consistent observation was supplied for the matching listing."
        )
    changes = {
        "status": "active",
        "next_run_at": next_simulated_check or later(now, hours=6),
        "current_price_minor": None,
    }
    result["matching_quotes"] = len(matched)
    if task["kind"] == "price_adjustment":
        changes["next_run_at"] = min(changes["next_run_at"], task["due_at"])
        result["paid_price_minor"] = task["paid_price_minor"]
        result["deadline"] = task["due_at"]
    if task["kind"] == "stock_tracking":
        known = [o.in_stock for o in matched if o.in_stock is not None]
        if not known:
            return changes, "Stock was not reported by the matching merchants.", result
        available = any(known)
        if available and task["signal"] == 0:
            notify(conn, task, "A matching offer is back in stock.", now)
        changes["signal"] = int(available)
        result["in_stock"] = available
        message = "Checked availability from matching offers." if task.get("quote_mode") == "simulated" else "Verified availability from matching offers."
        return changes, message, result

    eligible = [
        o
        for o in matched
        if o.total is not None and o.in_stock is True and not o.offer_terms
    ]
    if task["kind"] in {"price_comparison", "price_adjustment"}:
        eligible = [o for o in eligible if o.variant and o.condition]
    groups = {group(o) for o in eligible}
    baseline_group = task["baseline_group"]
    if baseline_group:
        eligible = [o for o in eligible if group(o) == baseline_group]
    elif len(groups) > 1:
        eligible = []
    if task["kind"] == "price_comparison":
        merchants = {}
        for offer in sorted(eligible, key=lambda item: (item.total, item.merchant.casefold())):
            merchants.setdefault(offer.merchant.casefold(), offer)
        result["compared_offers"] = [offer_evidence(o) for o in merchants.values()]
        if task.get("quote_mode") == "simulated":
            result["conditional_offers"] = [
                offer_evidence(offer) for offer in matched if offer.offer_terms and offer.in_stock
            ]
        if len(merchants) < 2:
            return (
                changes,
                "Recorded available quotes. Comparison needs two in-stock merchants with comparable variants, condition and shipping.",
                result,
            )
    if not eligible:
        return (
            changes,
            "Recorded quotes. No comparable in-stock total with known shipping and unconditional pricing.",
            result,
        )
    best = min(eligible, key=lambda o: o.total)
    total = best.total
    starting = (
        task["starting_price_minor"]
        if task["starting_price_minor"] is not None
        else total
    )
    lowest = (
        task["lowest_price_minor"] if task["lowest_price_minor"] is not None else total
    )
    changes.update(
        current_price_minor=total,
        starting_price_minor=starting,
        lowest_price_minor=min(lowest, total),
        baseline_group=group(best),
    )
    result.update(
        best_merchant=best.merchant,
        total_minor=total,
        currency=best.currency,
        source_url=best.source_url,
        observed_at=best.observed_at.isoformat(),
        variant=best.variant,
        condition=best.condition,
    )
    if task.get("quote_mode") == "simulated":
        result.update(source=SIMULATED_SOURCE, scenario=best.scenario, market_tick=best.market_tick)
    if task["kind"] == "price_comparison":
        qualifier = "simulated" if task.get("quote_mode") == "simulated" else "verified"
        message = f"{best.merchant} has the lowest {qualifier} total among {len(merchants)} matching merchants."
        if result.get("coverage", {}).get("unavailable"):
            message += " Some configured sources were unavailable."
        changes.update(status="completed", next_run_at=None)
        notify(conn, task, message, now)
        return changes, message, result
    if task["kind"] == "price_adjustment":
        difference = task["paid_price_minor"] - total
        if difference <= 0:
            return changes, "No matched, in-stock total was below your recorded purchase price.", result
        result["difference_minor"] = difference
        message = f"{best.merchant} has a matched offer below your recorded purchase price. Check the merchant’s price adjustment policy."
        if task["signal"] is None or total < task["signal"]:
            notify(conn, task, message, now)
            changes["signal"] = total
        return changes, message, result
    target = maximum_price(task)
    percent = task["threshold_percent"]
    triggered = (
        (target is not None or percent is not None)
        and (target is None or total <= target)
        and (
            percent is None
            or (starting > 0 and (starting - total) * 100 >= starting * percent)
        )
    )
    if notify_price and triggered and task["signal"] != 1:
        name = task["product_name"] or best.merchant
        message = f"{name} · {best.currency} {total / 100:,.2f} including shipping."
        notify_price_condition(conn, task, now, product_ids=[task["product_id"]] if task["product_id"] else [],
                               message=message, currency=best.currency)
    result["meets_price_conditions"] = triggered
    changes["signal"] = int(triggered)
    return changes, "Checked the matching in-stock total including shipping.", result


def group_quotes(task, provider):
    outcomes = []
    for product_id in json.loads(task["product_ids"]):
        item = {**task, "product_id": product_id, "product_url": None}
        try:
            outcomes.append((item, provider(item), None))
        except OfferError as error:
            outcomes.append((item, [], error))
    return outcomes


def group_price_results(conn, task, group_outcomes, now, *, next_simulated_check=None, notify_price=True):
    state = json.loads(task["monitor_snapshot"] or "{}")
    evidence, newly_triggered, triggered, failures = [], [], [], []
    for item, offers, error in group_outcomes:
        product_id = item["product_id"]
        previous = state.get(product_id, {})
        item.update({key: previous.get(key) for key in (
            "baseline_group", "starting_price_minor", "lowest_price_minor", "signal",
        )})
        try:
            if error:
                raise error
            changes, message, result = verified_results(
                conn, item, offers, now, notify_price=False, next_simulated_check=next_simulated_check,
            )
        except OfferError as exc:
            failures.append(exc)
            evidence.append({"product_id": product_id, "status": "blocked" if exc.blocked else "failed", "message": str(exc)})
            continue
        if changes.get("signal") == 1:
            triggered.append(product_id)
            if notify_price and previous.get("signal") != 1:
                newly_triggered.append(product_id)
        if not notify_price:
            changes.pop("signal", None)
        state[product_id] = {**previous, **{
            key: value for key, value in changes.items() if key not in {"status", "next_run_at"}
        }}
        evidence.append({"product_id": product_id, "status": "checked", "message": message, **result})
    if len(failures) == len(group_outcomes):
        raise OfferError(
            str(failures[0]),
            blocked=all(error.blocked for error in failures),
            coverage={"products": evidence, "triggered_product_ids": []},
        )
    if newly_triggered:
        latest = min((offer for offer in evidence if offer["product_id"] in newly_triggered), key=lambda offer: offer["total_minor"])
        amount = f"{latest['currency']} {latest['total_minor'] / 100:,.2f}"
        if len(newly_triggered) == 1:
            item = product_one("SELECT title FROM products WHERE main_category=? AND product_id=?",
                               (AUTHORIZED_CATEGORY, latest["product_id"]))
            name = item["title"] if item else "Watched product"
            message = f"{name} · {amount} including shipping."
        else:
            message = f"{len(newly_triggered)} watched products met your target. Lowest total: {amount}."
        notify_price_condition(conn, task, now, product_ids=newly_triggered, message=message, currency=latest["currency"])
    totals = [item["total_minor"] for item in evidence if "total_minor" in item]
    lows = [item["lowest_price_minor"] for item in state.values() if item.get("lowest_price_minor") is not None]
    return (
        {"status": "active", "next_run_at": next_simulated_check or later(now, hours=6), "monitor_snapshot": json.dumps(state),
         "current_price_minor": min(totals, default=None), "lowest_price_minor": min(lows, default=None)},
        f"Checked offers for {len(group_outcomes) - len(failures)} of {len(group_outcomes)} watched products.",
        {"products": evidence, "triggered_product_ids": triggered, "newly_triggered_product_ids": newly_triggered},
    )


def offer_evidence(offer):
    evidence = {
        "merchant": offer.merchant,
        "variant": offer.variant,
        "condition": offer.condition,
        "price_minor": offer.price_minor,
        "shipping_minor": offer.shipping_minor,
        "total_minor": offer.total,
        "currency": offer.currency,
        "source": offer.provider_source,
        "source_url": offer.source_url,
        "observed_at": offer.observed_at.isoformat(),
    }
    if offer.provider_source == SIMULATED_SOURCE:
        evidence.update(scenario=offer.scenario, market_tick=offer.market_tick, offer_terms=offer.offer_terms,
                        discount_minor=offer.discount_minor)
    return evidence


def cart_prices(task, provider):
    snapshot = json.loads(task["monitor_snapshot"] or "{}").get("cart", [])
    cart_ids = {item["product_id"] for item in snapshot}
    observations, lines, failures = [], [], []

    def current_prices(product_id):
        reference = provider.catalog_reference(product_id)
        return provider.quotes(product_id, reference, compare=True) if reference is not None else []

    for item in snapshot:
        product_id, quantity = item["product_id"], item["quantity"]
        product = product_one("SELECT title FROM products WHERE product_id=? AND main_category=?", (product_id, AUTHORIZED_CATEGORY))
        try:
            prices = current_prices(product_id)
        except OfferError as error:
            failures.append(error)
            prices = []
        observations.extend(prices)
        eligible = [quote for quote in prices if quote.in_stock and quote.total is not None]
        ordinary = [quote for quote in eligible if not quote.offer_terms]
        baseline = next((quote for quote in ordinary if quote.merchant == "Simulated Direct"), None)
        best = min(ordinary, key=lambda quote: quote.total, default=None)
        conditional = min((quote for quote in eligible if quote.offer_terms), key=lambda quote: quote.total, default=None)
        replacement = None
        if best:
            options = []
            for candidate in same_category_replacements(product_id):
                replacement_id = candidate["product_id"]
                if replacement_id in cart_ids:
                    continue
                try:
                    cheaper = [quote for quote in current_prices(replacement_id)
                               if quote.in_stock and not quote.offer_terms and quote.total is not None and quote.total < best.total]
                except OfferError:
                    continue
                if cheaper:
                    options.append((min(cheaper, key=lambda offer: offer.total), candidate))
            if options:
                quote, candidate = min(options, key=lambda option: (option[0].total, option[1]["product_id"]))
                observations.append(quote)
                replacement = {
                    "product_id": candidate["product_id"], "title": candidate["title"], "rating": candidate["average_rating"],
                    "price": offer_evidence(quote), "additional_savings_minor": (best.total - quote.total) * quantity,
                }
        lines.append({
            **item, "title": product["title"] if product else product_id,
            "baseline": offer_evidence(baseline) if baseline else None, "best": offer_evidence(best) if best else None,
            "conditional": offer_evidence(conditional) if conditional else None,
            "prices": [offer_evidence(quote) for quote in eligible], "alternative": replacement,
        })
    if failures and len(failures) == len(lines):
        raise OfferError("Cart prices are temporarily unavailable. Picki will try again.")

    def total_for(option):
        if not lines or any(not item[option] for item in lines):
            return None
        return sum(item[option]["total_minor"] * item["quantity"] for item in lines)

    baseline_total = total_for("baseline")
    optimized_total = total_for("best")
    potential = baseline_total - optimized_total if baseline_total is not None and optimized_total is not None else None
    conditional_total = sum(min(item["best"]["total_minor"], (item["conditional"] or item["best"])["total_minor"]) * item["quantity"]
                            for item in lines) if optimized_total is not None and any(item["conditional"] for item in lines) else None
    return {
        "source": SIMULATED_SOURCE, "currency": task["currency"], "observed_at": provider.observed_at.isoformat(),
        "baseline_total_minor": baseline_total, "optimized_total_minor": optimized_total,
        "potential_savings_minor": potential, "conditional_total_minor": conditional_total,
        "conditional_potential_savings_minor": baseline_total - conditional_total if baseline_total is not None and conditional_total is not None else None,
        "items": lines,
    }, observations


def initialize_price_watch(conn, task, product_ids, now):
    """Persist genuine simulated samples in the same transaction as the new watch."""
    try:
        provider = SimulatedOfferProvider(datetime.fromisoformat(now))
        references = {product_id: provider.catalog_reference(product_id) for product_id in product_ids}
    except (OfferError, ValueError):
        return

    def sample(item, tick):
        product_id = item["product_id"]
        reference = references[product_id]
        if reference is None:
            raise OfferError("The simulated market requires a catalog reference price.", blocked=True)
        return provider.quotes(product_id, reference, tick=tick)

    def new_run(status):
        run_id = uid()
        conn.execute(
            "INSERT INTO agent_task_runs(id,task_id,status,started_at,source) VALUES(?,?,?,?,?)",
            (run_id, task["id"], status, now, SIMULATED_SOURCE),
        )
        return {**task, "lease_id": run_id}

    historical = new_run("observed")
    history = []
    for tick in range(provider.tick - INITIAL_PRICE_HISTORY_TICKS, provider.tick):
        for product_id in product_ids:
            item = {**historical, "product_id": product_id}
            try:
                offers = sample(item, tick)
            except OfferError:
                continue
            for offer in offers:
                if not matches(item, offer) or not record_quote(conn, item, offer):
                    continue
                if offer.in_stock and offer.total is not None and not offer.offer_terms:
                    point = {**offer_evidence(offer), "best_merchant": offer.merchant}
                    if task["product_ids"]:
                        point["product_id"] = product_id
                    history.append(point)
    if conn.execute(
        "SELECT 1 FROM agent_observations WHERE task_id=? AND run_id=? LIMIT 1",
        (task["id"], historical["lease_id"]),
    ).fetchone():
        finish_run(
            conn, historical["lease_id"], "observed", labeled_message(task, "Initialized price history."),
            {"history": history}, SIMULATED_SOURCE, now,
        )
    else:
        conn.execute("DELETE FROM agent_task_runs WHERE id=?", (historical["lease_id"],))

    initial = new_run("succeeded")
    try:
        if task["product_ids"]:
            group_outcomes = group_quotes(initial, lambda item: sample(item, provider.tick))
            changes, _, result = group_price_results(conn, initial, group_outcomes, now, notify_price=False)
        else:
            offers = sample(initial, provider.tick)
            changes, _, result = verified_results(conn, initial, offers, now, notify_price=False)
    except OfferError:
        conn.execute("DELETE FROM agent_task_runs WHERE id=?", (initial["lease_id"],))
        return
    # The first worker check still owns scheduling and target notifications.
    changes.pop("signal", None)
    changes.pop("status", None)
    changes.pop("next_run_at", None)
    changes["last_run_at"] = now
    conn.execute(
        f"UPDATE agent_tasks SET {','.join(k+'=?' for k in changes)} WHERE id=?",
        (*changes.values(), task["id"]),
    )
    finish_run(
        conn, initial["lease_id"], "succeeded", labeled_message(task, "Recorded the initial quote."),
        result, SIMULATED_SOURCE, now,
    )


def check_live_alternatives(task, candidates, provider):
    results = []
    for candidate in candidates:
        product_id = candidate["product_id"]
        query = {
            **task,
            "product_id": product_id,
            "product_url": None,
            "currency": candidate["currency"],
            "merchant": None,
            "variant": None,
            "condition": None,
        }
        try:
            offers = provider(query)
        except OfferError:
            results.append({"product_id": product_id, "status": "unavailable"})
            continue
        matched = latest_offers(offer for offer in offers if matches(query, offer))
        eligible = [
            offer for offer in matched
            if offer.variant and offer.condition and offer.total is not None
            and offer.in_stock is True and not offer.offer_terms
        ]
        if len({group(offer) for offer in eligible}) != 1:
            results.append({"product_id": product_id, "status": "no_matching_total"})
            continue
        best = min(eligible, key=lambda offer: (offer.total, offer.merchant.casefold(), offer.source_url))
        results.append({"product_id": product_id, "status": "verified", **offer_evidence(best)})
    return results


def simulated_need_candidates(task, provider):
    candidates = need_candidates(task, catalog_price_filter=False)
    maximum = maximum_price(task)
    quotes = {}
    for item in candidates:
        reference = item["reference_price_minor"]
        if not reference:
            continue
        try:
            eligible = [offer for offer in provider.quotes(item["product_id"], reference, compare=True)
                        if offer.in_stock and not offer.offer_terms
                        and (task["min_price_minor"] is None or offer.total >= task["min_price_minor"])
                        and (maximum is None or offer.total <= maximum)]
        except OfferError:
            # A listing-specific outage should not hide other current matches.
            continue
        if eligible:
            offer = min(eligible, key=lambda value: (value.total, value.merchant))
            quotes[item["product_id"]] = ({**item, **offer_evidence(offer)}, offer)
    return sorted(quotes.values(), key=lambda match: (match[1].total, match[0]["product_id"]))


def need_results(conn, task, candidates, now, *, next_simulated_check=None):
    simulated = next_simulated_check is not None
    if simulated:
        for _, offer in candidates[:NEED_RESULT_LIMIT]:
            record_quote(conn, task, offer)
        candidates = [candidate for candidate, _ in candidates]
    seen = {
        row["product_id"] for row in conn.execute(
            "SELECT product_id FROM agent_need_matches WHERE task_id=?", (task["id"],),
        )
    }
    new = [item for item in candidates if item["product_id"] not in seen]
    conn.executemany(
        "INSERT INTO agent_need_matches (task_id,product_id) VALUES (?,?)",
        ((task["id"], item["product_id"]) for item in new),
    )
    listings = "products"
    if new:
        new_count = len(new)
        message = "1 new product matches your criteria." if new_count == 1 else f"{new_count} new products match your criteria."
        notify(conn, task, message, now, title="New Smart Watch matches")
    message = f"Found {len(candidates)} {'product' if len(candidates) == 1 else listings} matching your criteria."
    result = {
        "source": SIMULATED_SOURCE if simulated else "Amazon Home Audio & Theater catalog snapshot",
        "match_count": len(candidates),
        "new_match_count": len(new),
        "matches": candidates[:NEED_RESULT_LIMIT],
        "new_matches": new[:NEED_RESULT_LIMIT],
    }
    if task["notify_on"] == "first_match" and new:
        return {"status": "completed", "next_run_at": None}, message, result
    next_run = next_simulated_check or later(now, days=1)
    if task["due_at"]:
        next_run = min(next_run, task["due_at"])
    return {"status": "active", "next_run_at": next_run}, message, result


def local_results(conn, task, now):
    if task["kind"] in REMINDERS:
        message = (
            task["title"] if task["kind"] == "reminder"
            else f"{task['title']}. Check the policy and dates recorded in Purchases."
        )
        notify(conn, task, message, now, title="Reminder" if task["kind"] == "reminder" else None)
        cadence = task["cadence_days"]
        cadence_months = task["cadence_months"]
        next_run = recurring_reminder_due(
            task["due_at"], now, cadence, task["timezone"], cadence_months=cadence_months,
            cadence_anchor_day=task["cadence_anchor_day"],
        ) if cadence or cadence_months else None
        return (
            {"status": "active" if next_run else "completed", "next_run_at": next_run, "snoozed_until": None},
            message,
            {"due_at": task["due_at"], "scheduled_for": task["next_run_at"], "timezone": task["timezone"],
             "cadence_days": cadence, "cadence_months": cadence_months},
        )
    if task["kind"] == "replenishment":
        cadence = task["cadence_days"]
        message = f"Scheduled replenishment reminder for {task['product_name']}. Check how much you have left."
        notify(conn, task, message, now)
        return (
            {"status": "active", "next_run_at": replenishment_due(task["due_at"], now, cadence), "snoozed_until": None},
            message,
            {"basis": "user_schedule", "cadence_days": cadence, "scheduled_for": task["next_run_at"]},
        )
    since = task["last_run_at"] or later(now, days=-7)
    events = [
        dict(row)
        for row in conn.execute(
            """SELECT n.task_id,n.title,n.message,n.created_at
        FROM agent_notifications n JOIN agent_tasks t ON t.id=n.task_id
        WHERE t.session_id=? AND t.kind!='shopping_digest' AND n.created_at>? AND n.created_at<=?
        ORDER BY n.created_at DESC LIMIT 50""",
            (task["session_id"], since, now),
        )
    ]
    message = (
        f"{len(events)} shopping updates since your last weekly review."
        if events
        else "No new shopping alerts this week."
    )
    if events:
        notify(conn, task, message + " " + events[0]["message"], now)
    return (
        {"status": "active", "next_run_at": later(now, days=7)},
        message,
        {"events": events},
    )


def retry(task, error, now, *, next_simulated_check=None):
    failures = min(task["failures"] + 1, 10)
    status = "blocked" if error.blocked else "failed"
    delay = 6 * 60 if error.blocked else min(6 * 60, 5 * 2 ** (failures - 1))
    next_run = later(now, minutes=delay)
    if next_simulated_check and not error.blocked:
        next_run = min(next_run, next_simulated_check)
    if task["kind"] in {"price_adjustment", "need_watch"} and task["due_at"]:
        next_run = min(next_run, task["due_at"])
    return {
        "status": status,
        "next_run_at": next_run,
        "failures": failures,
        "current_price_minor": None,
    }


def finish_run(conn, run_id, status, message, result, source, now):
    conn.execute(
        """UPDATE agent_task_runs SET status=?,message=?,result=?,source=?,finished_at=? WHERE id=?""",
        (status, message, json.dumps(result) if result is not None else None, source, now, run_id),
    )


def run_once(provider=None):
    """Claim at most one task. A stale worker cannot publish after pause/edit/reclaim."""
    task = claim()
    if task is None:
        return False
    offers, error, report, candidates = [], None, None, None
    cart_plan = None
    grouped = bool(task["product_ids"])
    simulated = task.get("quote_mode") == "simulated"
    next_simulated_check = None
    has_deadline = task["kind"] in {"price_adjustment", "need_watch"} and task["due_at"]
    try:
        offer_provider = provider or fetch_offers
        if simulated:
            offer_provider = SimulatedOfferProvider(datetime.fromisoformat(now_iso()))
            # A slow run can finish after this boundary. Leave the task due for
            # a fresh sample of the current tick and coalesce any older ticks.
            next_simulated_check = offer_provider.clock.next_check(offer_provider.now).isoformat()
        if has_deadline and task["due_at"] <= now_iso():
            pass
        elif task["kind"] == "cart_deals":
            cart_plan, offers = cart_prices(task, offer_provider)
        elif grouped:
            offers = group_quotes(task, offer_provider)
        elif task["kind"] in OFFER_TASKS:
            offers = offer_provider(task)
        elif task["kind"] == "need_watch":
            candidates = simulated_need_candidates(task, offer_provider) if simulated else need_candidates(task)
        elif task["kind"] in CATALOG_TASKS:
            report = research(task)
            if task["kind"] == "alternative_monitoring" and (limit := alternative_live_limit()):
                _, catalog = report
                catalog["live_check_limit"] = limit
                catalog["live_checks"] = check_live_alternatives(
                    task, catalog["alternatives"][:limit], provider or fetch_offers,
                )
    except OfferError as exc:
        error = exc
    now = now_iso()
    with transaction(write=True) as conn:
        current = conn.execute(
            "SELECT * FROM agent_tasks WHERE id=?", (task["id"],)
        ).fetchone()
        if (
            not current
            or current["lease_id"] != task["lease_id"]
            or current["revision"] != task["revision"]
            or current["lease_until"] <= now
        ):
            return True
        source = (
            SIMULATED_SOURCE
            if simulated
            else "offer_provider"
            if task["kind"] in OFFER_TASKS
            else "catalog_snapshot"
            if task["kind"] in CATALOG_TASKS
            else "user_deadline"
            if task["kind"] in REMINDERS
            else "user_schedule"
            if task["kind"] == "replenishment"
            else "account_notifications"
        )
        try:
            if task["kind"] == "price_adjustment" and task["due_at"] <= now:
                changes = {"status": "completed", "next_run_at": None, "current_price_minor": None}
                message = "Your price adjustment watch ended at the deadline you set."
                result = {"deadline": task["due_at"], "paid_price_minor": task["paid_price_minor"]}
            elif task["kind"] == "need_watch" and has_deadline and task["due_at"] <= now:
                changes = {"status": "completed", "next_run_at": None}
                message = "Your Smart Watch ended at the deadline you set."
                result = {"deadline": task["due_at"]}
            elif error:
                raise error
            elif cart_plan is not None:
                for quote in offers:
                    record_quote(conn, task, quote)
                changes = {"status": "completed", "next_run_at": None}
                message = "Cart price comparison completed."
                result = {"cart_plan": cart_plan}
                savings = cart_plan["potential_savings_minor"]
                if savings:
                    message = f"A different way to buy the same cart could cost ${savings / 100:.2f} less including shipping."
                notify(conn, task, message, now, title="Cart prices ready", event_key="cart_deals:ready")
            elif grouped:
                changes, message, result = group_price_results(
                    conn, task, offers, now, next_simulated_check=next_simulated_check,
                )
            elif task["kind"] in OFFER_TASKS:
                changes, message, result = verified_results(
                    conn, task, offers, now, next_simulated_check=next_simulated_check,
                )
            elif candidates is not None:
                changes, message, result = need_results(
                    conn, task, candidates, now, next_simulated_check=next_simulated_check,
                )
            elif report is not None:
                message, result = report
                if task["kind"] == "alternative_monitoring":
                    snapshot, material = alternative_changes(
                        task["monitor_snapshot"], result["alternatives"],
                        result.get("live_checks", []), task["target_price_minor"],
                    )
                    changes = {"status": "active", "next_run_at": later(now, days=1), "monitor_snapshot": snapshot}
                    result["material_changes"] = material
                    live_count = sum(change["change"] == "lower_verified_total" for change in material)
                    catalog_count = len(material) - live_count
                    alerts = []
                    if catalog_count:
                        alerts.append(f"{catalog_count} new or lower-priced candidates in the same catalog category.")
                    if live_count:
                        alerts.append(f"{live_count} watched alternatives have lower verified delivered totals.")
                    if alerts:
                        notify(conn, task, " ".join(alerts), now)
                else:
                    changes = {"status": "completed", "next_run_at": None}
                    notify(conn, task, message, now)
            else:
                changes, message, result = local_results(conn, task, now)
            status = "succeeded"
            changes["failures"] = 0
        except OfferError as exc:
            changes = retry(task, exc, now, next_simulated_check=next_simulated_check)
            status, message, result = changes["status"], str(exc), None
            if task["kind"] == "price_comparison":
                coverage = exc.coverage or getattr(offers, "coverage", None)
                if coverage:
                    result = {"coverage": coverage}
            elif grouped:
                result = exc.coverage
        changes.update(last_run_at=now, updated_at=now, lease_until=None, lease_id=None)
        conn.execute(
            f"UPDATE agent_tasks SET {','.join(k+'=?' for k in changes)} WHERE id=?",
            (*changes.values(), task["id"]),
        )
        finish_run(conn, task["lease_id"], status, labeled_message(task, message), result, source, now)
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--once",
        action="store_true",
        help="Process all currently due tasks, then exit.",
    )
    parser.add_argument(
        "--reschedule-simulated",
        action="store_true",
        help="Bring existing simulated watches forward when starting a new market schedule.",
    )
    args = parser.parse_args()
    with database_lock(exclusive=False) if production_mode() else nullcontext():
        init_db()
        if args.reschedule_simulated:
            now = now_iso()
            with transaction(write=True) as conn:
                conn.execute(
                    """UPDATE agent_tasks SET next_run_at=? WHERE quote_mode='simulated'
                    AND status IN ('active','blocked','failed') AND next_run_at>?
                    AND (lease_until IS NULL OR lease_until<=?)""",
                    (now, now, now),
                )
        poll_seconds = min(30, MarketClock().interval.total_seconds() / 4)
        while True:
            ran_task = run_once()
            ran_delivery = deliver_one()
            if not ran_task and not ran_delivery:
                if args.once:
                    return
                time.sleep(poll_seconds)


if __name__ == "__main__":
    main()

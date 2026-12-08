from datetime import datetime, timedelta, timezone
from sqlite3 import IntegrityError

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from app import db, task_store, task_worker
from app.offer_provider import Offer, OfferError
from app.simulated_market import SIMULATED_SOURCE, SimulatedOfferProvider
from app.task_models import TaskCreate, TaskPatch


SPEAKERS = ("B0B16HQ7NW", "B099WZ27SP", "B073W1R4XQ")
START = datetime(2026, 12, 5, tzinfo=timezone.utc)


@pytest.fixture
def market(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "market.db")
    monkeypatch.setenv("PICKMATE_OFFER_MODE", "simulated")
    monkeypatch.setenv("PICKMATE_SIM_MARKET_START_AT", START.isoformat())
    monkeypatch.setenv("PICKMATE_SIM_MARKET_INTERVAL_SECONDS", "8")
    monkeypatch.setenv("PICKMATE_SIM_MARKET_SEED", "market-test")
    monkeypatch.setenv("PICKMATE_SIM_MARKET_SCENARIOS", ",".join(
        f"{product}=stagger_{index}" for index, product in enumerate(SPEAKERS, 1)
    ))
    now = [START]
    monkeypatch.setattr(task_store, "now_iso", lambda: now[0].isoformat())
    monkeypatch.setattr(task_worker, "now_iso", lambda: now[0].isoformat())
    db.init_db()

    def advance(tick):
        now[0] = START + timedelta(seconds=8 * tick)
        return now[0]

    return advance


def watch(product_id=SPEAKERS[0], **fields):
    return task_store.create_task("shopper", {
        "kind": "price_tracking", "product_id": product_id,
        "target_price_minor": 20_000, **fields,
    })


def test_strict_price_watch_alerts_only_below_target_and_preserves_inclusive_targets(market):
    strict = watch(target_price_minor=21_900, target_exclusive=True)
    inclusive = watch(target_price_minor=21_900)
    assert strict["current_price_minor"] == inclusive["current_price_minor"] == 21_900
    while task_worker.run_once():
        pass
    assert {n["task_id"] for n in task_store.home("shopper")["notifications"]} == {inclusive["id"]}
    market(3)
    while task_worker.run_once():
        pass
    assert {n["task_id"] for n in task_store.home("shopper")["notifications"]} == {inclusive["id"], strict["id"]}


@pytest.mark.parametrize("grouped", [False, True])
def test_creation_persists_current_quote_and_seven_prior_ticks_before_worker(market, grouped):
    task = watch(product_id=None, product_ids=list(SPEAKERS)) if grouped else watch()
    products = SPEAKERS if grouped else SPEAKERS[:1]
    detail = task_store.task_detail("shopper", task["id"])
    assert task["current_price_minor"] == 21_900
    assert task["last_run_at"] == START.isoformat()
    assert task["next_run_at"] == START.isoformat()
    assert detail["runs"][0]["status"] == "succeeded"
    history = next(run["result"]["history"] for run in detail["runs"] if run["status"] == "observed")
    assert len(history) == 7 * len(products)
    assert all(datetime.fromisoformat(row["observed_at"]) < START for row in history)
    assert all(row["source"] == SIMULATED_SOURCE and row["source_url"] is None for row in detail["observations"])
    for product_id in products:
        observations = [row for row in detail["observations"] if row["product_id"] == product_id]
        assert [row["market_tick"] for row in observations] == list(range(0, -8, -1))
    assert not task_store.home("shopper")["notifications"]
    assert task_worker.run_once()
    assert not task_worker.run_once()
    assert len(task_store.task_detail("shopper", task["id"])["observations"]) == 8 * len(products)
    market(3)
    assert task_worker.run_once()
    assert len(task_store.home("shopper")["notifications"]) == 1


def test_historical_quotes_neither_change_the_start_price_nor_send_alerts(market, monkeypatch):
    monkeypatch.setenv("PICKMATE_SIM_MARKET_SCENARIOS", f"{SPEAKERS[0]}=discount")
    market(8)
    task = watch()
    assert task["current_price_minor"] == task["starting_price_minor"] == task["lowest_price_minor"] == 21_900
    detail = task_store.task_detail("shopper", task["id"])
    history = next(run["result"]["history"] for run in detail["runs"] if run["status"] == "observed")
    assert any(row["total_minor"] < 20_000 for row in history)
    assert not task_store.home("shopper")["notifications"]
    assert task_worker.run_once()
    assert not task_store.home("shopper")["notifications"]


@pytest.mark.parametrize("grouped", [False, True])
def test_worker_alerts_once_when_the_creation_sample_is_already_below_target(market, grouped):
    market(3)
    task = watch(product_id=None, product_ids=list(SPEAKERS)) if grouped else watch()
    assert task["current_price_minor"] < 20_000
    assert not task_store.home("shopper")["notifications"]
    assert task_worker.run_once()
    assert len(task_store.home("shopper")["notifications"]) == 1
    market(4)
    assert task_worker.run_once()
    assert len(task_store.home("shopper")["notifications"]) == 1


def test_creation_at_provider_error_retains_history_and_worker_retry(market, monkeypatch):
    monkeypatch.setenv("PICKMATE_SIM_MARKET_SCENARIOS", f"{SPEAKERS[0]}=temporary_error")
    market(2)
    task = watch(idempotency_key="retry-watch")
    assert task["current_price_minor"] is None
    assert watch(idempotency_key="retry-watch")["id"] == task["id"]
    detail = task_store.task_detail("shopper", task["id"])
    assert [run["status"] for run in detail["runs"]] == ["observed"]
    assert [row["market_tick"] for row in detail["observations"]] == list(range(1, -6, -1))
    assert task_worker.run_once()
    assert task_store.task_detail("shopper", task["id"])["task"]["status"] == "failed"
    market(3)
    assert task_worker.run_once()
    recovered = task_store.task_detail("shopper", task["id"])
    assert recovered["task"]["status"] == "active"
    assert recovered["observations"][0]["market_tick"] == 3
    assert len(task_store.home("shopper")["notifications"]) == 1


@pytest.mark.parametrize("kind", ["price_tracking", "price_comparison", "stock_tracking"])
@pytest.mark.parametrize("listing", [
    {"product_url": "https://shop.example/external-listing"},
    {"product_id": SPEAKERS[0], "currency": "EUR"},
])
def test_unsupported_listings_stay_live_and_reach_the_live_provider(market, kind, listing):
    task = task_store.create_task("shopper", {"kind": kind, **listing})
    assert task["quote_mode"] == "live"
    seen = []

    def live_provider(query):
        seen.append(query)
        return [Offer(
            product_id=query["product_id"], product_url=query["product_url"],
            merchant="Live Shop", currency=query["currency"], variant="standard", condition="new",
            price_minor=21_000, shipping_minor=0, in_stock=True, source_url="https://live.example/p",
            observed_at=datetime.now(timezone.utc),
        )]

    assert task_worker.run_once(live_provider)
    assert len(seen) == 1
    assert all(seen[0][key] == value for key, value in listing.items())
    detail = task_store.task_detail("shopper", task["id"])
    assert [row["source"] for row in detail["observations"]] == ["offer_provider"]


def test_catalog_listings_without_a_reference_price_stay_live(market, monkeypatch):
    product_one = task_store.product_one

    def unpriced_catalog_product(query, args):
        row = product_one(query, args)
        if row and args[-1] == SPEAKERS[0]:
            row["has_reference_price"] = False
        return row

    monkeypatch.setattr(task_store, "product_one", unpriced_catalog_product)
    assert watch()["quote_mode"] == "live"
    assert watch(product_id=None, product_ids=list(SPEAKERS))["quote_mode"] == "live"
    assert watch(product_id=SPEAKERS[1])["quote_mode"] == "simulated"


@pytest.mark.parametrize("finish_tick", [3, 5])
def test_group_sampling_leaves_the_next_market_tick_due_when_processing_crosses_boundaries(
    market, monkeypatch, finish_tick
):
    task = watch(product_id=None, product_ids=list(SPEAKERS))
    assert task_worker.run_once()
    market(2)
    quotes = SimulatedOfferProvider.quotes

    def crossing_quotes(self, *args, **kwargs):
        if self.tick == 2:
            market(finish_tick)
        return quotes(self, *args, **kwargs)

    monkeypatch.setattr(SimulatedOfferProvider, "quotes", crossing_quotes)
    assert task_worker.run_once()
    crossed = task_store.task_detail("shopper", task["id"])
    assert crossed["task"]["last_run_at"] == (START + timedelta(seconds=8 * finish_tick)).isoformat()
    assert crossed["task"]["next_run_at"] == (START + timedelta(seconds=24)).isoformat()
    assert {row["market_tick"] for row in crossed["observations"] if row["market_tick"] >= 0} == {0, 2}

    assert task_worker.run_once()
    assert not task_worker.run_once()
    caught_up = task_store.task_detail("shopper", task["id"])
    current_ticks = [row["market_tick"] for row in caught_up["observations"] if row["market_tick"] >= 0]
    assert set(current_ticks) == {0, 2, finish_tick}
    assert len(current_ticks) == 9
    assert len(task_store.home("shopper")["notifications"]) == 1


def test_transient_failure_across_a_boundary_retries_the_open_tick(market, monkeypatch):
    monkeypatch.setenv("PICKMATE_SIM_MARKET_SCENARIOS", f"{SPEAKERS[0]}=temporary_error")
    task = watch()
    assert task_worker.run_once()
    market(2)
    quotes = SimulatedOfferProvider.quotes

    def crossing_quotes(self, *args, **kwargs):
        if self.tick == 2:
            market(3)
        return quotes(self, *args, **kwargs)

    monkeypatch.setattr(SimulatedOfferProvider, "quotes", crossing_quotes)
    assert task_worker.run_once()
    failed = task_store.task_detail("shopper", task["id"])
    assert failed["task"]["status"] == "failed"
    assert failed["task"]["next_run_at"] == failed["task"]["last_run_at"]
    assert task_worker.run_once()
    assert not task_worker.run_once()
    recovered = task_store.task_detail("shopper", task["id"])
    assert recovered["observations"][0]["market_tick"] == 3
    assert recovered["task"]["status"] == "active"


def test_quotes_repeat_across_owners_and_stagger_on_a_shared_clock(market):
    for index, product in enumerate(SPEAKERS):
        phase = 3 + 2 * index
        task = {"kind": "price_tracking", "product_id": product, "currency": "USD"}
        snapshot = db.product_one("SELECT price FROM products WHERE product_id=?", (product,))
        baseline = SimulatedOfferProvider(market(0))(task)[0]
        assert baseline.total == round(snapshot["price"] * 100)
        before = SimulatedOfferProvider(market(phase - 1))(task)[0]
        assert before.total > 20_000
        first = SimulatedOfferProvider(market(phase))(task)[0]
        other = SimulatedOfferProvider(market(phase))({**task, "session_id": "other"})[0]
        assert first == other
        assert first.price_minor < 20_000
        assert first.provider_source == SIMULATED_SOURCE and first.source_url is None
        assert first.market_tick == phase and first.scenario == f"stagger_{index + 1}"


def test_grouped_watch_persists_three_staggered_alerts_and_isolates_quote_modes(market, monkeypatch):
    task = watch(product_id=None, product_ids=list(SPEAKERS))
    assert task["quote_mode"] == "simulated"
    assert task_store.home("shopper")["offer_mode"] == "simulated"
    assert task_worker.run_once()
    assert not task_worker.run_once()
    baseline = task_store.task_detail("shopper", task["id"])
    assert baseline["task"]["next_run_at"] == (START + timedelta(seconds=8)).isoformat()
    latest = [row for row in baseline["observations"] if row["market_tick"] == 0]
    assert [row["source"] for row in latest] == [SIMULATED_SOURCE] * 3
    assert all(row["source_url"] is None for row in latest)
    assert not task_store.home("shopper")["notifications"]

    monkeypatch.setenv("PICKMATE_OFFER_MODE", "live")
    live_task = watch()
    assert live_task["quote_mode"] == "live"
    assert task_worker.run_once(lambda query: [Offer(
        product_id=query["product_id"], merchant="Live Shop", currency="USD",
        price_minor=21_000, shipping_minor=0, in_stock=True, source_url="https://live.example/p",
        observed_at=datetime.now(timezone.utc),
    )])
    live = task_store.task_detail("shopper", live_task["id"])
    assert [row["source"] for row in live["observations"]] == ["offer_provider"]
    for phase in range(1, 10):
        market(phase)
        assert task_worker.run_once()
        assert not task_worker.run_once()
    home = task_store.home("shopper")
    assert len(home["notifications"]) == 3
    assert all("Simulated market" in notice["message"] for notice in home["notifications"])
    assert home["confirmed_savings_minor"] == 0
    detail = task_store.task_detail("shopper", task["id"])
    assert list(reversed([
        run["result"]["newly_triggered_product_ids"]
        for run in detail["runs"] if run["result"].get("newly_triggered_product_ids")
    ])) == [[product] for product in SPEAKERS]
    with pytest.raises(HTTPException, match="simulated"):
        task_store.update_task(task["id"], TaskPatch(session_id="shopper", confirmed_savings_minor=200))
    with pytest.raises(ValidationError):
        TaskCreate(
            kind="price_tracking", session_id="shopper", product_id=SPEAKERS[0],
            quote_mode="simulated",
        )
    with task_store.transaction(write=True) as conn:
        with pytest.raises(IntegrityError, match="immutable"):
            conn.execute("UPDATE agent_tasks SET quote_mode='live' WHERE id=?", (task["id"],))
        with pytest.raises(IntegrityError, match="immutable"):
            conn.execute("UPDATE agent_observations SET source='offer_provider' WHERE task_id=?", (task["id"],))


def test_temporary_error_recovers_and_resume_reads_the_current_market_tick(market, monkeypatch):
    monkeypatch.setenv("PICKMATE_SIM_MARKET_SCENARIOS", f"{SPEAKERS[0]}=temporary_error")
    task = watch()
    assert task_worker.run_once()
    market(2)
    assert task_worker.run_once()
    failed = task_store.task_detail("shopper", task["id"])
    assert failed["task"]["status"] == "failed"
    assert failed["runs"][0]["source"] == SIMULATED_SOURCE
    assert [row["market_tick"] for row in failed["observations"] if row["market_tick"] >= 0] == [0]
    assert not task_worker.run_once()
    market(3)
    assert task_worker.run_once()
    recovered = task_store.task_detail("shopper", task["id"])
    assert recovered["task"]["status"] == "active"
    assert recovered["observations"][0]["market_tick"] == 3

    task_store.update_task(task["id"], TaskPatch(session_id="shopper", status="paused"))
    market(5)
    assert not task_worker.run_once()
    task_store.update_task(task["id"], TaskPatch(session_id="shopper", status="active"))
    assert task_worker.run_once()
    restored = task_store.task_detail("shopper", task["id"])
    assert restored["observations"][0]["market_tick"] == 5
    assert len(task_store.home("shopper")["notifications"]) == 1


def test_repeat_low_steady_stock_and_unlisted_product_scenarios(market, monkeypatch):
    task = {"kind": "price_tracking", "product_id": SPEAKERS[0], "currency": "USD"}

    def quote(scenario, tick):
        monkeypatch.setenv("PICKMATE_SIM_MARKET_SCENARIOS", f"{SPEAKERS[0]}={scenario}")
        return SimulatedOfferProvider(market(tick))(task)[0]

    assert all(quote("steady", tick).total > 20_000 for tick in range(12))
    assert len({quote("repeat_low", tick).total for tick in range(3, 10)}) == 1
    assert quote("stock", 2).in_stock is False
    assert quote("stock", 4).in_stock is True
    assert quote("discount", 3).total < 20_000
    assert quote("discount", 8).total > 20_000
    with pytest.raises(OfferError, match="catalog"):
        SimulatedOfferProvider(market(0))({**task, "product_id": "unknown"})


def test_deal_comparison_and_smart_watch_use_labeled_simulated_offers(market):
    deal = watch(kind="price_comparison", product_id=SPEAKERS[0])
    assert task_worker.run_once()
    details = task_store.task_detail("shopper", deal["id"])
    offers = details["runs"][0]["result"]["compared_offers"]
    assert len(offers) >= 2
    assert all(offer["source_url"] is None and offer["source"] == SIMULATED_SOURCE for offer in offers)
    assert len({offer["shipping_minor"] for offer in offers}) >= 2
    conditional = details["runs"][0]["result"]["conditional_offers"]
    assert conditional[0]["offer_terms"] == "Simulated member pricing"
    assert "Simulated market" in details["runs"][0]["message"]

    task = task_store.create_task("shopper", {
        "kind": "need_watch", "query": "soundlink revolve", "brands": ["Bose"],
        "target_price_minor": 20_000,
    })
    assert task_worker.run_once()
    baseline = task_store.task_detail("shopper", task["id"])
    assert SPEAKERS[0] not in {entry["product_id"] for entry in baseline["runs"][0]["result"]["matches"]}
    market(3)
    assert task_worker.run_once()
    detail = task_store.task_detail("shopper", task["id"])
    result = detail["runs"][0]["result"]
    candidate = next(item for item in result["new_matches"] if item["product_id"] == SPEAKERS[0])
    assert candidate["reference_price_minor"] == 21_900
    assert candidate["total_minor"] < 20_000
    assert candidate["source"] == SIMULATED_SOURCE
    assert detail["observations"][0]["source"] == SIMULATED_SOURCE

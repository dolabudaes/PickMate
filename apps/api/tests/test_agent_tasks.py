from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app import db, offer_provider, task_store, task_worker
from app.owned_products import OwnedProductInput, create_owned_product
from app.offer_provider import Offer, OfferError
from app.routers.agent_tasks import router
from app.task_models import TaskPatch


@pytest.fixture(autouse=True)
def database(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "tasks.db")
    monkeypatch.delenv("PICKMATE_OFFERS_API_URL", raising=False)
    monkeypatch.delenv("PICKMATE_OFFERS_ADDITIONAL_SOURCES", raising=False)
    monkeypatch.delenv("PICKMATE_ALTERNATIVES_LIVE_LIMIT", raising=False)
    db.init_db()
    with task_store.transaction(write=True) as conn:
        task_store.install_task_schema(conn)


def create(kind="price_tracking", owner="a", **kwargs):
    return task_store.create_task(
        owner, {"kind": kind, "product_id": "B01N75TWSA", **kwargs}
    )


def quote(price=15000, **kwargs):
    return Offer.model_validate(
        {
            "product_id": "B01N75TWSA",
            "price_minor": price,
            "currency": "USD",
            "merchant": "Shop",
            "source_url": "https://shop.example/p",
            "observed_at": db.now_iso(),
            "in_stock": True,
            "shipping_minor": 0,
            "condition": "new",
            "variant": "v",
            **kwargs,
        }
    )


def check(task, *quotes):
    with task_store.transaction(write=True) as conn:
        conn.execute(
            "UPDATE agent_tasks SET next_run_at=? WHERE id=?",
            (db.now_iso(), task["id"]),
        )
    assert task_worker.run_once(lambda _: quotes)
    return task_store.task_detail("a", task["id"])


def test_price_watch_inbox_groups_recrossings_and_reads_the_whole_event():
    task = create(target_price_minor=12000)
    check(task, quote(15000))
    check(task, quote(11900))
    first = task_store.home("a")["notifications"][0]
    task_store.mark_read("a", first["id"])

    check(task, quote(12100))
    check(task, quote(11800))
    notices = task_store.home("a")["notifications"]
    assert len(notices) == 1
    latest = notices[0]
    assert latest["id"] != first["id"]
    assert latest["title"] == "Target reached" and latest["read_at"] is None
    assert "118.00" in latest["message"]
    with pytest.raises(HTTPException):
        task_store.mark_read("b", latest["id"])
    task_store.mark_read("a", latest["id"])
    with task_store.transaction() as conn:
        rows = conn.execute("SELECT read_at FROM agent_notifications WHERE task_id=?", (task["id"],)).fetchall()
    assert len(rows) == 2 and all(row["read_at"] for row in rows)

    with task_store.transaction(write=True) as conn:
        conn.execute("UPDATE agent_tasks SET target_price_minor=? WHERE id=?", (11000, task["id"]))
    check(task, quote(12200))
    check(task, quote(10900))
    assert len(task_store.home("a")["notifications"]) == 2


def test_percent_drop_publishes_a_deduped_price_drop_update():
    task = create(threshold_percent=10)
    check(task, quote(20000))
    check(task, quote(17900))
    check(task, quote(17800))
    notices = task_store.home("a")["notifications"]
    assert len(notices) == 1
    assert notices[0]["title"] == "Price dropped"
    assert "179.00" in notices[0]["message"]


def test_price_drop_uses_delivered_total_and_edge_triggered_alerts():
    task = create(
        target_price_minor=12000,
        threshold_percent=20,
        merchant="Shop",
        variant="v",
        condition="new",
    )
    check(task, quote(), quote(100, merchant="Other"))
    check(task, quote(11500, shipping_minor=1000))
    assert task_store.home("a")["notifications"] == []
    result = check(
        task, quote(11000, shipping_minor=1000), quote(5000, condition="used")
    )
    assert result["task"]["current_price_minor"] == 12000
    assert result["task"]["starting_price_minor"] == 15000
    assert result["task"]["lowest_price_minor"] == 12000
    check(task, quote(10500, shipping_minor=500))
    home = task_store.home("a")
    assert len(home["notifications"]) == 1
    assert home["confirmed_savings_minor"] == 0
    task_store.update_task(
        task["id"],
        TaskPatch(session_id="a", confirmed_savings_minor=3000, status="completed"),
    )
    assert task_store.home("a")["confirmed_savings_minor"] == 3000
    assert not task_worker.run_once()


def test_unverified_quotes_and_missing_configuration():
    task = create(target_price_minor=99999)
    assert task_worker.run_once()
    result = task_store.task_detail("a", task["id"])
    assert result["task"]["status"] == "blocked" and result["task"]["next_run_at"]
    assert result["runs"][0]["status"] == "blocked" and not result["observations"]
    result = check(task, quote(currency="EUR"), quote(product_id="wrong"))
    assert result["task"]["status"] == "failed" and not result["observations"]
    result = check(
        task,
        quote(shipping_minor=None, merchant="No shipping reported"),
        quote(offer_terms="Members only"),
        quote(in_stock=False),
    )
    assert len(result["observations"]) == 3
    assert (
        result["task"]["current_price_minor"] is None
        and not task_store.home("a")["notifications"]
    )


def test_stock_recovery_and_comparison():
    stock = create("stock_tracking")
    check(stock, quote(in_stock=False))
    check(stock, quote(in_stock=True))
    check(stock, quote(in_stock=True))
    assert len(task_store.home("a")["notifications"]) == 1
    compare = create("price_comparison")
    result = check(
        compare, quote(), quote(14000, merchant="Other", shipping_minor=2000)
    )
    assert result["task"]["status"] == "completed"
    assert result["runs"][0]["result"]["best_merchant"] == "Shop"


def test_provider_rejects_invalid_quotes_and_unconfigured_endpoints(monkeypatch):
    with pytest.raises(ValidationError):
        quote(observed_at=datetime.now(timezone.utc) - timedelta(days=3))
    with pytest.raises(ValidationError):
        quote(in_stock="false")
    with pytest.raises(ValidationError):
        quote(price=-1)
    monkeypatch.setenv("PICKMATE_OFFERS_API_URL", "http://invalid.example")
    with pytest.raises(OfferError):
        offer_provider.fetch_offers({})


def test_pause_during_fetch_discards_result_resume_schedules_check():
    task = create(target_price_minor=10000)

    def fetched(_):
        task_store.update_task(task["id"], TaskPatch(session_id="a", status="paused"))
        return [quote(100)]

    assert task_worker.run_once(fetched)
    result = task_store.task_detail("a", task["id"])
    assert result["runs"][0]["status"] == "cancelled"
    assert not result["observations"] and result["task"]["next_run_at"] is None
    task_store.update_task(
        task["id"], TaskPatch(session_id="a", status="active", target_price_minor=100)
    )
    assert task_worker.run_once(lambda _: [quote(100)])
    assert len(task_store.home("a")["notifications"]) == 1


def test_expired_worker_reclaim_and_idempotent_creation():
    task = create(idempotency_key="command-id")
    assert create(idempotency_key="command-id")["id"] == task["id"]
    assert create(owner="b", idempotency_key="command-id")["id"] != task["id"]
    task_worker.claim()
    with task_store.transaction(write=True) as conn:
        conn.execute(
            "UPDATE agent_tasks SET lease_until='2000' WHERE id=?", (task["id"],)
        )
    assert task_worker.run_once(lambda _: [quote()])
    runs = task_store.task_detail("a", task["id"])["runs"]
    assert [r["status"] for r in runs] == ["succeeded", "interrupted"]


def test_routes_reminder_foreign_owner_read_delete_and_digest():
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as client:
        assert (
            client.post(
                "/agent/tasks", json={"session_id": "a", "kind": "return_reminder"}
            ).status_code
            == 422
        )
        due = datetime.now(timezone.utc) + timedelta(days=2)
        asset = create_owned_product("a", OwnedProductInput(name="My TV"))
        body = {
            "session_id": "a",
            "kind": "return_reminder",
            "due_at": due.isoformat(),
            "asset_id": asset.id,
        }
        assert (
            client.post("/agent/tasks", json={**body, "session_id": "b"}).status_code
            == 404
        )
        task = client.post("/agent/tasks", json=body).json()
        route = f"/agent/tasks/{task['id']}"
        assert (
            client.get(route, params={"session_id": "a"}).json()["task"]["asset_id"]
            == asset.id
        )
        assert client.get(route, params={"session_id": "b"}).status_code == 404
        assert (
            client.patch(
                route, json={"session_id": "b", "status": "paused"}
            ).status_code
            == 404
        )
        assert client.delete(route, params={"session_id": "b"}).status_code == 404
        assert task["next_run_at"] == due.isoformat()
        assert not task_worker.run_once()
        with task_store.transaction(write=True) as conn:
            conn.execute(
                "UPDATE agent_tasks SET next_run_at=? WHERE id=?", (db.now_iso(), task["id"])
            )
        assert task_worker.run_once()
        digest = create("shopping_digest")
        assert task_worker.run_once()
        assert (
            task_store.task_detail("a", digest["id"])["runs"][0]["result"]["events"][0][
                "task_id"
            ]
            == task["id"]
        )
        notifications = client.get("/agent/home", params={"session_id": "a"}).json()[
            "notifications"
        ]
        notice = f"/agent/notifications/{notifications[0]['id']}"
        assert client.patch(notice, json={"session_id": "b"}).status_code == 404
        assert client.patch(notice, json={"session_id": "a"}).json()["read_at"]
        assert client.delete(route, params={"session_id": "a"}).status_code == 204
        assert client.get(route, params={"session_id": "a"}).status_code == 404


@pytest.mark.parametrize("kind", ["product_research", "alternative_search"])
def test_catalog_tasks_use_catalog_snapshot_without_live_observations(kind):
    pid = db.product_one(
        "SELECT product_id FROM products WHERE main_category=? AND price>0 LIMIT 1",
        (db.AUTHORIZED_CATEGORY,),
    )["product_id"]
    task = create(kind, product_id=pid)
    assert task_worker.run_once()
    result = task_store.task_detail("a", task["id"])
    assert result["task"]["status"] == "completed" and not result["observations"]
    run = result["runs"][0]
    assert (
        run["source"] == "catalog_snapshot"
        and run["result"]["product"]["product_id"] == pid
    )


def test_account_capacity_includes_retrying_tasks_and_is_checked_on_resume(monkeypatch):
    monkeypatch.setattr(task_store, "MAX_SCHEDULED_TASKS", 1)
    task = create()
    with pytest.raises(HTTPException) as err:
        create()
    assert err.value.status_code == 409
    task_store.update_task(task["id"], TaskPatch(session_id="a", status="paused"))
    create()
    create(owner="b")
    with pytest.raises(HTTPException):
        task_store.update_task(task["id"], TaskPatch(session_id="a", status="active"))
    with pytest.raises(HTTPException) as invalid:
        create(product_id="not-a-catalog-id")
    assert invalid.value.status_code == 422


def test_cached_quotes_and_out_of_order_prices_do_not_create_history_or_false_alerts():
    task = create(target_price_minor=9000)
    same_quote = quote(12000)
    check(task, same_quote)
    detail = check(task, same_quote)
    assert len(detail["observations"]) == 1
    detail = check(
        task, quote(8000, observed_at=same_quote.observed_at - timedelta(minutes=5))
    )
    assert (
        detail["runs"][0]["status"] == "failed"
        and not task_store.home("a")["notifications"]
    )
    assert detail["task"]["lowest_price_minor"] == 12000


def test_normalized_provider_only_contacts_configured_endpoint_and_bounds_input(
    monkeypatch,
):
    from contextlib import contextmanager

    monkeypatch.setenv("PICKMATE_OFFERS_API_URL", "https://provider.example/offers")
    monkeypatch.setenv("PICKMATE_OFFERS_API_TOKEN", "provider-test-token")
    payload = ('{"offers":[' + quote().model_dump_json() + "]}").encode()

    class Response:
        headers = {}

        def raise_for_status(self):
            pass

        def iter_raw(self):
            yield payload

    @contextmanager
    def stream(method, url, **options):
        assert method == "GET" and url == "https://provider.example/offers"
        assert options["params"]["product_url"] == "https://untrusted.example/listing"
        assert options["headers"]["Authorization"] == "Bearer provider-test-token"
        assert options["follow_redirects"] is False
        yield Response()

    monkeypatch.setattr(offer_provider.httpx, "stream", stream)
    task = {"product_url": "https://untrusted.example/listing", "currency": "USD"}
    assert len(offer_provider.fetch_offers(task)) == 1
    payload = b"x" * 256001
    with pytest.raises(OfferError):
        offer_provider.fetch_offers(task)


def test_price_adjustment_uses_owned_purchase_and_never_alerts_after_deadline():
    purchase = create_owned_product("a", OwnedProductInput(
        name="Purchased item", amount_minor=15000, currency="USD", merchant="Shop",
        catalog_product_id="B01N75TWSA",
    ))
    due = datetime.now(timezone.utc) + timedelta(days=2)
    task = task_store.create_task("a", {
        "kind": "price_adjustment", "asset_id": purchase.id, "due_at": due,
        "variant": "v", "condition": "new",
    })
    assert task["paid_price_minor"] == 15000 and task["product_id"] == "B01N75TWSA"
    assert task["merchant"] == "Shop"
    check(task, quote(12000, merchant="Other"), quote(14500, shipping_minor=1000))
    assert task_store.home("a")["notifications"] == []
    result = check(task, quote(13500, shipping_minor=500))
    assert result["runs"][0]["result"]["difference_minor"] == 1000
    check(task, quote(13500, shipping_minor=500))
    assert len(task_store.home("a")["notifications"]) == 1
    assert task_store.home("a")["confirmed_savings_minor"] == 0
    with task_store.transaction(write=True) as conn:
        conn.execute("UPDATE agent_tasks SET due_at=? WHERE id=?", ("2000-01-01T00:00:00+00:00", task["id"]))
    result = check(task, quote(1000))
    assert result["task"]["status"] == "completed"
    assert result["task"]["next_run_at"] is None
    assert len(task_store.home("a")["notifications"]) == 1


def test_replenishment_keeps_confirmed_schedule_and_records_reminders_without_offers(monkeypatch):
    purchase = create_owned_product("a", OwnedProductInput(name="My filter"))
    first = datetime.now(timezone.utc) + timedelta(days=2)
    task = task_store.create_task("a", {
        "kind": "replenishment", "asset_id": purchase.id, "cadence_days": 30, "due_at": first,
    })
    assert task["next_run_at"] == first.isoformat()
    assert not task_worker.run_once()

    def must_not_fetch(_):
        pytest.fail("Replenishment is based on a user-confirmed schedule.")

    monkeypatch.setattr(task_worker, "now_iso", lambda: (first + timedelta(hours=6)).isoformat())
    assert task_worker.run_once(must_not_fetch)
    result = task_store.task_detail("a", task["id"])
    assert result["task"]["next_run_at"] == (first + timedelta(days=30)).isoformat()
    assert result["runs"][0]["result"]["basis"] == "user_schedule"
    assert result["observations"] == []
    assert len(task_store.home("a")["notifications"]) == 1
    assert not task_worker.run_once(must_not_fetch)


def test_alternative_watch_alerts_on_material_candidate_changes_without_repeats(monkeypatch):
    task = create("alternative_monitoring")
    candidate = {"product_id": "alt", "title": "Candidate", "reference_price": 100, "currency": "USD"}

    def catalog(_):
        return "Catalog candidate check.", {
            "alternatives": [dict(candidate)],
            "source": "installed catalog snapshot",
            "scope": "same_category_path",
        }

    monkeypatch.setattr(task_worker, "research", catalog)
    check(task)
    check(task)
    assert task_store.home("a")["notifications"] == []
    candidate["reference_price"] = 98
    check(task)
    assert task_store.home("a")["notifications"] == []
    candidate["reference_price"] = 94.99
    result = check(task)
    assert result["runs"][0]["result"]["material_changes"][0]["product_id"] == "alt"
    check(task)
    assert len(task_store.home("a")["notifications"]) == 1
    assert result["task"]["status"] == "active" and result["observations"] == []


def test_additional_offer_sources_report_partial_coverage(monkeypatch):
    monkeypatch.setenv("PICKMATE_OFFERS_API_URL", "https://primary.example/offers")
    monkeypatch.setenv("PICKMATE_OFFERS_ADDITIONAL_SOURCES", '{"partner":{"url":"https://partner.example/offers"},"offline":{"url":"https://offline.example/offers"}}')
    calls = []

    def load(endpoint, token, task):
        calls.append(endpoint)
        if "offline" in endpoint:
            raise OfferError("Service unavailable.")
        if "partner" in endpoint:
            return [quote(14000, merchant="Other", source_url="https://other.example/p")]
        return [quote()]

    monkeypatch.setattr(offer_provider, "fetch_source", load, raising=False)
    task = create("price_comparison")
    assert task_worker.run_once()
    result = task_store.task_detail("a", task["id"])["runs"][0]["result"]
    assert result["best_merchant"] == "Other"
    assert result["coverage"] == {
        "configured": ["offer_provider", "partner", "offline"],
        "responded": ["offer_provider", "partner"],
        "unavailable": ["offline"],
    }
    assert [item["source"] for item in result["compared_offers"]] == ["partner", "offer_provider"]
    assert len(calls) == 3


def test_alternative_watch_verifies_bounded_live_candidates_and_alerts_once_for_a_drop(monkeypatch):
    task = create("alternative_monitoring")
    candidate_ids = ["alt-1", "alt-2", "alt-3", "alt-4"]
    monkeypatch.setattr(task_worker, "research", lambda task: (
        "Catalog candidate check.", {
            "alternatives": [
                {"product_id": pid, "title": f"Candidate {pid}", "reference_price": 100, "currency": "USD"}
                for pid in candidate_ids
            ],
            "scope": "same_category_path",
        },
    ))
    monkeypatch.setenv("PICKMATE_ALTERNATIVES_LIVE_LIMIT", "3")

    paid = 9000
    calls = []

    def source(request):
        candidate_id = request["product_id"]
        calls.append(candidate_id)
        if candidate_id == "alt-3":
            raise OfferError("Source unavailable.")
        if candidate_id == "alt-2":
            return [quote(1, product_id="wrong")]
        return [quote(paid, product_id=candidate_id, shipping_minor=500)]

    def poll():
        with task_store.transaction(write=True) as conn:
            conn.execute("UPDATE agent_tasks SET next_run_at=? WHERE id=?", (db.now_iso(), task["id"]))
        assert task_worker.run_once(source)
        return task_store.task_detail("a", task["id"])["runs"][0]["result"]

    baseline = poll()
    assert calls == candidate_ids[:3]
    assert baseline["material_changes"] == []
    assert [entry["status"] for entry in baseline["live_checks"]] == ["verified", "no_matching_total", "unavailable"]
    assert baseline["live_checks"][0]["total_minor"] == 9500
    assert baseline["live_checks"][0]["source_url"] == "https://shop.example/p"
    paid = 8000
    changed = poll()
    assert [entry["change"] for entry in changed["material_changes"]] == ["lower_verified_total"]
    assert changed["material_changes"][0]["product_id"] == "alt-1"
    assert len(task_store.home("a")["notifications"]) == 1
    poll()
    assert len(task_store.home("a")["notifications"]) == 1


def test_general_reminder_snooze_preserves_local_recurring_time(monkeypatch):
    now = "2026-03-07T12:00:00+00:00"
    monkeypatch.setattr(task_store, "now_iso", lambda: now)
    monkeypatch.setattr(task_worker, "now_iso", lambda: now)
    task = task_store.create_task("a", {
        "kind": "reminder", "title": "Buy coffee", "due_at": "2026-03-07T09:00:00",
        "timezone": "America/New_York", "cadence_days": 1,
    })
    assert task["next_run_at"] == "2026-03-07T14:00:00+00:00"
    snoozed = task_store.update_task(task["id"], TaskPatch(
        session_id="a", snoozed_until="2026-03-07T16:00:00Z",
    ))
    assert snoozed["next_run_at"] == "2026-03-07T16:00:00+00:00"
    assert not task_worker.run_once()
    now = "2026-03-07T16:01:00+00:00"
    assert task_worker.run_once()
    assert not task_worker.run_once()
    task = task_store.task_detail("a", task["id"])["task"]
    assert task["snoozed_until"] is None
    assert task["next_run_at"] == "2026-03-08T13:00:00+00:00"
    assert len(task_store.home("a")["notifications"]) == 1


def test_restocks_can_be_snoozed_without_changing_their_cadence(monkeypatch):
    now = "2026-12-07T14:00:00+00:00"
    monkeypatch.setattr(task_store, "now_iso", lambda: now)
    monkeypatch.setattr(task_worker, "now_iso", lambda: now)
    purchase = create_owned_product("a", OwnedProductInput(name="My coffee"))
    task = task_store.create_task("a", {
        "kind": "replenishment", "asset_id": purchase.id, "cadence_days": 30,
        "due_at": "2026-12-07T15:00:00Z",
    })
    snoozed = task_store.update_task(task["id"], TaskPatch(
        session_id="a", snoozed_until="2026-12-07T17:00:00Z",
    ))
    assert snoozed["next_run_at"] == "2026-12-07T17:00:00+00:00"
    now = "2026-12-07T16:00:00+00:00"
    assert not task_worker.run_once()
    now = "2026-12-07T17:01:00+00:00"
    assert task_worker.run_once()
    restock = task_store.task_detail("a", task["id"])["task"]
    assert restock["snoozed_until"] is None
    assert restock["next_run_at"] == "2027-01-06T15:00:00+00:00"
    assert len(task_store.home("a")["notifications"]) == 1


def test_need_watch_applies_catalog_constraints_and_deduplicates_alerts():
    task = task_store.create_task("a", {
        "kind": "need_watch", "title": "Optical cable for a sound bar",
        "category": 'path:["Electronics","Television & Video","Accessories","Cables","Optical"]',
        "query": "toslink", "target_price_minor": 1000, "brands": ["Amazon Basics"],
        "required_specs": ["gold plated"], "use_case": "sound bar",
    })
    assert task_worker.run_once()
    detail = task_store.task_detail("a", task["id"])
    evidence = detail["runs"][0]["result"]
    assert detail["runs"][0]["source"] == "catalog_snapshot"
    assert {row["product_id"] for row in evidence["matches"]} >= {"B01N75TWSA"}
    assert evidence["new_matches"]
    assert all(row["reference_price_minor"] <= 1000 and row["brand"] == "Amazon Basics"
               for row in evidence["matches"])
    assert check(task)["runs"][0]["result"]["new_matches"] == []
    assert len(task_store.home("a")["notifications"]) == 1


def test_group_price_watch_checks_each_product_and_preserves_separate_baselines():
    first, second = "B01N75TWSA", "B0BJQ8TH85"
    task = task_store.create_task("a", {
        "kind": "price_tracking", "product_ids": [first, second, second], "threshold_percent": 20,
    })
    assert task["product_ids"] == [first, second]
    prices = {first: 1500, second: 10000}

    def provider(query):
        product_id = query["product_id"]
        return [quote(prices[product_id], product_id=product_id)]

    assert task_worker.run_once(provider)
    assert not task_store.home("a")["notifications"]
    prices[second] = 7500
    with task_store.transaction(write=True) as conn:
        conn.execute("UPDATE agent_tasks SET next_run_at=? WHERE id=?", (db.now_iso(), task["id"]))
    assert task_worker.run_once(provider)
    outcome = task_store.task_detail("a", task["id"])
    assert {row["product_id"] for row in outcome["observations"]} == {first, second}
    assert outcome["runs"][0]["result"]["triggered_product_ids"] == [second]
    assert len(task_store.home("a")["notifications"]) == 1


def test_product_research_counts_and_cites_stored_reviews():
    product_id = db.product_one(
        """SELECT product_id FROM reviews WHERE rating BETWEEN 1 AND 3 AND text != ''
        ORDER BY review_id LIMIT 1""",
    )["product_id"]
    task = create("product_research", product_id=product_id)
    assert task_worker.run_once()
    result = task_store.task_detail("a", task["id"])["runs"][0]["result"]
    expected = db.product_one("SELECT COUNT(*) AS n FROM reviews WHERE product_id=?", (product_id,))["n"]
    assert result["review_count"] == expected
    assert sum(row["count"] for row in result["rating_distribution"]) <= expected
    assert "specifications" in result
    for excerpt in result["negative_review_excerpts"]:
        original = db.product_one("SELECT rating,text FROM reviews WHERE review_id=? AND product_id=?", (excerpt["id"], product_id))
        assert original["rating"] == excerpt["rating"] <= 3
        assert original["text"]
    assert result["negative_review_excerpts"]

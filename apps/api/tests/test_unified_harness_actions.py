from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Lock

from apps.api.app import db as app_db
from apps.api.app.harness.actions import execute_proposal, persist_proposal, save_to_saved_and_cart
from apps.api.app.services.events import ensure_session
from apps.api.app.services.launch_demo import KABEL_ID


def test_composite_save_is_atomic_verified_and_idempotent(monkeypatch, tmp_path):
    monkeypatch.setattr(app_db, "APP_DB_PATH", tmp_path / "app.db")
    app_db.init_db()
    ensure_session("session-1")

    first = save_to_saved_and_cart("session-1", "conversation-1", KABEL_ID, "Saved from Picki")
    second = save_to_saved_and_cart("session-1", "conversation-1", KABEL_ID, "Saved from Picki")

    assert first == {"saved": True, "verified": True, "product_id": KABEL_ID, "already": False}
    assert second == {"saved": True, "verified": True, "product_id": KABEL_ID, "already": True}
    assert app_db.one("SELECT COUNT(*) AS n FROM saved_picks WHERE session_id=? AND product_id=?", ("session-1", KABEL_ID))["n"] == 1
    assert app_db.one("SELECT COUNT(*) AS n FROM cart_items WHERE session_id=? AND product_id=?", ("session-1", KABEL_ID))["n"] == 1


def test_composite_save_rejects_unknown_product_without_partial_rows(monkeypatch, tmp_path):
    monkeypatch.setattr(app_db, "APP_DB_PATH", tmp_path / "app.db")
    app_db.init_db()
    ensure_session("session-1")

    result = save_to_saved_and_cart("session-1", "conversation-1", "missing-product", "Saved from Picki")

    assert result["saved"] is False
    assert app_db.one("SELECT COUNT(*) AS n FROM saved_picks")["n"] == 0
    assert app_db.one("SELECT COUNT(*) AS n FROM cart_items")["n"] == 0


def test_confirmed_proposal_is_session_bound_and_idempotent(monkeypatch, tmp_path):
    monkeypatch.setattr(app_db, "APP_DB_PATH", tmp_path / "app.db")
    app_db.init_db()
    ensure_session("session-1")
    ensure_session("session-2")
    proposal = persist_proposal(
        "session-1", "cart_update", {"changes": [{"action": "add", "product_id": KABEL_ID}]}
    )

    assert execute_proposal("session-2", proposal["proposal_id"])["status"] == "failed"
    first = execute_proposal("session-1", proposal["proposal_id"])
    second = execute_proposal("session-1", proposal["proposal_id"])

    assert first["status"] == "executed"
    assert second == first
    assert app_db.one("SELECT COUNT(*) AS n FROM cart_items WHERE session_id=? AND product_id=?", ("session-1", KABEL_ID))["n"] == 1


def test_concurrent_confirmation_claims_proposal_once(monkeypatch, tmp_path):
    monkeypatch.setattr(app_db, "APP_DB_PATH", tmp_path / "app.db")
    app_db.init_db()
    ensure_session("session-1")
    proposal = persist_proposal(
        "session-1", "cart_update", {"changes": [{"action": "add", "product_id": KABEL_ID}]}
    )
    from apps.api.app.services import shopping_loop

    calls = 0
    lock = Lock()
    barrier = Barrier(2)

    def counted_add(*args, **kwargs):
        nonlocal calls
        with lock:
            calls += 1
        return {"saved": True}

    monkeypatch.setattr(shopping_loop, "add_cart_item", counted_add)

    def confirm():
        barrier.wait()
        return execute_proposal("session-1", proposal["proposal_id"])

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: confirm(), range(2)))

    assert calls == 1
    assert {item["status"] for item in results} <= {"executed", "executing"}

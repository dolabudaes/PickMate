from __future__ import annotations

import httpx
import pytest

from apps.api.app import db as app_db
from apps.api.app.main import app
from apps.api.app.services.events import ensure_session
from apps.api.app.services.launch_demo import KABEL_ID


@pytest.mark.asyncio
async def test_canonical_and_legacy_routes_run_against_temp_state(monkeypatch, tmp_path):
    monkeypatch.setattr(app_db, "APP_DB_PATH", tmp_path / "app.db")
    monkeypatch.setenv("PICKI_AGENT_MODE", "deterministic")
    monkeypatch.setenv("LLM_MODE", "mock")
    app_db.init_db()
    ensure_session("api-session")
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=True)
    async with httpx.AsyncClient(transport=transport, base_url="http://pickmate.test") as client:
        canonical = await client.post("/picki/turn", json={
            "session_id": "api-session",
            "conversation_id": "api-conversation",
            "message": "Show me soundbars under $200.",
            "action": "message",
        })
        legacy = await client.post("/picki/recommend", json={
            "session_id": "api-session",
            "message": "Show me soundbars under $200.",
            "candidate_product_ids": [],
        })

    assert canonical.status_code == 200
    assert canonical.json()["harness_version"] == "unified-picki-v2"
    assert canonical.json()["active_pick"]["product"]["id"]
    assert legacy.status_code == 200
    assert legacy.json()["primary"]["product"]["id"]
    assert legacy.json()["trace_id"].startswith("agent-")


@pytest.mark.asyncio
async def test_demo_reset_uses_temp_app_database_and_remains_idempotent(monkeypatch, tmp_path):
    monkeypatch.setattr(app_db, "APP_DB_PATH", tmp_path / "demo.db")
    app_db.init_db()
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=True)
    async with httpx.AsyncClient(transport=transport, base_url="http://pickmate.test") as client:
        first = await client.post("/demo/reset")
        second = await client.post("/demo/reset")

    assert first.status_code == second.status_code == 200
    assert first.json()["session_id"] == second.json()["session_id"]
    assert first.json()["cart_ids"] == second.json()["cart_ids"]


@pytest.mark.asyncio
async def test_hybrid_response_surfaces_price_history_and_video_evidence(monkeypatch, tmp_path):
    from apps.api.app.services import products as product_service

    monkeypatch.setattr(app_db, "APP_DB_PATH", tmp_path / "evidence.db")
    monkeypatch.setenv("PICKI_AGENT_MODE", "assist")
    monkeypatch.setenv("LLM_MODE", "mock")
    original_get_products = product_service.get_products

    def products_with_video(product_ids):
        rows = original_get_products(product_ids)
        for row in rows:
            if row.get("id") == KABEL_ID:
                row["videos"] = [{"title": "Setup check", "finding": "Connector setup is shown", "strength": "medium"}]
        return rows

    monkeypatch.setattr(product_service, "get_products", products_with_video)
    app_db.init_db()
    ensure_session("hybrid-session")
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=True)
    async with httpx.AsyncClient(transport=transport, base_url="http://pickmate.test") as client:
        canonical = await client.post("/picki/turn", json={
            "session_id": "hybrid-session",
            "conversation_id": "hybrid-conversation",
            "message": "Check this product's price history and video evidence.",
            "action": "message",
            "product_id": KABEL_ID,
        })
        legacy = await client.post("/picki/price-check", json={
            "session_id": "hybrid-session",
            "message": "Check this product's price history.",
            "current_product_id": KABEL_ID,
        })

    assert canonical.status_code == legacy.status_code == 200
    facts = [item["text"] for item in canonical.json()["structured_response"]["key_facts"]]
    assert any("Catalog price history status" in fact for fact in facts)
    assert any("Video evidence (medium): Connector setup is shown" in fact for fact in facts)
    assert "Catalog price history status" in legacy.json()["primary"]["priceAnalysis"]["explanation"]
    assert any("Catalog price history status" in item["detail"] for item in legacy.json()["primary"]["evidence"])

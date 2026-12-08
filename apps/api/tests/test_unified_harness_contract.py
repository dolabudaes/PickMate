from __future__ import annotations

import inspect
import importlib.util
from pathlib import Path

import anyio

from apps.api.app.harness.agent_harness import PickiAgentHarness
from apps.api.app.routers import picki
from apps.api.app.services import shopping_loop
from apps.api.app.schemas import HarnessRequest


ROOT = Path(__file__).resolve().parents[3]


def test_all_product_routes_share_the_single_runtime_harness_instance():
    """Catches a legacy route instantiating a second runtime orchestrator."""
    assert isinstance(shopping_loop.agent_harness, PickiAgentHarness)
    assert picki.harness is shopping_loop.agent_harness


def test_composite_save_requires_saved_and_cart_readback():
    """Catches reporting save success when only one persistent list changed."""
    from apps.api.app.harness.agent_harness import save_is_persisted

    saved = [{"product_id": "p-1"}]
    cart = [{"product_id": "p-1"}]
    assert save_is_persisted("p-1", saved, cart) is True
    assert save_is_persisted("p-1", saved, []) is False
    assert save_is_persisted("p-1", [], cart) is False


def test_legacy_routes_remain_async_public_adapters():
    """Catches removal of active Expo endpoints while their DTO adapters migrate."""
    for endpoint in (
        picki.recommend,
        picki.update,
        picki.compare,
        picki.decide,
        picki.price_check,
        picki.product_question,
    ):
        assert inspect.iscoroutinefunction(endpoint)


def test_canonical_harness_exposes_one_turn_entrypoint():
    """Catches reintroducing action-specific orchestration classes."""
    assert callable(getattr(PickiAgentHarness, "run_chat_turn", None))


def test_parallel_runtime_module_is_removed():
    """Catches shipping the deleted PickMateHarness beside the canonical runtime."""
    assert importlib.util.find_spec("apps.api.app.harness.harness") is None
    assert importlib.util.find_spec("apps.api.app.services.shopping_intent") is None


def test_active_runtime_has_no_demo_product_branches():
    app_root = ROOT / "apps" / "api" / "app"
    active_files = [
        app_root / "harness" / "agent_harness.py",
        app_root / "services" / "picki_reply.py",
        app_root / "services" / "picki_assist.py",
        app_root / "services" / "shopping_compare.py",
        app_root / "services" / "decision_brief.py",
    ]
    source = "\n".join(path.read_text() for path in active_files)
    for product_id in ("B07GVWH35S", "B0BGNG1294", "B0199HAOAU"):
        assert product_id not in source
    assert not (app_root / "services" / "launch_demo_copy.py").exists()


def test_legacy_response_is_mapped_from_the_canonical_turn(monkeypatch):
    harness = PickiAgentHarness()
    product = {
        "id": "p-1",
        "name": "Example",
        "dataUpdatedAt": "2026-08-06",
        "sourceFields": {"price": 42},
    }

    async def canonical_turn(*args, **kwargs):
        return {
            "message": "Example is the best verified match.",
            "active_pick": {"product_id": "p-1", "product": product, "why_for_you": ["Verified match"], "one_caution": "Limited reviews"},
            "alternatives": [],
            "agent_trace_id": "agent-1",
            "structured_response": {
                "evidence_status": "catalog",
                "key_facts": ["Verified catalog fact"],
                "decision_brief": {
                    "angles": [{"id": "risk", "title": "Trade-off", "body": "Limited written reviews"}],
                    "change_condition": "Choose the alternative if lower price matters more.",
                    "switches": [{"id": "value", "label": "Prioritize value", "message": "Prioritize value."}],
                    "evidence": [{"source": "catalog", "claim": "Verified specification", "availability": "verified"}],
                },
            },
        }

    monkeypatch.setattr(harness, "run_chat_turn", canonical_turn)
    result = anyio.run(
        harness.run_legacy,
        HarnessRequest(session_id="s-1", action="recommend", message="Find one"),
    )

    assert result.primary["product"]["id"] == "p-1"
    assert result.evidence_summary == "Example is the best verified match."
    assert result.trace_id == "agent-1"
    assert result.data_updated_at == "2026-08-06"
    assert result.primary["evidence"]
    assert result.primary["relevantRisks"]
    assert result.primary["regretGuard"]
    assert result.regret_guard
    assert result.switch_conditions[0]["new_primary"]["id"] == "p-1"


def test_product_evidence_includes_price_history_and_video():
    from apps.api.app.harness.agent_evidence import build_product_evidence

    evidence = build_product_evidence({
        "id": "p-1",
        "sourceFields": {"price": 42, "features": [], "details": {}},
        "priceHistory": [{"date": "2026-01-01", "price": 50}, {"date": "2026-02-01", "price": 42}],
        "videos": [{"title": "Setup guide", "url": "https://video.example/setup"}],
        "reviews": [],
    })

    fields = [item["field"] for item in evidence["facts"]]
    assert any("Price history" in field for field in fields)
    assert any("Video evidence" in field for field in fields)

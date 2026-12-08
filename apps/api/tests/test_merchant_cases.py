from concurrent.futures import ThreadPoolExecutor
import json
from threading import Event

import httpx
import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import create_app


CASES = "/agent/merchant-cases"
PASSWORD = "a long test password"
SHOPPING_SCOPE = {
    "kind": "shopping_quote", "merchant": "Local Audio", "product_name": "Studio Soundbar",
    "product_identifier": "SB-200 / black", "budget_minor": 24900, "currency": "USD",
    "handoff_url": "https://shop.test/help", "details": "Ask about stock and combined shipping.",
}


@pytest.fixture
def browser(monkeypatch, tmp_path):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "merchant-cases.db")
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("PICKMATE_PUBLIC_ORIGIN", "https://pickmate.test")
    monkeypatch.setenv("PICKMATE_REGISTRATION_OPEN", "true")
    for suffix in ("URL", "TOKEN", "MERCHANTS"):
        monkeypatch.delenv(f"PICKMATE_MERCHANT_CASE_OPERATOR_{suffix}", raising=False)
    with TestClient(create_app(), base_url="https://pickmate.test", headers={"Origin": "https://pickmate.test"}) as client:
        yield client


def register(browser, username="alice"):
    response = browser.post("/auth/register", json={"username": username, "password": PASSWORD})
    assert response.status_code == 201, response.text
    return response.json()["account"]["session_id"]


def create_case(browser, session_id, scope=SHOPPING_SCOPE):
    response = browser.post(CASES, json={"session_id": session_id, **scope})
    assert response.status_code == 201, response.text
    case = response.json()
    return f"{CASES}/{case['id']}", case


def preview_case(browser, path, session_id):
    response = browser.get(f"{path}/preview", params={"session_id": session_id})
    assert response.status_code == 200, response.text
    return response.json()


def authorize_case(browser, path, session_id, preview):
    return browser.post(f"{path}/authorize", json={
        "session_id": session_id, "revision": preview["revision"], "preview_token": preview["preview_token"],
    })


@pytest.mark.parametrize("kind", ["return_refund", "warranty", "price_adjustment"])
def test_support_case_survives_login_and_separates_user_updates_from_merchant_receipts(browser, kind):
    assert browser.get(CASES, params={"session_id": "missing"}).status_code == 401
    alice = register(browser)
    path, case = create_case(browser, alice, {
        "kind": kind, "merchant": "Local Audio", "product_name": "Studio Soundbar", "order_reference": "A-521",
    })
    assert case["status"] == "draft"
    preview = preview_case(browser, path, alice)
    assert preview["delivery"] == "manual"
    assert "A-521" in preview["message"]
    assert browser.post(f"{path}/dispatch", json={"session_id": alice, "revision": case["revision"]}).status_code == 409
    response = browser.post(f"{path}/status", json={
        "session_id": alice, "revision": case["revision"], "status": "contacted", "reference": "EMAIL-1",
    })
    assert response.status_code == 200, response.text
    assert response.json()["history"][-1]["source"] == "user"
    assert response.json()["history"][-1]["reference"] == "EMAIL-1"
    assert response.json()["dispatch"] is None

    assert browser.post("/auth/logout").status_code == 204
    bob = register(browser, "bob")
    assert browser.get(CASES, params={"session_id": bob}).json() == []
    assert browser.get(path, params={"session_id": bob}).status_code == 404
    assert browser.get(f"{path}/preview", params={"session_id": bob}).status_code == 404
    assert browser.post(f"{path}/authorize", json={"session_id": bob, "revision": 1, "preview_token": "0" * 64}).status_code == 404
    assert browser.get(path, params={"session_id": alice}).status_code == 403
    assert browser.post("/auth/login", json={"username": "alice", "password": PASSWORD}).status_code == 200
    persisted = browser.get(path, params={"session_id": alice}).json()
    assert persisted["status"] == "contacted"
    assert persisted["history"][-1]["reference"] == "EMAIL-1"


def test_quote_authorization_binds_current_product_merchant_budget_and_revision(browser):
    session_id = register(browser)
    path, case = create_case(browser, session_id)
    first_preview = preview_case(browser, path, session_id)
    assert all(text in first_preview["message"] for text in ("Local Audio", "SB-200 / black", "249.00", "USD"))
    new_scope = {**SHOPPING_SCOPE, "budget_minor": 15900}
    changed = browser.patch(path, json={"session_id": session_id, "revision": case["revision"], "scope": new_scope})
    assert changed.status_code == 200, changed.text
    assert authorize_case(browser, path, session_id, first_preview).status_code == 409
    preview = preview_case(browser, path, session_id)
    approved = authorize_case(browser, path, session_id, preview)
    assert approved.status_code == 200, approved.text
    approved_case = approved.json()
    assert approved_case["authorization"]["delivery"] == "manual"
    invalid_edit = browser.patch(path, json={"session_id": session_id, "revision": approved_case["revision"], "scope": SHOPPING_SCOPE})
    assert invalid_edit.status_code == 409
    assert browser.post(f"{path}/dispatch", json={"session_id": session_id, "revision": approved_case["revision"]}).status_code == 409
    revoked = browser.post(f"{path}/revoke", json={"session_id": session_id, "revision": approved_case["revision"]})
    assert revoked.status_code == 200, revoked.text
    assert revoked.json()["authorization"] is None
    assert authorize_case(browser, path, session_id, {**preview, "revision": revoked.json()["revision"]}).status_code == 409


def test_owned_product_link_cannot_cross_accounts_and_keeps_case_editable_after_removal(browser):
    alice = register(browser)
    asset = browser.post("/agent/assets", json={"session_id": alice, "name": "Studio Soundbar"}).json()
    scope = {"kind": "warranty", "merchant": "Local Audio", "product_name": "Studio Soundbar", "asset_id": asset["id"]}
    path, case = create_case(browser, alice, scope)

    assert browser.delete(f"/agent/assets/{asset['id']}", params={"session_id": alice}).status_code == 204
    update = {"session_id": alice, "revision": case["revision"], "scope": {**scope, "details": "Add the serial number."}}
    amended = browser.patch(path, json=update)
    assert amended.status_code == 200, amended.text
    assert amended.json()["asset_id"] == asset["id"]

    bob = register(browser, "bob")
    bob_asset = browser.post("/agent/assets", json={"session_id": bob, "name": "Another device"}).json()
    assert browser.post("/auth/login", json={"username": "alice", "password": PASSWORD}).status_code == 200
    assert browser.post(CASES, json={"session_id": alice, **scope, "asset_id": bob_asset["id"]}).status_code == 404


@pytest.mark.parametrize("changes", [
    {"product_identifier": None}, {"budget_minor": 0}, {"budget_minor": True}, {"currency": "ZZZ"},
    {"handoff_url": "https://shop.test\\@attacker.test"}, {"kind": "purchase"},
    {"payment_card": "12345"}, {"order_reference": "A-521"},
])
def test_quote_scope_rejects_ambiguous_product_budget_or_extra_actions(browser, changes):
    session_id = register(browser)
    response = browser.post(CASES, json={"session_id": session_id, **SHOPPING_SCOPE, **changes})
    assert response.status_code == 422, response.text


def configure_operator(monkeypatch, handler):
    from app import merchant_cases

    monkeypatch.setenv("PICKMATE_MERCHANT_CASE_OPERATOR_URL", "https://operator.test/case-intake")
    monkeypatch.setenv("PICKMATE_MERCHANT_CASE_OPERATOR_TOKEN", "operator-test-secret")
    monkeypatch.setenv("PICKMATE_MERCHANT_CASE_OPERATOR_MERCHANTS", "Local Audio")
    monkeypatch.setattr(merchant_cases, "operator_client", lambda: httpx.Client(transport=httpx.MockTransport(handler)))


def test_operator_sends_only_authorized_scope_to_pinned_endpoint_once(browser, monkeypatch):
    received = []

    def operator(request):
        received.append(request)
        payload = json.loads(request.content)
        return httpx.Response(200, json={"request_id": payload["request_id"], "status": "accepted", "reference": "INTAKE-500"})

    configure_operator(monkeypatch, operator)
    session_id = register(browser)
    path, case = create_case(browser, session_id)
    preview = preview_case(browser, path, session_id)
    assert preview["delivery"] == "operator"
    assert preview["recipient"] == "operator.test"
    assert browser.post(f"{path}/dispatch", json={"session_id": session_id, "revision": case["revision"]}).status_code == 409
    approved = authorize_case(browser, path, session_id, preview).json()
    request_body = {"session_id": session_id, "revision": approved["revision"]}
    first = browser.post(f"{path}/dispatch", json=request_body)
    second = browser.post(f"{path}/dispatch", json=request_body)
    assert first.status_code == second.status_code == 200, first.text
    assert first.json()["dispatch"] == second.json()["dispatch"]
    assert first.json()["dispatch"]["status"] == "accepted"
    assert first.json()["dispatch"]["reference"] == "INTAKE-500"
    assert first.json()["status"] == "draft"
    request, = received
    assert str(request.url) == "https://operator.test/case-intake"
    assert request.headers["Authorization"] == "Bearer operator-test-secret"
    payload = json.loads(request.content)
    assert request.headers["Idempotency-Key"] == payload["request_id"]
    assert payload == {
        "request_id": first.json()["dispatch"]["request_id"], "case_id": case["id"],
        "operation": "request_information", "kind": "shopping_quote",
        "merchant": "Local Audio", "product_name": "Studio Soundbar", "product_identifier": "SB-200 / black",
        "details": "Ask about stock and combined shipping.", "budget_minor": 24900, "currency": "USD",
    }


def test_concurrent_dispatch_reuses_the_single_in_flight_attempt(browser, monkeypatch):
    started, release_operator = Event(), Event()
    calls = []

    def operator(request):
        calls.append(request)
        started.set()
        assert release_operator.wait(10)
        return httpx.Response(200, json={
            "request_id": request.headers["Idempotency-Key"], "status": "accepted", "reference": "INTAKE-11",
        })

    configure_operator(monkeypatch, operator)
    session_id = register(browser)
    path, _ = create_case(browser, session_id)
    approved = authorize_case(browser, path, session_id, preview_case(browser, path, session_id)).json()
    request_body = {"session_id": session_id, "revision": approved["revision"]}
    with ThreadPoolExecutor() as pool:
        first = pool.submit(browser.post, f"{path}/dispatch", json=request_body)
        try:
            assert started.wait(5)
            duplicate = browser.post(f"{path}/dispatch", json=request_body)
            assert duplicate.json()["dispatch"]["status"] == "sending"
            revoke = browser.post(f"{path}/revoke", json={"session_id": session_id, "revision": duplicate.json()["revision"]})
            assert revoke.status_code == 409
        finally:
            release_operator.set()
        assert first.result().json()["dispatch"]["request_id"] == duplicate.json()["dispatch"]["request_id"]
    assert len(calls) == 1


@pytest.mark.parametrize("failure", ["timeout", "wrong_request", "redirect"])
def test_ambiguous_operator_response_stays_unknown_without_automatic_retry(browser, monkeypatch, failure):
    calls = []

    def operator(request):
        calls.append(request)
        if failure == "timeout":
            raise httpx.ReadTimeout("timed out", request=request)
        if failure == "redirect":
            return httpx.Response(302, headers={"Location": "https://untrusted.test/collect"})
        return httpx.Response(200, json={"request_id": "different", "status": "accepted", "reference": "wrong"})

    configure_operator(monkeypatch, operator)
    session_id = register(browser)
    path, _ = create_case(browser, session_id)
    approved = authorize_case(browser, path, session_id, preview_case(browser, path, session_id)).json()
    request_body = {"session_id": session_id, "revision": approved["revision"]}
    for _ in range(2):
        response = browser.post(f"{path}/dispatch", json=request_body)
        assert response.status_code == 200, response.text
        assert response.json()["dispatch"]["status"] == "unknown"
        assert response.json()["dispatch"]["reference"] is None
    assert len(calls) == 1


def test_operator_must_match_previewed_configuration_and_allowlisted_merchant(browser, monkeypatch):
    configure_operator(monkeypatch, lambda request: pytest.fail(f"Unexpected dispatch to {request.url}"))
    session_id = register(browser)
    manual_path, _ = create_case(browser, session_id, {**SHOPPING_SCOPE, "merchant": "Unlisted vendor"})
    assert preview_case(browser, manual_path, session_id)["delivery"] == "manual"
    path, _ = create_case(browser, session_id)
    approved = authorize_case(browser, path, session_id, preview_case(browser, path, session_id)).json()
    monkeypatch.setenv("PICKMATE_MERCHANT_CASE_OPERATOR_URL", "https://operator.test/other-intake")
    refused = browser.post(f"{path}/dispatch", json={"session_id": session_id, "revision": approved["revision"]})
    assert refused.status_code == 409
    assert browser.get(path, params={"session_id": session_id}).json()["dispatch"] is None


def test_quote_can_approve_manual_handoff_with_an_operator_configured(browser, monkeypatch):
    configure_operator(monkeypatch, lambda request: pytest.fail(f"Unexpected dispatch to {request.url}"))
    session_id = register(browser)
    path, _ = create_case(browser, session_id)
    preview = preview_case(browser, path, session_id)
    result = authorize_case(browser, path, session_id, {**preview, "preview_token": preview.get("manual_preview_token")})
    assert result.status_code == 200, result.text
    assert result.json()["authorization"]["delivery"] == "manual"
    send = browser.post(f"{path}/dispatch", json={"session_id": session_id, "revision": result.json()["revision"]})
    assert send.status_code == 409

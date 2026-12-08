from concurrent.futures import ThreadPoolExecutor
from email.message import EmailMessage
import sqlite3

import pytest
from fastapi.testclient import TestClient

from app import db
from app.main import create_app


PREVIEW = "/agent/order-imports/preview"
CONFIRM = "/agent/order-imports/confirm"
EMAIL = b"""From: orders@example.com
To: private-recipient@example.net
Subject: Your order confirmation

Product: Soundbar 300
Store: Example Audio
Order Date: 2026-11-11
Unit Price: USD 199.25
Return by: 2026-12-11
Order total: USD 235.25
Delivery Address: 123 Private Street
Order link: https://example.com/private-order
"""


@pytest.fixture
def browser(monkeypatch, tmp_path):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "order-imports.db")
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("PICKMATE_PUBLIC_ORIGIN", "https://pickmate.test")
    monkeypatch.setenv("PICKMATE_REGISTRATION_OPEN", "true")
    with TestClient(create_app(), base_url="https://pickmate.test", headers={"Origin": "https://pickmate.test"}) as client:
        yield client


def register(browser, username):
    response = browser.post("/auth/register", json={"username": username, "password": "a long test password"})
    assert response.status_code == 201, response.text
    return response.json()["account"]["session_id"]


def preview(browser, data=EMAIL):
    return browser.post(PREVIEW, content=data, headers={"Content-Type": "application/octet-stream"})


def test_import_requires_explicit_review_and_preserves_order_provenance(browser):
    assert preview(browser).status_code == 401
    assert browser.post(CONFIRM, json={}).status_code == 401
    owner = register(browser, "alice")

    prepared = preview(browser)
    assert prepared.status_code == 200, prepared.text
    draft = prepared.json()
    assert {field: value for field, value in draft["fields"].items() if value is not None} == {
        "name": "Soundbar 300", "merchant": "Example Audio", "purchased_on": "2026-11-11",
        "amount_minor": 19925, "currency": "USD", "return_by": "2026-12-11",
    }
    assert draft["imported_product"] is None
    assert browser.get("/agent/assets", params={"session_id": owner}).json() == []
    assert all(secret not in prepared.text for secret in ("private-recipient", "123 Private Street", "private-order"))
    with db.db() as conn:
        staged_data = "\n".join(conn.iterdump())
    assert "Soundbar 300" not in staged_data
    assert "private-recipient" not in staged_data

    reviewed = {"import_id": draft["import_id"], "product": {**draft["fields"], "name": "Living room soundbar"}}
    created = browser.post(CONFIRM, json=reviewed)
    assert created.status_code == 200, created.text
    result = created.json()
    assert result["already_imported"] is False
    assert result["product"]["name"] == "Living room soundbar"
    assert result["provenance"]["source"] == "order_email"
    assert result["provenance"]["status"] == "user_reviewed"
    assert result["product"]["order_import"] == result["provenance"]
    saved = browser.get("/agent/assets", params={"session_id": owner}).json()
    assert saved == [result["product"]]
    asset_path = f"/agent/assets/{saved[0]['id']}"
    renamed = browser.patch(asset_path, json={"session_id": owner, "name": "Soundbar"})
    assert renamed.json()["order_import"] == result["provenance"]


def test_duplicate_imports_are_atomic_and_account_scoped(browser):
    owner = register(browser, "alice")
    draft = preview(browser).json()
    same_draft = preview(browser, EMAIL.replace(b"\n", b"\r\n")).json()
    assert draft["import_id"] == same_draft["import_id"]
    payload = {"import_id": draft["import_id"], "product": {"name": "Soundbar"}}
    with ThreadPoolExecutor(max_workers=2) as workers:
        responses = list(workers.map(lambda _: browser.post(CONFIRM, json=payload), range(2)))
    assert [response.status_code for response in responses] == [200, 200]
    results = [response.json() for response in responses]
    assert {result["already_imported"] for result in results} == {True, False}
    asset_id = results[0]["product"]["id"]
    assert results[1]["product"]["id"] == asset_id
    assert preview(browser).json()["imported_product"]["id"] == asset_id
    assert len(browser.get("/agent/assets", params={"session_id": owner}).json()) == 1

    browser.post("/auth/logout")
    other = register(browser, "bob")
    assert browser.get("/agent/assets", params={"session_id": other}).json() == []
    assert browser.post(CONFIRM, json=payload).status_code == 404
    other_draft = preview(browser).json()
    assert other_draft["imported_product"] is None
    payload["import_id"] = other_draft["import_id"]
    assert browser.post(CONFIRM, json={**payload, "session_id": owner}).status_code == 422
    other_result = browser.post(CONFIRM, json=payload).json()
    assert other_result["product"]["id"] != asset_id


def test_mime_text_excludes_attachments_markup_and_ambiguous_values(browser):
    register(browser, "alice")
    mail = EmailMessage()
    mail["From"] = "sender@example.com"
    mail.set_content("""<script>Model: Malicious Script</script>
      <img src="https://tracking.example/pixel">
      <table><tr><td>Product</td><td>Bluetooth &amp; Wi-Fi Speaker</td></tr></table>
      <p>Unit Price: $9.99</p><p>Order date: 03/04/2026</p>
      <p>Order link: https://tracking.example/private-order</p>""", subtype="html")
    mail.add_attachment("Item: Wrong Item\nModel: Private Model", filename="attachment.txt")
    response = preview(browser, mail.as_bytes())
    assert response.status_code == 200, response.text
    draft = response.json()["fields"]
    assert {field: value for field, value in draft.items() if value is not None} == {"name": "Bluetooth & Wi-Fi Speaker"}
    assert "tracking.example" not in response.text

    multi = preview(browser, b"Item: First speaker\nItem: Second speaker\nItem price: EUR 12.99\n")
    assert multi.status_code == 200
    assert multi.json()["fields"]["name"] is None
    assert multi.json()["fields"]["amount_minor"] is None


def test_order_import_requests_are_bounded_and_expire(browser):
    register(browser, "alice")
    assert preview(browser, b"0" * (1024 * 1024 + 1)).status_code == 413

    def chunks():
        for _ in range(17):
            yield b"0" * 65536

    assert browser.post(PREVIEW, content=chunks(), headers={"Content-Type": "application/octet-stream"}).status_code == 413
    assert browser.post(CONFIRM, content=b"0" * 8193, headers={"Content-Type": "application/json"}).status_code == 413
    assert preview(browser, b"\x00\x01\x02").status_code == 422
    message = EmailMessage()
    message.set_content("Product: Test speaker")
    for _ in range(65):
        message.add_attachment("Extra part", filename="extra.txt")
    assert preview(browser, message.as_bytes()).status_code == 422

    draft = preview(browser).json()
    db.execute("UPDATE order_imports SET expires_at=0 WHERE id=?", (draft["import_id"],))
    stale = browser.post(CONFIRM, json={"import_id": draft["import_id"], "product": {"name": "Speaker"}})
    assert stale.status_code == 404
    assert preview(browser).json()["import_id"] != draft["import_id"]


def test_order_import_prefers_readable_alternative_and_accepts_named_dates(browser):
    register(browser, "alice")
    mail = EmailMessage()
    mail["Subject"] = "Order confirmation"
    mail.set_content(" ")
    mail.add_alternative("""<p>Product: Bookshelf speakers</p>
      <p>Order placed: November 19, 2026</p><p>Return by: 20 Dec 2026</p>
      <p>Item price: CHF 1,099.00</p>""", subtype="html")
    prepared = preview(browser, mail.as_bytes())
    assert prepared.status_code == 200, prepared.text
    assert {field: value for field, value in prepared.json()["fields"].items() if value is not None} == {
        "name": "Bookshelf speakers", "purchased_on": "2026-11-19", "return_by": "2026-12-20",
        "amount_minor": 109900, "currency": "CHF",
    }


def test_order_import_migration_preserves_earlier_owned_records():
    from app.owned_products import insert_owned_product, OwnedProductInput, product_response

    with sqlite3.connect(":memory:") as conn:
        conn.row_factory = sqlite3.Row
        db.install_schema(conn, target_version=2)
        conn.execute("INSERT INTO sessions (id,created_at,updated_at) VALUES ('previous','before','before')")
        product = insert_owned_product(conn, "previous", OwnedProductInput(name="Existing speaker"))
        row = conn.execute("SELECT * FROM owned_products WHERE id=?", (product.id,)).fetchone()
        assert product_response(row) == product
        db.install_schema(conn, target_version=3)
        db.install_schema(conn, target_version=3)
        row = conn.execute("SELECT * FROM owned_products WHERE id=?", (product.id,)).fetchone()
        assert product_response(row) == product

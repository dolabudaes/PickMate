from contextlib import closing
import gc
import sqlite3

from fastapi.testclient import TestClient
import pytest

from app import accounts, db, manage
from app.main import create_app


PASSWORD = "a long test password"


@pytest.fixture
def browser(monkeypatch, tmp_path):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "users.db")
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("PICKMATE_PUBLIC_ORIGIN", "https://pickmate.test")
    monkeypatch.setenv("PICKMATE_REGISTRATION_OPEN", "true")
    monkeypatch.setenv("PICKI_AGENT_MODE", "deterministic")
    with TestClient(create_app(), base_url="https://pickmate.test", headers={"Origin": "https://pickmate.test"}) as client:
        yield client


def register(client, username):
    response = client.post("/auth/register", json={"username": username, "password": PASSWORD})
    assert response.status_code == 201, response.text
    return response


def test_account_isolation(browser):
    assert browser.get("/shopping/cart", params={"session_id": "unknown"}).status_code == 401
    assert browser.get("/docs").status_code == 404
    assert browser.post("/demo/reset").status_code == 404
    assert browser.get("/debug/runs").status_code == 404

    alice = register(browser, "Alice")
    assert "HttpOnly" in alice.headers["set-cookie"]
    assert "Secure" in alice.headers["set-cookie"]
    assert PASSWORD not in str(db.one("SELECT * FROM accounts"))
    alice_session = alice.json()["account"]["session_id"]
    alice_chat = browser.post(f"/sessions/{alice_session}/conversations", json={"title": "Alice's chat"}).json()["id"]
    assert browser.post("/auth/logout").status_code == 204

    bob = register(browser, "bob").json()["account"]["session_id"]
    assert bob != alice_session
    assert browser.get(f"/sessions/{alice_session}/conversations").status_code == 403
    assert browser.get("/shopping/cart", params={"session_id": alice_session}).status_code == 403
    assert browser.post("/events", json={"session_id": alice_session, "name": "product_viewed"}).status_code == 403
    assert browser.post("/picki/turn", json={"session_id": bob, "conversation_id": alice_chat}).status_code == 404
    assert browser.post(f"/sessions/{bob}/conversations", json={"id": alice_chat}).json()["id"] != alice_chat

    assert browser.post("/auth/login", json={"username": "ALICE", "password": PASSWORD}).status_code == 200
    assert browser.get(f"/sessions/{alice_session}/conversations").json()[0]["id"] == alice_chat
    assert browser.post("/picki/turn", json={
        "session_id": alice_session, "conversation_id": alice_chat, "message": "Find a soundbar under $300",
    }).status_code == 200
    product = browser.get("/products", params={"limit": 1}).json()["items"][0]["id"]
    item = {"session_id": alice_session, "product_id": product}
    assert browser.post("/shopping/cart", json=item).json()["already"] is False
    assert browser.post("/shopping/cart", json=item).json()["already"] is True
    assert browser.post("/shopping/saves", json=item).json()["saved"] is True
    assert len(browser.get("/shopping/cart", params={"session_id": alice_session}).json()) == 1
    assert len(browser.get("/shopping/saves", params={"session_id": alice_session}).json()) == 1


def test_recovery_rotates_credentials_and_invalidates_other_sessions(browser):
    recovery = register(browser, "tester").json()["recovery_key"]
    original_cookie = dict(browser.cookies)
    new_password = "a different long password"
    reset = browser.post("/auth/recover", json={"username": "tester", "recovery_key": recovery, "password": new_password})
    assert reset.status_code == 200
    assert reset.json()["recovery_key"] != recovery
    with TestClient(browser.app, base_url="https://pickmate.test", cookies=original_cookie) as other:
        assert other.get("/auth/me").status_code == 401
    assert browser.post("/auth/recover", json={"username": "tester", "recovery_key": recovery, "password": PASSWORD}).status_code == 401
    assert browser.post("/auth/login", json={"username": "tester", "password": PASSWORD}).status_code == 401
    assert browser.post("/auth/login", json={"username": "tester", "password": new_password}).status_code == 200


def test_picki_keeps_all_selected_catalog_products_in_comparison(browser):
    session_id = register(browser, "comparison-tester").json()["account"]["session_id"]
    participant = {"session_id": session_id}
    product_ids = ["B01LXDZ8WB", "B0BMF81XH2", "B000001OM5"]
    comparison = browser.post("/shopping/comparisons", json={**participant, "product_ids": product_ids}).raise_for_status().json()
    conversation = browser.post(f"/sessions/{session_id}/conversations", json={"title": "Compare from cart"}).raise_for_status().json()
    turn = {**participant, "conversation_id": conversation["id"]}
    browser.post(f"/shopping/comparisons/{comparison['id']}/conversation", json=turn).raise_for_status()

    response = browser.post("/picki/turn", json={**turn, "message": "Compare these options and explain the tradeoffs."})
    structured = response.raise_for_status().json()["structured_response"]
    assert structured["response_type"] == "COMPARE"
    table = structured["comparison_data"]
    assert {column["product_id"] for column in table["columns"]} == set(product_ids)
    assert table["winner_product_id"] is None
    assert {row["label"] for row in table["rows"]} >= {"Price", "Rating", "Kind"}
    assert "refresh-rate" not in structured["decision_brief"]["change_condition"]


def test_untrusted_origins_and_auth_rate_limits(browser, monkeypatch):
    monkeypatch.setattr(accounts, "time", lambda: 1000000)
    credentials = {"username": "robot", "password": PASSWORD}
    assert browser.get("/health", headers={"Host": "other.test"}).status_code == 400
    assert browser.post("/auth/register", headers={"Origin": "https://elsewhere.test"}, json=credentials).status_code == 403
    register(browser, "robot")
    for _ in range(8):
        assert browser.post("/auth/login", json={"username": "robot", "password": "wrong"}).status_code == 401
    blocked = browser.post("/auth/login", json=credentials)
    assert blocked.status_code == 429
    assert int(blocked.headers["Retry-After"]) > 0


def test_native_login_uses_revocable_bearer_without_relaxing_browser_csrf(browser):
    credentials = {"username": "native-shopper", "password": PASSWORD}
    native_headers = {"X-PickMate-Client": "native"}
    assert browser.post("/auth/register", headers=native_headers, json=credentials).status_code == 403
    with TestClient(browser.app, base_url="https://pickmate.test", headers=native_headers) as phone:
        registered = phone.post("/auth/register", json=credentials).raise_for_status()
        assert "set-cookie" not in registered.headers
        token = registered.json()["access_token"]
        session_id = registered.json()["account"]["session_id"]
        phone.headers["Authorization"] = f"Bearer {token}"
        assert phone.get("/auth/me").json()["account"]["session_id"] == session_id
        assert phone.get("/agent/tasks", params={"session_id": "another-workspace"}).status_code == 403
        assert phone.post("/auth/logout").status_code == 204
        assert phone.get("/auth/me").status_code == 401
    web = browser.post("/auth/login", json=credentials).raise_for_status()
    assert "access_token" not in web.json()
    with TestClient(browser.app, base_url="https://pickmate.test", cookies=dict(browser.cookies), headers=native_headers) as forged:
        assert forged.post("/auth/logout").status_code == 403
    assert browser.get("/auth/me").is_success


def test_registration_toggle_and_operator_suspend(browser, monkeypatch):
    register(browser, "owner")
    updated_password = "the updated owner password"
    changed = browser.post("/auth/password", json={"current_password": PASSWORD, "password": updated_password})
    assert changed.status_code == 200
    assert changed.json()["recovery_key"]
    monkeypatch.setenv("PICKMATE_REGISTRATION_OPEN", "false")
    assert browser.get("/auth/config").json() == {"registration_open": False}
    assert browser.post("/auth/register", json={"username": "second", "password": PASSWORD}).status_code == 403
    manage.manage_account("disable", "owner")
    assert browser.get("/auth/me").status_code == 401
    assert browser.post("/auth/login", json={"username": "owner", "password": updated_password}).status_code == 401
    manage.manage_account("enable", "owner")
    assert browser.post("/auth/login", json={"username": "owner", "password": PASSWORD}).status_code == 401
    assert browser.post("/auth/login", json={"username": "owner", "password": updated_password}).status_code == 200


def test_migrate_legacy_database_and_restore_snapshot(monkeypatch, tmp_path):
    active = tmp_path / "app.sqlite3"
    backup = tmp_path / "backup.sqlite3"
    monkeypatch.setattr(db, "APP_DB_PATH", active)
    monkeypatch.setenv("APP_ENV", "production")
    with closing(sqlite3.connect(active)) as old, old:
        old.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)")
        old.execute("INSERT INTO sessions VALUES ('legacy', 'before', 'before')")
    db.init_db()
    db.init_db()
    assert db.one("SELECT id FROM sessions WHERE id='legacy'") == {"id": "legacy"}
    account, login, _ = accounts.register_account("before", PASSWORD, None)
    manage.snapshot(active, backup)
    assert backup.stat().st_mode & 0o777 == 0o600
    accounts.register_account("after", PASSWORD, None)
    with manage.database_lock(exclusive=False), pytest.raises(RuntimeError, match="Database is in use"):
        manage.restore(backup, tmp_path, replace=True)
    with pytest.raises(RuntimeError, match="database already exists"):
        manage.restore(backup, tmp_path, replace=False)
    manage.restore(backup, tmp_path, replace=True)
    assert list(tmp_path.glob("before-restore-*.sqlite3"))
    assert db.query("SELECT username FROM accounts") == [{"username": "before"}]
    assert accounts.account_by_token(login) is None
    assert accounts.log_in("before", PASSWORD, None)[0] == account


def test_partial_backup_cannot_replace_live_database(monkeypatch, tmp_path):
    active = tmp_path / "active.sqlite3"
    backup = tmp_path / "partial.sqlite3"
    monkeypatch.setattr(db, "APP_DB_PATH", active)
    monkeypatch.setenv("APP_ENV", "production")
    db.init_db()
    account, login, _ = accounts.register_account("existing", PASSWORD, None)
    with closing(sqlite3.connect(backup)) as partial, partial:
        partial.execute("PRAGMA user_version=1")
        partial.execute("CREATE TABLE accounts(username TEXT)")

    with pytest.raises((RuntimeError, sqlite3.Error)):
        manage.restore(backup, tmp_path, replace=True)
    assert accounts.account_by_token(login) == account


def test_restore_migrates_workspace_version_two_with_existing_tasks_and_inventory(monkeypatch, tmp_path):
    active = tmp_path / "active.sqlite3"
    backup = tmp_path / "workspace-v2.sqlite3"
    monkeypatch.setattr(db, "APP_DB_PATH", active)
    monkeypatch.setenv("APP_ENV", "production")
    with closing(sqlite3.connect(backup)) as legacy, legacy:
        db.install_schema(legacy, target_version=2)
        legacy.execute("INSERT INTO sessions VALUES ('existing', 'then', 'then')")
        legacy.execute("INSERT INTO owned_products VALUES ('old-asset', 'existing', ?, 'then', 'then')",
                       (db.encode_json({"name": "Living room television"}),))
        legacy.execute("""INSERT INTO agent_tasks (id,session_id,kind,title,status,currency,created_at,updated_at)
            VALUES ('old-task','existing','price_tracking','Watch headphones','paused','USD','then','then')""")
        legacy.execute("INSERT INTO cart_items(id, session_id, product_id, created_at) VALUES ('old-cart', 'existing', 'B07GVWH35S', 'then')")

    manage.restore(backup, tmp_path, replace=False)
    with closing(db.db()) as restored:
        assert restored.execute("PRAGMA user_version").fetchone()[0] == db.APP_SCHEMA_VERSION
        manage.validate_app(restored)
        assert restored.execute("SELECT order_import_reviewed_at FROM owned_products WHERE id='old-asset'").fetchone()[0] is None
        assert tuple(restored.execute("SELECT status,cadence_days FROM agent_tasks WHERE id='old-task'").fetchone()) == ("paused", None)
        assert restored.execute("SELECT COUNT(*) FROM shopping_suggestion_settings").fetchone()[0] == 0
        assert restored.execute("SELECT quantity FROM cart_items WHERE id='old-cart'").fetchone()[0] == 1
    assert db.one("SELECT title FROM agent_tasks WHERE id='old-task'") == {"title": "Watch headphones"}


def test_unknown_production_images_return_not_found(browser):
    assert browser.get("/media/product/nonexistent").status_code == 404
    assert browser.get("/media/catalog/nonexistent").status_code == 404


def test_restore_recovers_from_damaged_live_database(monkeypatch, tmp_path):
    active = tmp_path / "active.sqlite3"
    backup = tmp_path / "backup.sqlite3"
    monkeypatch.setattr(db, "APP_DB_PATH", active)
    monkeypatch.setenv("APP_ENV", "production")
    db.init_db()
    account, login, _ = accounts.register_account("before", PASSWORD, None)
    manage.snapshot(active, backup)
    gc.collect()
    with closing(sqlite3.connect(active)) as connection:
        assert connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0] == 0
    damaged_bytes = b"incomplete SQLite data after an interrupted disk write"
    active.write_bytes(damaged_bytes)
    manage.restore(backup, tmp_path, replace=True)
    assert [entry.read_bytes() for entry in tmp_path.glob("damaged-*/active.sqlite3")] == [damaged_bytes]
    assert accounts.account_by_token(login) is None
    assert accounts.log_in("before", PASSWORD, None)[0] == account

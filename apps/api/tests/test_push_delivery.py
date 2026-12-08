from datetime import datetime, timedelta, timezone

from app import accounts, db, push_delivery, task_store, task_worker


def test_worker_pushes_once_per_device_and_removes_invalid_token(monkeypatch, tmp_path):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "push.sqlite")
    monkeypatch.setenv("PICKMATE_PUSH_ENABLED", "true")
    db.init_db()
    account, first_login, _ = accounts.register_account("push-qa", "qa-never-in-production", None)
    _, second_login = accounts.log_in("push-qa", "qa-never-in-production", None)
    owner = account.session_id
    for token, login in (("ExpoPushToken[first-test]", first_login), ("ExpoPushToken[second-test]", second_login)):
        push_delivery.register_device(owner, accounts.digest(login), token)

    before = datetime.now(timezone.utc) - timedelta(minutes=1)
    task = task_store.create_task(owner, {"kind": "reminder", "title": "Private test reminder", "due_at": before.isoformat(), "timezone": "UTC"})
    assert task_worker.run_once()
    sent = []

    def provider(endpoint, payload):
        sent.append(payload)
        token = payload["to"]
        return {"data": {"status": "ok", "id": "receipt"} if "first" in token else
                {"status": "error", "details": {"error": "DeviceNotRegistered"}}}

    assert push_delivery.deliver_one(provider)
    assert push_delivery.deliver_one(provider)
    assert not push_delivery.deliver_one(provider)
    assert {value["data"]["taskId"] for value in sent} == {task["id"]}
    assert all("Private test reminder" not in value["body"] for value in sent)
    with task_store.transaction() as conn:
        assert conn.execute("SELECT COUNT(*) FROM push_devices").fetchone()[0] == 1

    with task_store.transaction(write=True) as conn:
        conn.execute("UPDATE push_deliveries SET next_at=?", (before.isoformat(),))
    assert push_delivery.deliver_one(lambda endpoint, value: {"data": {"receipt": {"status": "ok"}}})
    assert not push_delivery.deliver_one(provider)
    with task_store.transaction() as conn:
        assert conn.execute("SELECT status FROM push_deliveries").fetchone()[0] == "accepted"


def test_revoking_a_login_removes_queued_push_for_that_installation(monkeypatch, tmp_path):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "push.sqlite")
    monkeypatch.setenv("PICKMATE_PUSH_ENABLED", "true")
    db.init_db()
    account, login, _ = accounts.register_account("logout-qa", "qa-never-in-production", None)
    login_hash = accounts.digest(login)
    push_delivery.register_device(account.session_id, login_hash, "ExpoPushToken[logged-out]")
    task = task_store.create_task(account.session_id, {
        "kind": "reminder", "title": "Due", "due_at": datetime.now(timezone.utc).isoformat(), "timezone": "UTC",
    })
    assert task_worker.run_once()
    with task_store.transaction(write=True) as conn:
        assert conn.execute("SELECT COUNT(*) FROM push_deliveries").fetchone()[0] == 1
        conn.execute("DELETE FROM account_logins WHERE token_hash=?", (login_hash,))
    assert not push_delivery.deliver_one(lambda *_: None)
    assert task_store.home(account.session_id)["notifications"][0]["task_id"] == task["id"]


def test_malformed_expo_response_retries_without_stopping_worker(monkeypatch, tmp_path):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "push.sqlite")
    monkeypatch.setenv("PICKMATE_PUSH_ENABLED", "true")
    db.init_db()
    account, login, _ = accounts.register_account("push-response-qa", "qa-never-in-production", None)
    push_delivery.register_device(account.session_id, accounts.digest(login), "ExpoPushToken[provider-response]")
    due = (datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat()
    task_store.create_task(account.session_id, {"kind": "reminder", "title": "Due", "due_at": due, "timezone": "UTC"})
    assert task_worker.run_once()

    for malformed in ([], {"data": ["unexpected"]}):
        assert push_delivery.deliver_one(lambda *_: malformed)
        with task_store.transaction(write=True) as conn:
            assert conn.execute("SELECT status FROM push_deliveries").fetchone()[0] == "pending"
            conn.execute("UPDATE push_deliveries SET next_at=?", (due,))

    assert push_delivery.deliver_one(lambda *_: {"data": {"status": "ok", "id": "recovered-ticket"}})
    with task_store.transaction() as conn:
        assert conn.execute("SELECT ticket FROM push_deliveries").fetchone()[0] == "recovered-ticket"


def test_first_opt_in_delivers_a_recent_unread_task_notice(monkeypatch, tmp_path):
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "push.sqlite")
    monkeypatch.setenv("PICKMATE_PUSH_ENABLED", "true")
    db.init_db()
    account, login, _ = accounts.register_account("push-opt-in-qa", "qa-never-in-production", None)
    now = datetime.now(timezone.utc)
    task_ids = []
    for title in ("During permission request", "Read in the app", "Old reminder"):
        task = task_store.create_task(account.session_id, {
            "kind": "reminder", "title": title, "due_at": (now - timedelta(minutes=1)).isoformat(), "timezone": "UTC",
        })
        assert task_worker.run_once()
        task_ids.append(task["id"])
    with task_store.transaction(write=True) as conn:
        conn.execute("UPDATE agent_notifications SET read_at=? WHERE task_id=?", (now.isoformat(), task_ids[1]))
        conn.execute("UPDATE agent_notifications SET created_at=? WHERE task_id=?", ((now - timedelta(hours=1)).isoformat(), task_ids[2]))
    assert not push_delivery.deliver_one()

    for _ in range(2):
        push_delivery.register_device(account.session_id, accounts.digest(login), "ExpoPushToken[first-opt-in]")
    sent = []

    def provider(endpoint, payload):
        sent.append(payload["data"]["taskId"])
        return {"data": {"status": "ok", "id": "first-opt-in-ticket"}}

    assert push_delivery.deliver_one(provider)
    assert not push_delivery.deliver_one(provider)
    assert sent == [task_ids[0]]

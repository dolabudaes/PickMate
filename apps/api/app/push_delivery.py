"""Deliver committed task notices to opted-in native sessions through Expo."""
import os
import re
from datetime import datetime, timedelta, timezone

import httpx

from .db import now_iso
from .task_store import transaction

TOKEN = re.compile(r"(?:Exponent|Expo)PushToken\[[A-Za-z0-9_.-]{1,150}\]")
SEND = "https://exp.host/--/api/v2/push/send"
RECEIPTS = "https://exp.host/--/api/v2/push/getReceipts"


def enabled():
    return os.getenv("PICKMATE_PUSH_ENABLED", "false").strip().lower() == "true"


def install_push_schema(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS push_devices (
        token TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        login_hash TEXT NOT NULL REFERENCES account_logins(token_hash) ON DELETE CASCADE)""")
    conn.execute("CREATE INDEX IF NOT EXISTS push_device_owner ON push_devices(session_id,login_hash)")
    conn.execute("""CREATE TABLE IF NOT EXISTS push_deliveries (
        notice_id TEXT NOT NULL REFERENCES agent_notifications(id) ON DELETE CASCADE,
        token TEXT NOT NULL REFERENCES push_devices(token) ON DELETE CASCADE,
        status TEXT NOT NULL, next_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, ticket TEXT,
        PRIMARY KEY(notice_id,token))""")
    conn.execute("CREATE INDEX IF NOT EXISTS push_due ON push_deliveries(status,next_at)")


def register_device(session_id, login_hash, token):
    if not TOKEN.fullmatch(token):
        raise ValueError("Invalid Expo push token.")
    with transaction(write=True) as conn:
        existing = conn.execute("SELECT 1 FROM push_devices WHERE session_id=? AND login_hash=?", (session_id, login_hash)).fetchone()
        conn.execute("DELETE FROM push_devices WHERE (token=? AND login_hash<>?) OR (login_hash=? AND token<>?)",
                     (token, login_hash, login_hash, token))
        conn.execute("INSERT OR IGNORE INTO push_devices(token,session_id,login_hash) VALUES(?,?,?)",
                     (token, session_id, login_hash))
        if existing is None:
            # The first task can finish while the permission prompt is open.
            now = now_iso()
            conn.execute("""INSERT OR IGNORE INTO push_deliveries(notice_id,token,status,next_at)
                SELECT n.id,?,'pending',? FROM agent_notifications n JOIN agent_tasks t ON t.id=n.task_id
                WHERE t.session_id=? AND n.read_at IS NULL AND n.created_at>=?
                ORDER BY n.created_at DESC LIMIT 10""", (token, now, session_id, _next(now, -5)))


def unregister_device(session_id, login_hash):
    with transaction(write=True) as conn:
        conn.execute("DELETE FROM push_devices WHERE session_id=? AND login_hash=?", (session_id, login_hash))


def queue_notice(conn, session_id, notice_id, now):
    if enabled():
        conn.execute("""INSERT OR IGNORE INTO push_deliveries(notice_id,token,status,next_at)
            SELECT ?,token,'pending',? FROM push_devices WHERE session_id=?""", (notice_id, now, session_id))


def expo_request(url, payload):
    access_token = os.getenv("PICKMATE_EXPO_ACCESS_TOKEN", "").strip()
    headers = {"Authorization": f"Bearer {access_token}"} if access_token else {}
    response = httpx.post(url, json=payload, headers=headers, timeout=8)
    response.raise_for_status()
    return response.json()


def _next(now, minutes):
    return (datetime.fromisoformat(now) + timedelta(minutes=minutes)).isoformat()


def _claim(now):
    with transaction(write=True) as conn:
        row = conn.execute("""SELECT d.*, n.task_id, n.created_at, p.login_hash FROM push_deliveries d
            JOIN push_devices p ON p.token=d.token JOIN account_logins l ON l.token_hash=p.login_hash
            JOIN accounts a ON a.id=l.account_id AND a.session_id=p.session_id
            JOIN agent_notifications n ON n.id=d.notice_id
            WHERE d.status IN ('pending','receipt') AND d.next_at<=? AND l.expires_at>?
                AND a.disabled_at IS NULL ORDER BY d.next_at,d.notice_id LIMIT 1""",
            (now, int(datetime.now(timezone.utc).timestamp()))).fetchone()
        if row is not None:
            conn.execute("UPDATE push_deliveries SET next_at=?, attempts=attempts+1 WHERE notice_id=? AND token=?",
                         (_next(now, 2), row["notice_id"], row["token"]))
        return dict(row) if row else None


def _finish(row, now, status, *, ticket=None, minutes=0, invalid=False):
    with transaction(write=True) as conn:
        if invalid:
            conn.execute("DELETE FROM push_devices WHERE token=? AND login_hash=?", (row["token"], row["login_hash"]))
        else:
            conn.execute("""UPDATE push_deliveries SET status=?,ticket=?,next_at=?, attempts=?
                WHERE notice_id=? AND token=? AND attempts=?""",
                (status, ticket, _next(now, minutes), 0 if row["status"] != status else row["attempts"] + 1,
                 row["notice_id"], row["token"], row["attempts"] + 1))


def deliver_one(request=expo_request):
    if not enabled():
        return False
    now = now_iso()
    row = _claim(now)
    if row is None:
        return False
    if row["created_at"] < _next(now, -1440):
        _finish(row, now, "expired")
        return True
    if row["status"] == "pending" and row["attempts"] >= 8:
        _finish(row, now, "failed")
        return True
    try:
        checking_receipt = row["status"] == "receipt"
        if checking_receipt:
            reply = request(RECEIPTS, {"ids": [row["ticket"]]})
        else:
            reply = request(SEND, {
                "to": row["token"], "title": "Picki", "body": "A shopping task has an update.",
                "data": {"taskId": row["task_id"], "noticeId": row["notice_id"]},
                "channelId": "shopping-tasks", "ttl": 86400,
            })
        data = reply.get("data") if isinstance(reply, dict) else None
        if not isinstance(data, dict):
            raise ValueError("Invalid Expo push response.")
        result = data.get(row["ticket"], {}) if checking_receipt else data
        if not isinstance(result, dict):
            raise ValueError("Invalid Expo push result.")
    except httpx.HTTPStatusError as error:
        retry = error.response.status_code in {408, 429} or error.response.status_code >= 500
        _finish(row, now, row["status"] if retry else "failed", ticket=row["ticket"], minutes=15)
        return True
    except (httpx.RequestError, ValueError):
        _finish(row, now, row["status"], ticket=row["ticket"], minutes=15)
        return True
    details = result.get("details")
    error_code = details.get("error") if isinstance(details, dict) else None
    if result.get("status") == "ok":
        if checking_receipt:
            _finish(row, now, "accepted", ticket=row["ticket"])
        elif isinstance(result.get("id"), str):
            _finish(row, now, "receipt", ticket=result["id"], minutes=15)
        else:
            _finish(row, now, "failed")
    elif error_code == "DeviceNotRegistered":
        _finish(row, now, "failed", invalid=True)
    else:
        missing_receipt = checking_receipt and not result
        limited = error_code == "MessageRateExceeded"
        _finish(row, now, row["status"] if missing_receipt or limited else "failed", ticket=row["ticket"], minutes=15)
    return True

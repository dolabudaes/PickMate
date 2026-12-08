from __future__ import annotations

from dataclasses import dataclass
import hashlib
import hmac
import secrets
import sqlite3
from threading import BoundedSemaphore
from time import time

from fastapi import HTTPException

from .db import db, now_iso, one

COOKIE_NAME = "__Host-pickmate_session"
SESSION_AGE = 14 * 24 * 60 * 60
_HASH_WORKERS = BoundedSemaphore(2)


@dataclass(frozen=True)
class Account:
    id: str
    username: str
    session_id: str


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def password_hash(password: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    with _HASH_WORKERS:
        hashed = hashlib.scrypt(
            password.encode("utf-8"), salt=bytes.fromhex(salt), n=2**15, r=8, p=3, maxmem=40 * 1024**2,
        )
    return f"{salt}:${hashed.hex()}"


def password_matches(password: str, stored: str) -> bool:
    return hmac.compare_digest(password_hash(password, stored.split(":", 1)[0]), stored)


def account_by_token(token: str) -> Account | None:
    row = one(
        """SELECT a.id, a.username, a.session_id FROM account_logins l JOIN accounts a ON a.id=l.account_id
           WHERE l.token_hash=? AND l.expires_at>? AND a.disabled_at IS NULL""",
        (digest(token), int(time())),
    )
    return Account(**row) if row else None


def store_login(conn: sqlite3.Connection, account_id: str, previous_token: str | None) -> str:
    token = secrets.token_urlsafe(32)
    now = int(time())
    conn.execute("DELETE FROM account_logins WHERE expires_at<=?", (now,))
    if previous_token:
        conn.execute("DELETE FROM account_logins WHERE token_hash=?", (digest(previous_token),))
    conn.execute(
        "INSERT INTO account_logins(token_hash,account_id,expires_at) VALUES(?,?,?)",
        (digest(token), account_id, now + SESSION_AGE),
    )
    return token


def register_account(username: str, password: str, previous_token: str | None) -> tuple[Account, str, str]:
    account = Account(secrets.token_hex(16), username, f"session-{secrets.token_hex(20)}")
    hashed_password = password_hash(password)
    recovery_key = secrets.token_urlsafe(32)
    now = now_iso()
    with db() as conn:
        conn.execute(
            "INSERT INTO sessions(id,created_at,updated_at) VALUES(?,?,?)",
            (account.session_id, now, now),
        )
        inserted = conn.execute(
            """INSERT INTO accounts(id,username,session_id,password_hash,recovery_hash,created_at)
               VALUES(?,?,?,?,?,?) ON CONFLICT(username) DO NOTHING""",
            (account.id, username, account.session_id, hashed_password, digest(recovery_key), now),
        )
        if not inserted.rowcount:
            raise HTTPException(409, "That username is already in use.")
        token = store_login(conn, account.id, previous_token)
    return account, token, recovery_key


def log_in(username: str, password: str, previous_token: str | None) -> tuple[Account, str]:
    row = one("SELECT * FROM accounts WHERE username=?", (username,))
    stored = row["password_hash"] if row else f"{'0' * 32}:{'0' * 128}"
    if not password_matches(password, stored) or not row or row["disabled_at"]:
        raise HTTPException(401, "The username or password is incorrect.")
    account = Account(row["id"], row["username"], row["session_id"])
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        active = conn.execute(
            "SELECT 1 FROM accounts WHERE id=? AND password_hash=? AND disabled_at IS NULL", (account.id, stored),
        ).fetchone()
        if not active:
            raise HTTPException(401, "The username or password is incorrect.")
        token = store_login(conn, account.id, previous_token)
    return account, token


def replace_credentials(
    username: str, credential: str, password: str, *, recovery: bool,
) -> tuple[Account, str, str]:
    row = one("SELECT * FROM accounts WHERE username=? AND disabled_at IS NULL", (username,))
    stored = row["password_hash"] if row else f"{'0' * 32}:{'0' * 128}"
    if recovery:
        valid = hmac.compare_digest(digest(credential), (row or {}).get("recovery_hash") or "0" * 64)
    else:
        valid = password_matches(credential, stored)
    if not row or not valid:
        raise HTTPException(401, "The current password or recovery key is incorrect.")

    account = Account(row["id"], row["username"], row["session_id"])
    new_password_hash = password_hash(password)
    new_recovery_key = secrets.token_urlsafe(32)
    with db() as conn:
        updated = conn.execute(
            """UPDATE accounts SET password_hash=?, recovery_hash=?
               WHERE id=? AND password_hash=? AND recovery_hash=? AND disabled_at IS NULL""",
            (new_password_hash, digest(new_recovery_key), account.id, stored, row["recovery_hash"]),
        )
        if not updated.rowcount:
            raise HTTPException(409, "Credentials changed. Please try again.")
        conn.execute("DELETE FROM account_logins WHERE account_id=?", (account.id,))
        token = store_login(conn, account.id, None)
    return account, token, new_recovery_key


def apply_rate_limit(scope: str, identity: str, limit: int, duration: int) -> None:
    now = int(time())
    window_start = now - now % duration
    expires = window_start + duration
    # Include the window in the key so concurrent requests count atomically.
    key = digest(f"{scope}:{identity}:{window_start}")
    with db() as conn:
        conn.execute("DELETE FROM request_limits WHERE expires_at<=?", (now,))
        count = conn.execute(
            """INSERT INTO request_limits(key,expires_at,hits) VALUES(?,?,1)
               ON CONFLICT(key) DO UPDATE SET hits=hits+1 WHERE hits<?
               RETURNING hits""",
            (key, expires, limit),
        ).fetchone()
    if not count:
        raise HTTPException(429, "Too many requests. Please try again later.", headers={"Retry-After": str(expires - now)})

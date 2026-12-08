from __future__ import annotations

import sqlite3

from ..db import execute, one


def install_notification_settings_schema(conn: sqlite3.Connection) -> None:
    conn.execute(
        """CREATE TABLE IF NOT EXISTS notification_settings (
            session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
            show_unread_update_badges INTEGER NOT NULL CHECK (show_unread_update_badges IN (0, 1))
        )"""
    )


def get_notification_settings(session_id: str) -> dict[str, bool]:
    row = one("SELECT show_unread_update_badges FROM notification_settings WHERE session_id=?", (session_id,))
    return {"show_unread_update_badges": bool(row["show_unread_update_badges"]) if row else True}


def set_notification_settings(session_id: str, show_unread_update_badges: bool) -> dict[str, bool]:
    execute(
        """INSERT INTO notification_settings(session_id, show_unread_update_badges) VALUES (?, ?)
        ON CONFLICT(session_id) DO UPDATE SET show_unread_update_badges=excluded.show_unread_update_badges""",
        (session_id, int(show_unread_update_badges)),
    )
    return {"show_unread_update_badges": show_unread_update_badges}

"""Database and account operations for the self-hosted PickMate installation."""

from __future__ import annotations

import argparse
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import os
from pathlib import Path
import secrets
import shutil
import sqlite3
import sys
import tempfile
import time

from . import db
from .accounts import digest


def read_only(path: Path) -> sqlite3.Connection:
    return sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True, timeout=10)


@contextmanager
def database_lock(*, exclusive: bool):
    import fcntl

    db.APP_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    lock_path = db.APP_DB_PATH.with_suffix(".maintenance.lock")
    with lock_path.open("ab") as lock:
        try:
            fcntl.flock(lock, (fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH) | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("Database is in use. Stop the API, worker, and backup service before restoring.") from None
        yield


def integrity_check(conn: sqlite3.Connection) -> None:
    if [tuple(row) for row in conn.execute("PRAGMA integrity_check")] != [("ok",)]:
        raise RuntimeError("SQLite integrity check failed")
    if conn.execute("PRAGMA foreign_key_check").fetchone():
        raise RuntimeError("SQLite foreign key check failed")


def table_constraints(conn: sqlite3.Connection, name: str) -> tuple[set, set]:
    unique_indexes = conn.execute('SELECT name FROM pragma_index_list(?) WHERE "unique" AND NOT partial', (name,))
    unique_columns = {
        tuple(row[0] for row in conn.execute("SELECT name FROM pragma_index_info(?) ORDER BY seqno", (index,)))
        for (index,) in unique_indexes
    }
    foreign_keys = {tuple(row) for row in conn.execute(
        'SELECT seq, "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?)', (name,),
    )}
    return unique_columns, foreign_keys


def validate_app(conn: sqlite3.Connection) -> None:
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    if version < 1 or version > db.APP_SCHEMA_VERSION:
        raise RuntimeError("Expected a supported PickMate account database")
    with closing(sqlite3.connect(":memory:")) as reference:
        db.install_schema(reference, target_version=version)
        tables = reference.execute("SELECT name FROM sqlite_schema WHERE type='table'").fetchall()
        for (name,) in tables:
            expected = set(reference.execute("SELECT name, type, pk FROM pragma_table_info(?)", (name,)))
            actual = {tuple(row) for row in conn.execute("SELECT name, type, pk FROM pragma_table_info(?)", (name,))}
            if not expected <= actual or table_constraints(reference, name) != table_constraints(conn, name):
                raise RuntimeError(f"Missing or incompatible table in application database: {name}")


def validate_catalog(conn: sqlite3.Connection) -> None:
    count = conn.execute(
        "SELECT COUNT(*) FROM products WHERE main_category=?", (db.AUTHORIZED_CATEGORY,),
    ).fetchone()[0]
    if not count:
        raise RuntimeError("The catalog has no Home Audio & Theater products")


def snapshot(source: Path, target: Path, *, catalog: bool = False) -> None:
    if target.exists() or source.resolve() == target.resolve():
        raise RuntimeError(f"Output already exists: {target}")
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_path = tempfile.mkstemp(prefix=f".{target.name}.", dir=target.parent)
    os.close(fd)
    temp = Path(temporary_path)
    try:
        with closing(read_only(source)) as original, closing(sqlite3.connect(temp, timeout=10)) as copy:
            (validate_catalog if catalog else validate_app)(original)
            original.backup(copy, pages=256, sleep=0.05)
            copy.execute("PRAGMA journal_mode=DELETE")
            integrity_check(copy)
        if catalog:
            temp.chmod(0o644)
        os.link(temp, target)
    finally:
        temp.unlink(missing_ok=True)
    print(target, flush=True)


def backup_path(directory: Path, prefix: str = "pickmate") -> Path:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    return directory / f"{prefix}-{stamp}.sqlite3"


def preserve_live_database(directory: Path) -> bool:
    try:
        with closing(read_only(db.APP_DB_PATH)) as original:
            validate_app(original)
            integrity_check(original)
    except sqlite3.DatabaseError as error:
        code = getattr(error, "sqlite_errorcode", 0) & 0xff
        if code not in {sqlite3.SQLITE_CORRUPT, sqlite3.SQLITE_NOTADB}:
            raise
    except RuntimeError:
        pass
    else:
        snapshot(db.APP_DB_PATH, backup_path(directory, "before-restore"))
        return True

    damaged = backup_path(directory, "damaged").with_suffix("")
    damaged.mkdir(mode=0o700, parents=True)
    sidecars = [db.APP_DB_PATH.with_name(db.APP_DB_PATH.name + suffix) for suffix in ("-wal", "-shm", "-journal")]
    sidecars = [path for path in sidecars if path.exists()]
    for path in [db.APP_DB_PATH, *sidecars]:
        copy = damaged / path.name
        shutil.copyfile(path, copy)
        copy.chmod(0o600)
    for path in sidecars:
        path.unlink()
    print(f"Preserved the damaged database in {damaged}", flush=True)
    return False


def restore(source: Path, directory: Path, *, replace: bool) -> None:
    if db.APP_DB_PATH.resolve() == source.resolve():
        raise RuntimeError("Choose a backup file separate from the active database")
    with database_lock(exclusive=True):
        if db.APP_DB_PATH.exists():
            if not replace:
                raise RuntimeError("The database already exists. Pass --replace to restore over it.")
        with tempfile.TemporaryDirectory(prefix=".restore-", dir=db.APP_DB_PATH.parent) as temporary:
            staged_path = Path(temporary) / "staged.sqlite3"
            with closing(sqlite3.connect(staged_path)) as staged:
                with closing(read_only(source)) as backup:
                    backup.backup(staged)
                validate_app(staged)
                integrity_check(staged)
                with staged:
                    staged.execute("BEGIN IMMEDIATE")
                    db.install_schema(staged)
                    staged.execute("DELETE FROM account_logins")
                staged.execute("PRAGMA journal_mode=DELETE")
            if db.APP_DB_PATH.exists() and preserve_live_database(directory):
                with closing(read_only(staged_path)) as staged, closing(db.db()) as target:
                    staged.backup(target)
            else:
                staged_path.chmod(0o600)
                staged_path.replace(db.APP_DB_PATH)
    print("Database restored. Users will be asked to sign in again.", flush=True)


def backup_loop(directory: Path) -> None:
    while True:
        try:
            with database_lock(exclusive=False):
                snapshot(db.APP_DB_PATH, backup_path(directory, "automatic"))
            backups = sorted(directory.glob("automatic-*.sqlite3"), reverse=True)
            for expired in backups[14:]:
                expired.unlink()
        except (OSError, sqlite3.Error, RuntimeError) as error:
            print(f"Backup failed: {error}", file=sys.stderr, flush=True)
            time.sleep(300)
            continue
        time.sleep(86400)


def manage_account(command: str, username: str | None = None) -> None:
    with closing(db.db()) as conn, conn:
        if command == "accounts":
            print("username\tcreated_at\tstatus")
            for row in conn.execute("SELECT username,created_at,disabled_at FROM accounts ORDER BY username"):
                print(f"{row['username']}\t{row['created_at']}\t" + ("disabled" if row["disabled_at"] else "active"))
            return
        conn.execute("BEGIN IMMEDIATE")
        account = conn.execute("SELECT id FROM accounts WHERE username=?", (username.strip().lower(),)).fetchone()
        if not account:
            raise RuntimeError("Account not found")
        if command == "issue-recovery":
            key = secrets.token_urlsafe(32)
            conn.execute("UPDATE accounts SET recovery_hash=? WHERE id=?", (digest(key), account["id"]))
            conn.commit()
            print(key)
            return
        conn.execute("UPDATE accounts SET disabled_at=? WHERE id=?", (db.now_iso() if command == "disable" else None, account["id"]))
        if command == "disable":
            conn.execute("DELETE FROM account_logins WHERE account_id=?", (account["id"],))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("check")
    sub.add_parser("accounts")
    backup = sub.add_parser("backup")
    backup.add_argument("target", type=Path, nargs="?")
    sub.add_parser("backup-loop")
    restore_cmd = sub.add_parser("restore")
    restore_cmd.add_argument("source", type=Path)
    restore_cmd.add_argument("--replace", action="store_true")
    catalog = sub.add_parser("catalog-snapshot")
    catalog.add_argument("source", type=Path)
    catalog.add_argument("target", type=Path)
    for name in ("enable", "disable", "issue-recovery"):
        account_cmd = sub.add_parser(name)
        account_cmd.add_argument("username")
    args = parser.parse_args()
    directory = Path(os.environ.get("PICKMATE_BACKUP_DIR", "/backups"))
    try:
        if args.command == "backup":
            snapshot(db.APP_DB_PATH, args.target or backup_path(directory))
        elif args.command == "backup-loop":
            backup_loop(directory)
        elif args.command == "restore":
            restore(args.source, directory, replace=args.replace)
        elif args.command == "catalog-snapshot":
            snapshot(args.source, args.target, catalog=True)
        elif args.command == "check":
            with closing(read_only(db.APP_DB_PATH)) as conn:
                validate_app(conn)
                integrity_check(conn)
            with closing(read_only(db.PRODUCT_DB_PATH)) as conn:
                validate_catalog(conn)
                integrity_check(conn)
            print("Application database and catalog are healthy.")
        else:
            manage_account(args.command, getattr(args, "username", None))
    except (RuntimeError, OSError, sqlite3.Error) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()

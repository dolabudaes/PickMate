from sqlite3 import Connection


def install_cart_schema(conn: Connection) -> None:
    columns = {row[1] for row in conn.execute("PRAGMA table_info(cart_items)")}
    if "quantity" not in columns:
        conn.execute(
            "ALTER TABLE cart_items ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1 "
            "CHECK (typeof(quantity) = 'integer' AND quantity BETWEEN 1 AND 99)"
        )

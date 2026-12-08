from __future__ import annotations

from datetime import date
import re
import sqlite3
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit
from uuid import uuid4

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, ValidationError, field_validator, model_validator

from .db import AUTHORIZED_CATEGORY, db, decode_json, encode_json, execute, now_iso, one, product_one, query
from .routers.media import ALLOWED_HOSTS
from .services.events import ensure_session

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
Notes = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]
Url = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]
ProductId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")]
Currency = Annotated[str, StringConstraints(pattern=r"^[A-Z]{3}$")]
MediaPath = re.compile(r"/images/I/[A-Za-z0-9_.,+%=-]+\.(?:jpe?g|png|webp|gif|avif)", re.IGNORECASE)


def local_date(value: Any) -> Any:
    if isinstance(value, date) or value is None:
        return value
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError("Enter a date in YYYY-MM-DD format.")
    return value


LocalDate = Annotated[date, BeforeValidator(local_date)]


def safe_https(url: str):
    if re.search(r"[\s\x00-\x1f\x7f\\]", url):
        raise ValueError("Enter a valid HTTPS link.")
    parsed = urlsplit(url)
    if (
        parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
        or parsed.password is not None or parsed.port not in {None, 443}
    ):
        raise ValueError("Enter a valid HTTPS link.")
    return parsed


class OwnedProductFields(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: Name | None = None
    image_url: Url | None = None
    currency: Currency | None = None
    amount_minor: int | None = Field(default=None, ge=0, le=1_000_000_000_000, strict=True)
    purchased_on: LocalDate | None = None
    merchant: Name | None = None
    order_url: Url | None = None
    product_url: Url | None = None
    return_by: LocalDate | None = None
    warranty_until: LocalDate | None = None
    catalog_product_id: ProductId | None = None
    related_gear: list[Name] = Field(default_factory=list, max_length=12)
    notes: Notes | None = None

    @field_validator("currency", mode="before")
    @classmethod
    def uppercase_currency(cls, value: Any) -> Any:
        return value.strip().upper() if isinstance(value, str) else value

    @field_validator("order_url", "product_url")
    @classmethod
    def require_https(cls, value: str | None) -> str | None:
        if value is not None:
            safe_https(value)
        return value

    @field_validator("image_url")
    @classmethod
    def restrict_image_source(cls, value: str | None) -> str | None:
        if value is None or re.fullmatch(r"/media/product/[A-Za-z0-9][A-Za-z0-9_-]{0,63}", value):
            return value
        parsed = safe_https(value)
        if parsed.hostname not in ALLOWED_HOSTS or parsed.query or parsed.fragment or not MediaPath.fullmatch(parsed.path):
            raise ValueError("Use an Amazon product image or link a PickMate catalog product.")
        return value


class OwnedProductInput(OwnedProductFields):
    name: Name

    @model_validator(mode="after")
    def check_purchase_details(self) -> OwnedProductInput:
        if (self.amount_minor is None) != (self.currency is None):
            raise ValueError("Enter both a purchase price and a currency.")
        if self.image_url and self.image_url.startswith("/") and self.image_url != f"/media/product/{self.catalog_product_id}":
            raise ValueError("The image must match the linked catalog product.")
        return self


class OwnedProductPatch(OwnedProductFields):
    name: Name | None = None

    @field_validator("name")
    @classmethod
    def require_patch_name(cls, value: str | None) -> str:
        if value is None:
            raise ValueError("A product needs a name.")
        return value


class OrderImportProvenance(BaseModel):
    source: Literal["order_email"] = "order_email"
    status: Literal["user_reviewed"] = "user_reviewed"
    reviewed_at: str


class OwnedProduct(OwnedProductInput):
    id: str
    created_at: str
    updated_at: str
    order_import: OrderImportProvenance | None = None


def install_owned_schema(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS owned_products (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        details_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    )""")
    conn.execute("""CREATE INDEX IF NOT EXISTS owned_products_session_updated
        ON owned_products(session_id, updated_at DESC, id)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS owned_product_settings (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        use_owned_products INTEGER NOT NULL CHECK(use_owned_products IN (0, 1))
    )""")


def product_response(row: dict[str, Any] | sqlite3.Row) -> OwnedProduct:
    reviewed_at = row["order_import_reviewed_at"] if "order_import_reviewed_at" in row.keys() else None
    return OwnedProduct(
        **decode_json(row["details_json"], {}), id=row["id"],
        created_at=row["created_at"], updated_at=row["updated_at"],
        order_import=OrderImportProvenance(reviewed_at=reviewed_at) if reviewed_at else None,
    )


def list_owned_products(session_id: str) -> list[OwnedProduct]:
    return [product_response(row) for row in query(
        "SELECT * FROM owned_products WHERE session_id=? ORDER BY updated_at DESC, id", (session_id,),
    )]


def get_owned_product(session_id: str, asset_id: str) -> OwnedProduct | None:
    row = one("SELECT * FROM owned_products WHERE id=? AND session_id=?", (asset_id, session_id))
    return product_response(row) if row else None


def validate_catalog_id(catalog_product_id: str | None) -> None:
    if catalog_product_id and not product_one(
        "SELECT 1 FROM products WHERE product_id=? AND main_category=?", (catalog_product_id, AUTHORIZED_CATEGORY),
    ):
        raise ValueError("PickMate could not find that catalog product.")


def create_owned_product(session_id: str, product: OwnedProductInput) -> OwnedProduct:
    validate_catalog_id(product.catalog_product_id)
    ensure_session(session_id)
    with db() as conn:
        return insert_owned_product(conn, session_id, product)


def insert_owned_product(conn: sqlite3.Connection, session_id: str, product: OwnedProductInput) -> OwnedProduct:
    asset_id, now = f"asset-{uuid4().hex}", now_iso()
    conn.execute(
        "INSERT INTO owned_products(id, session_id, details_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        (asset_id, session_id, product.model_dump_json(), now, now),
    )
    return OwnedProduct(**product.model_dump(), id=asset_id, created_at=now, updated_at=now)


def update_owned_product(session_id: str, asset_id: str, patch: OwnedProductPatch) -> OwnedProduct | None:
    changes = patch.model_dump(exclude_unset=True)
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM owned_products WHERE id=? AND session_id=?", (asset_id, session_id)).fetchone()
        if not row:
            return None
        if not changes:
            return product_response(row)
        if "catalog_product_id" in changes:
            validate_catalog_id(changes["catalog_product_id"])
        details = decode_json(row["details_json"], {})
        try:
            product = OwnedProductInput.model_validate({**details, **changes})
        except ValidationError as error:
            raise ValueError(str(error.errors()[0].get("ctx", {}).get("error", "Check the product details."))) from error
        now = now_iso()
        details_json = product.model_dump_json()
        conn.execute(
            "UPDATE owned_products SET details_json=?, updated_at=? WHERE id=? AND session_id=?",
            (details_json, now, asset_id, session_id),
        )
        return product_response({**dict(row), "details_json": details_json, "updated_at": now})


def delete_owned_product(session_id: str, asset_id: str) -> bool:
    return execute("DELETE FROM owned_products WHERE id=? AND session_id=?", (asset_id, session_id)).rowcount > 0


def use_owned_products(session_id: str) -> bool:
    settings = one("SELECT use_owned_products FROM owned_product_settings WHERE session_id=?", (session_id,))
    return bool(settings and settings["use_owned_products"])


def set_use_owned_products(session_id: str, enabled: bool) -> None:
    ensure_session(session_id)
    execute("""INSERT INTO owned_product_settings(session_id, use_owned_products) VALUES (?, ?)
        ON CONFLICT(session_id) DO UPDATE SET use_owned_products=excluded.use_owned_products""", (session_id, enabled))


def owned_context(session_id: str) -> list[dict[str, Any]]:
    rows = query("""SELECT asset.details_json FROM owned_products AS asset
        JOIN owned_product_settings AS settings ON settings.session_id=asset.session_id
        WHERE asset.session_id=? AND settings.use_owned_products=1
        ORDER BY asset.updated_at DESC, asset.id LIMIT 20""", (session_id,))
    fields = ("name", "model", "catalog_product_id", "related_gear")
    return [
        {key: details[key] for key in fields if details.get(key)}
        for row in rows if (details := decode_json(row["details_json"], {}))
    ]

from __future__ import annotations

import codecs
from datetime import date
from decimal import Decimal
from email import policy
from email.errors import MessageError
from email.message import EmailMessage
from email.parser import BytesParser
from html.parser import HTMLParser
import hmac
import re
import sqlite3
from time import time
import unicodedata
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field

from .accounts import Account
from .db import db
from .owned_products import (
    Currency, LocalDate, Name, OrderImportProvenance, OwnedProduct, OwnedProductInput,
    insert_owned_product, product_response,
)

MAX_EMAIL_BYTES = 1024 * 1024
MAX_CONFIRM_BYTES = 8192
MAX_MIME_PARTS = 64
REVIEW_SECONDS = 3600
MAIL_HEADER = re.compile(rb"^(?:from|to|subject|message-id|mime-version|content-type):", re.I | re.M)
PARAGRAPH_BREAK = re.compile(rb"\r?\n\r?\n")
PRIVATE_NAME = re.compile(r"(?:https?://|\S+@\S+|\ufffd)", re.I)
TEXT_ENCODINGS = {"ascii", "utf-8", "utf-8-sig", "utf-16", "utf-16-le", "utf-16-be", "gb18030", "gbk", "big5", "shift_jis", "euc_kr"}
FIELDS = {
    "name": "product(?: name)?|item(?: name| ordered)?|ordered item",
    "model": "model(?: number)?",
    "merchant": "store|merchant|seller|retailer",
    "purchased_on": "order date|order placed(?: on)?|date ordered|purchase date|purchased on",
    "return_by": "return by|return deadline|return window ends(?: on)?",
    "warranty_until": "warranty expires(?: on)?|warranty (?:expiration|expiry) date|warranty until",
    "price": "unit price|item price|product price|price per item",
}
FIELD_LABEL = re.compile("|".join(f"(?P<{field}>{labels})" for field, labels in FIELDS.items()), re.I)
FIELD_SEPARATOR = re.compile(r"[:\t]")
CURRENCY_OFFSETS = {
    "AUD": 2, "BRL": 2, "CAD": 2, "CHF": 2, "CNY": 2, "EUR": 2, "GBP": 2, "HKD": 2,
    "INR": 2, "JPY": 0, "KRW": 0, "MXN": 2, "NZD": 2, "SGD": 2, "TWD": 2, "USD": 2,
}
EXPLICIT_CURRENCIES = {"US$": "USD", "CA$": "CAD", "AU$": "AUD", "€": "EUR", "£": "GBP"}
PRICE_NUMBER = r"(?:[0-9]{1,12}|[0-9]{1,3}(?:,[0-9]{3}){1,3})(?:\.[0-9]{1,3})?"
PRICE_LINE = re.compile(
    rf"(?:(?P<prefix>[A-Z]{{3}}|US\$|CA\$|AU\$|€|£)\s*(?P<after>{PRICE_NUMBER})"
    rf"|(?P<before>{PRICE_NUMBER})\s*(?P<suffix>[A-Z]{{3}}))", re.I,
)
MONTHS = (
    "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
)
MONTH_NUMBER = {spelling: number for number, month in enumerate(MONTHS, 1) for spelling in {month, month[:3]}}
MONTH_FIRST = re.compile(r"(?P<month>[a-z]+) (?P<day>[0-9]{1,2}),? (?P<year>[0-9]{4})", re.I)
DAY_FIRST = re.compile(r"(?P<day>[0-9]{1,2}) (?P<month>[a-z]+),? (?P<year>[0-9]{4})", re.I)


class ImportEmailError(ValueError):
    pass


class OrderImportUnavailable(ValueError):
    pass


class OrderImportFields(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    model: Name | None = None
    merchant: Name | None = None
    purchased_on: LocalDate | None = None
    return_by: LocalDate | None = None
    warranty_until: LocalDate | None = None
    amount_minor: int | None = Field(default=None, ge=0, le=1_000_000_000_000, strict=True)
    currency: Currency | None = None


class OrderImportProduct(OrderImportFields):
    name: Name


class OrderImportPreview(BaseModel):
    import_id: str
    fields: OrderImportFields
    imported_product: OwnedProduct | None = None


class OrderImportResult(BaseModel):
    product: OwnedProduct
    already_imported: bool
    provenance: OrderImportProvenance


class _EmailText(HTMLParser):
    _hidden = {"blockquote", "head", "script", "style", "svg", "template", "title"}
    _block = {"article", "br", "div", "h1", "h2", "h3", "li", "p", "section", "table", "tr"}

    def __init__(self):
        super().__init__()
        self.chunks: list[str] = []
        self.hidden: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag in self._hidden:
            self.hidden.append(tag)
        if not self.hidden and tag in self._block:
            self.chunks.append("\n")

    def handle_endtag(self, tag):
        if self.hidden:
            if tag == self.hidden[-1]:
                self.hidden.pop()
            return
        if tag in self._block:
            self.chunks.append("\n")
        elif tag in {"td", "th"}:
            self.chunks.append("\t")

    def handle_data(self, data):
        if not self.hidden:
            self.chunks.append(re.sub(r"\s+", " ", data))


def _plain_text(raw_email: bytes) -> str:
    if b"\x00" in raw_email:
        raise ImportEmailError("Choose a readable .eml or text file.")
    raw_email = raw_email.removeprefix(codecs.BOM_UTF8)
    header = PARAGRAPH_BREAK.split(raw_email, maxsplit=1)[0]
    if not MAIL_HEADER.search(header):
        return raw_email.decode("utf-8")

    part_count = 0

    def counted_message(policy):
        nonlocal part_count
        part_count += 1
        if part_count > MAX_MIME_PARTS:
            raise ImportEmailError("This email contains too many MIME parts.")
        return EmailMessage(policy=policy)

    message = BytesParser(_class=counted_message, policy=policy.default).parsebytes(raw_email)
    for mime_subtype in ("plain", "html"):
        body = message.get_body(preferencelist=(mime_subtype,))
        content = body.get_payload(decode=True) if body else None
        if not isinstance(content, bytes) or not content.strip():
            continue
        encoding = codecs.lookup(body.get_content_charset() or "utf-8").name
        if not encoding.startswith(("iso8859-", "cp125")) and encoding not in TEXT_ENCODINGS:
            raise ImportEmailError("This email uses an unsupported text encoding.")
        text = content.decode(encoding, errors="replace")
        if mime_subtype == "plain":
            return text
        html = _EmailText()
        html.feed(text)
        html.close()
        return "".join(html.chunks)
    raise ImportEmailError("This email has no readable text body.")


def _candidate_text(value: str) -> str | None:
    value = " ".join(value.split())
    if 0 < len(value) <= 160 and not PRIVATE_NAME.search(value) and all(
        not unicodedata.category(character).startswith("C") for character in value
    ):
        return value
    return None


def _candidate_date(value: str) -> date | None:
    try:
        if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            return date.fromisoformat(value)
        named = MONTH_FIRST.fullmatch(value) or DAY_FIRST.fullmatch(value)
        if named and (month := MONTH_NUMBER.get(named["month"].lower())):
            return date(int(named["year"]), month, int(named["day"]))
    except ValueError:
        return None
    return None


def _candidate_price(value: str) -> tuple[int, str] | None:
    price = PRICE_LINE.fullmatch(value)
    if price:
        currency = (price["prefix"] or price["suffix"]).upper()
        currency = EXPLICIT_CURRENCIES.get(currency, currency)
        if currency in CURRENCY_OFFSETS:
            amount = Decimal((price["before"] or price["after"]).replace(",", "")) * 10 ** CURRENCY_OFFSETS[currency]
            if amount == int(amount) and amount <= 1_000_000_000_000:
                return int(amount), currency
    return None


def extract_order_fields(raw_email: bytes) -> OrderImportFields:
    try:
        text = _plain_text(raw_email)
    except ImportEmailError:
        raise
    except (ValueError, LookupError, MessageError, RecursionError, IndexError) as error:
        raise ImportEmailError("Choose a readable .eml or text file.") from error
    if not text.strip():
        raise ImportEmailError("This email has no readable text body.")

    values: dict[str, set[str]] = {field: set() for field in FIELDS}
    for line in text.splitlines():
        line = line.strip()
        if line.lower().startswith("-----original message-----") or line == "--":
            break
        if len(line) > 512:
            continue
        parts = FIELD_SEPARATOR.split(line, maxsplit=1)
        if len(parts) != 2:
            continue
        label, detail = (part.strip() for part in parts)
        match = FIELD_LABEL.fullmatch(label)
        if match and match.lastgroup and "\t" not in detail and (value := _candidate_text(detail)):
            values[match.lastgroup].add(value)

    single = {field: next(iter(candidates)) for field, candidates in values.items() if len(candidates) == 1}
    single_item = len(values["name"]) <= 1
    price = _candidate_price(single.get("price", "")) if single_item else None
    return OrderImportFields(
        name=single.get("name"), model=single.get("model") if single_item else None,
        merchant=single.get("merchant"), purchased_on=_candidate_date(single.get("purchased_on", "")),
        return_by=_candidate_date(single.get("return_by", "")) if single_item else None,
        warranty_until=_candidate_date(single.get("warranty_until", "")) if single_item else None,
        amount_minor=price[0] if price else None, currency=price[1] if price else None,
    )


def install_order_import_schema(conn: sqlite3.Connection) -> None:
    if not any(column[1] == "order_import_reviewed_at" for column in conn.execute("PRAGMA table_info(owned_products)")):
        conn.execute("ALTER TABLE owned_products ADD COLUMN order_import_reviewed_at TEXT")
    conn.execute("""CREATE TABLE IF NOT EXISTS order_imports (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL, expires_at INTEGER NOT NULL,
        asset_id TEXT UNIQUE REFERENCES owned_products(id) ON DELETE CASCADE,
        UNIQUE(account_id, fingerprint)
    )""")
    conn.execute("CREATE INDEX IF NOT EXISTS order_imports_expiry ON order_imports(expires_at) WHERE asset_id IS NULL")


def _imported_product(conn: sqlite3.Connection, account: Account, asset_id: str | None) -> OwnedProduct | None:
    if not asset_id:
        return None
    row = conn.execute("SELECT * FROM owned_products WHERE id=? AND session_id=?", (asset_id, account.session_id)).fetchone()
    return product_response(row) if row else None


def preview_order_import(account: Account, raw_email: bytes) -> OrderImportPreview:
    fields = extract_order_fields(raw_email)
    fingerprint = hmac.digest(account.id.encode(), raw_email.replace(b"\r\n", b"\n"), "sha256").hex()
    now = int(time())
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM order_imports WHERE asset_id IS NULL AND expires_at<=?", (now,))
        row = conn.execute("""INSERT INTO order_imports(id,account_id,fingerprint,expires_at) VALUES(?,?,?,?)
            ON CONFLICT(account_id,fingerprint) DO UPDATE SET expires_at=excluded.expires_at
            RETURNING id,asset_id""", (uuid4().hex, account.id, fingerprint, now + REVIEW_SECONDS)).fetchone()
        return OrderImportPreview(
            import_id=row["id"], fields=fields, imported_product=_imported_product(conn, account, row["asset_id"]),
        )


def confirm_order_import(account: Account, import_id: str, product: OwnedProductInput) -> OrderImportResult:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        draft = conn.execute("""SELECT asset_id,expires_at FROM order_imports WHERE id=? AND account_id=?""",
            (import_id, account.id),).fetchone()
        if draft is None or (draft["asset_id"] is None and draft["expires_at"] <= int(time())):
            raise OrderImportUnavailable("This review is no longer available. Open the order email again.")
        existing = _imported_product(conn, account, draft["asset_id"])
        if existing and existing.order_import:
            return OrderImportResult(product=existing, already_imported=True, provenance=existing.order_import)
        if draft["asset_id"] is not None:
            raise OrderImportUnavailable("This review is no longer available. Open the order email again.")
        asset = insert_owned_product(conn, account.session_id, product)
        source = OrderImportProvenance(reviewed_at=asset.created_at)
        conn.execute("UPDATE owned_products SET order_import_reviewed_at=? WHERE id=?", (source.reviewed_at, asset.id))
        conn.execute("UPDATE order_imports SET asset_id=? WHERE id=?", (asset.id, import_id))
        return OrderImportResult(product=asset.model_copy(update={"order_import": source}), already_imported=False, provenance=source)

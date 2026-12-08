from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
from time import monotonic
from typing import Annotated, Literal
from uuid import uuid4

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from .config import production_mode
from .db import db, now_iso
from .owned_products import Name, Url, safe_https
from .services.events import ensure_session

CaseKind = Literal["return_refund", "warranty", "price_adjustment", "shopping_quote"]
CaseStatus = Literal["draft", "contacted", "resolved", "closed"]
Delivery = Literal["manual", "operator"]
DispatchStatus = Literal["sending", "accepted", "rejected", "unknown"]
Reference = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
Details = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]
Revision = Annotated[int, Field(strict=True, ge=1)]
Budget = Annotated[int, Field(strict=True, gt=0, le=1_000_000_000_000)]
CurrencyCode = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=3)]
OPERATOR_OPERATION = "request_information"

# Keep budget precision consistent with the currency choices in the case editor.
CURRENCIES = dict.fromkeys("AUD CAD CHF CNY EUR GBP HKD INR MXN NZD SGD TWD USD".split(), 2)
CURRENCIES.update({"JPY": 0, "KRW": 0})
INTENT: dict[CaseKind, str] = {
    "return_refund": "Please tell me whether this order qualifies for a return or refund and what steps and deadlines apply.",
    "warranty": "Please tell me what warranty coverage applies to this product and how to start a claim.",
    "price_adjustment": "Please review whether this order qualifies for a price adjustment and tell me what evidence you need.",
    "shopping_quote": "Please confirm availability and provide a quote including shipping and taxes. This is a request for information only.",
}
STATUS_TRANSITIONS = {
    "draft": {"contacted", "closed"},
    "contacted": {"resolved", "closed"},
    "resolved": {"closed"},
    "closed": set(),
}


class MerchantCaseInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: CaseKind
    merchant: Name
    product_name: Name
    product_identifier: Name | None = None
    order_reference: Reference | None = None
    details: Details | None = None
    budget_minor: Budget | None = None
    currency: CurrencyCode | None = None
    handoff_url: Url | None = None
    asset_id: Reference | None = None

    @field_validator("merchant", "product_name", "product_identifier", "order_reference")
    @classmethod
    def single_line(cls, value: str | None) -> str | None:
        if value and re.search(r"[\x00-\x1f\x7f]", value):
            raise ValueError("Use a single line for names and references.")
        return value

    @field_validator("currency")
    @classmethod
    def supported_currency(cls, value: str | None) -> str | None:
        if value is None:
            return None
        code = value.strip().upper()
        if code not in CURRENCIES:
            raise ValueError("Choose a supported budget currency.")
        return code

    @field_validator("handoff_url")
    @classmethod
    def https_for_manual_handoff(cls, value: str | None) -> str | None:
        if not value:
            return None
        safe_https(value)
        return value

    @model_validator(mode="after")
    def check_scope(self) -> MerchantCaseInput:
        if self.kind == "shopping_quote":
            if not self.product_identifier or not self.budget_minor or not self.currency:
                raise ValueError("A quote needs an exact product identifier, a budget, and a currency.")
            if self.order_reference or self.asset_id:
                raise ValueError("A shopping quote is for a prospective purchase.")
        elif self.budget_minor is not None or self.currency is not None:
            raise ValueError("A budget applies only to shopping quotes.")
        return self


class MerchantCaseUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: Revision
    scope: MerchantCaseInput


class MerchantCaseAuthorizationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: Revision
    preview_token: Annotated[str, StringConstraints(pattern=r"^[a-f0-9]{64}$")]


class MerchantCaseStatusInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: Revision
    status: Literal["contacted", "resolved", "closed"]
    reference: Reference | None = None
    note: Details | None = None


class Authorization(BaseModel):
    delivery: Delivery
    recipient: str | None
    authorized_at: str


class Dispatch(BaseModel):
    status: DispatchStatus
    request_id: str
    reference: str | None = None
    started_at: str
    finished_at: str | None = None


class CaseEvent(BaseModel):
    action: Literal[
        "created", "edited", "authorized", "revoked", "recorded", "dispatch_started", "dispatch_finished",
    ]
    source: Literal["user", "pickmate", "operator"]
    at: str
    status: CaseStatus | DispatchStatus | None = None
    reference: str | None = None
    note: str | None = None


class MerchantCase(MerchantCaseInput):
    id: str
    revision: int
    status: CaseStatus
    authorization: Authorization | None
    dispatch: Dispatch | None
    created_at: str
    updated_at: str


class MerchantCaseDetail(MerchantCase):
    history: list[CaseEvent]


class MerchantCasePreview(BaseModel):
    case_id: str
    revision: int
    delivery: Delivery
    recipient: str | None
    message: str
    preview_token: str
    manual_preview_token: str | None = None


@dataclass(frozen=True)
class Operator:
    url: str
    recipient: str
    token: str


def configured_operator(merchant: str) -> Operator | None:
    if not production_mode():
        return None
    prefix = "PICKMATE_MERCHANT_CASE_OPERATOR_"
    merchants = {item.strip().casefold() for item in os.getenv(prefix + "MERCHANTS", "").split(",")}
    url = os.getenv(prefix + "URL", "").strip()
    token = os.getenv(prefix + "TOKEN", "").strip()
    if merchant.casefold() not in merchants or not url or not re.fullmatch(r"[!-~]+", token):
        return None
    try:
        destination = safe_https(url)
    except ValueError:
        return None
    if not destination.hostname or destination.query or destination.fragment:
        return None
    return Operator(url, destination.hostname, token)


def install_merchant_cases_schema(conn: sqlite3.Connection) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS merchant_cases (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        scope_json TEXT NOT NULL,
        preview_key TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'draft',
        authorization_json TEXT,
        approved_destination TEXT,
        dispatch_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""")
    conn.execute("""CREATE INDEX IF NOT EXISTS merchant_cases_session_updated
        ON merchant_cases(session_id, updated_at DESC, id)""")
    conn.execute("""CREATE TABLE IF NOT EXISTS merchant_case_history (
        sequence INTEGER PRIMARY KEY,
        case_id TEXT NOT NULL REFERENCES merchant_cases(id) ON DELETE CASCADE,
        event_json TEXT NOT NULL
    )""")
    conn.execute("""CREATE INDEX IF NOT EXISTS merchant_case_history_case
        ON merchant_case_history(case_id, sequence)""")


def _load(conn: sqlite3.Connection, session_id: str, case_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM merchant_cases WHERE session_id=? AND id=?", (session_id, case_id)).fetchone()
    if row is None:
        raise HTTPException(404, "Merchant case not found.")
    return row


def _check_revision(row: sqlite3.Row, revision: int) -> None:
    if row["revision"] != revision:
        raise HTTPException(409, "This case changed. Open it again to review the current details.")


def _check_asset(conn: sqlite3.Connection, session_id: str, asset_id: str | None) -> None:
    if asset_id and not conn.execute(
        "SELECT 1 FROM owned_products WHERE session_id=? AND id=?", (session_id, asset_id),
    ).fetchone():
        raise HTTPException(404, "Product not found in My Stuff.")


def _append(conn: sqlite3.Connection, case_id: str, event: CaseEvent) -> None:
    conn.execute("INSERT INTO merchant_case_history(case_id, event_json) VALUES (?, ?)", (case_id, event.model_dump_json()))


def _case(row: sqlite3.Row) -> MerchantCase:
    dispatch = Dispatch.model_validate_json(row["dispatch_json"]) if row["dispatch_json"] else None
    if dispatch and dispatch.status == "sending":
        stale_at = datetime.fromisoformat(dispatch.started_at) + timedelta(minutes=2)
        if datetime.now(timezone.utc) >= stale_at:
            dispatch = dispatch.model_copy(update={"status": "unknown"})
    return MerchantCase(
        **json.loads(row["scope_json"]), id=row["id"], revision=row["revision"], status=row["status"],
        authorization=Authorization.model_validate_json(row["authorization_json"]) if row["authorization_json"] else None,
        dispatch=dispatch, created_at=row["created_at"], updated_at=row["updated_at"],
    )


def _detail(conn: sqlite3.Connection, row: sqlite3.Row) -> MerchantCaseDetail:
    history = conn.execute(
        "SELECT event_json FROM merchant_case_history WHERE case_id=? ORDER BY sequence", (row["id"],),
    ).fetchall()
    return MerchantCaseDetail(
        **_case(row).model_dump(), history=[CaseEvent.model_validate_json(event["event_json"]) for event in history],
    )


def _bump(conn: sqlite3.Connection, case_id: str, statement: str, values: tuple, event: CaseEvent) -> None:
    conn.execute(
        f"UPDATE merchant_cases SET {statement}, revision=revision+1, updated_at=? WHERE id=?",
        (*values, event.at, case_id),
    )
    _append(conn, case_id, event)


def list_cases(session_id: str) -> list[MerchantCase]:
    with db() as conn:
        return [_case(row) for row in conn.execute(
            "SELECT * FROM merchant_cases WHERE session_id=? ORDER BY updated_at DESC, id", (session_id,),
        )]


def get_case(session_id: str, case_id: str) -> MerchantCaseDetail:
    with db() as conn:
        conn.execute("BEGIN")
        return _detail(conn, _load(conn, session_id, case_id))


def create_case(session_id: str, scope: MerchantCaseInput) -> MerchantCaseDetail:
    ensure_session(session_id)
    case_id = f"case-{uuid4().hex}"
    now = now_iso()
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        _check_asset(conn, session_id, scope.asset_id)
        conn.execute(
            """INSERT INTO merchant_cases(id, session_id, scope_json, preview_key, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (case_id, session_id, scope.model_dump_json(), secrets.token_hex(32), now, now),
        )
        _append(conn, case_id, CaseEvent(action="created", source="user", at=now))
        return _detail(conn, _load(conn, session_id, case_id))


def update_case(session_id: str, case_id: str, changes: MerchantCaseUpdate) -> MerchantCaseDetail:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = _load(conn, session_id, case_id)
        _check_revision(row, changes.revision)
        if row["dispatch_json"] or row["status"] != "draft":
            raise HTTPException(409, "The original scope is kept with this case's history.")
        if row["authorization_json"]:
            raise HTTPException(409, "Revoke the authorization before editing the case details.")
        # A case retains its historical product reference if the inventory entry was removed.
        if changes.scope.asset_id != json.loads(row["scope_json"]).get("asset_id"):
            _check_asset(conn, session_id, changes.scope.asset_id)
        _bump(conn, case_id, "scope_json=?", (changes.scope.model_dump_json(),), CaseEvent(
            action="edited", source="user", at=now_iso(),
        ))
        return _detail(conn, _load(conn, session_id, case_id))


def _preview_token(row: sqlite3.Row, message: str, operator: Operator | None) -> str:
    destination = [operator.url, OPERATOR_OPERATION] if operator else None
    approved_data = json.dumps([row["id"], row["revision"], row["scope_json"], message, destination])
    return hmac.new(bytes.fromhex(row["preview_key"]), approved_data.encode(), hashlib.sha256).hexdigest()


def _preview(row: sqlite3.Row, scope: MerchantCaseInput, operator: Operator | None) -> MerchantCasePreview:
    delivery = "operator" if operator else "manual"
    lines = [f"Hello {scope.merchant},", "", INTENT[scope.kind], "", f"Product: {scope.product_name}"]
    if scope.product_identifier:
        lines.append(f"Product identifier: {scope.product_identifier}")
    if scope.order_reference:
        lines.append(f"Order reference: {scope.order_reference}")
    if scope.budget_minor is not None and scope.currency:
        precision = CURRENCIES[scope.currency]
        amount = scope.budget_minor / 10 ** precision
        lines.append(f"Maximum total budget: {amount:.{precision}f} {scope.currency}")
    if scope.details:
        lines.extend(["", scope.details])
    message = "\n".join(lines)
    return MerchantCasePreview(
        case_id=row["id"], revision=row["revision"], delivery=delivery,
        recipient=operator.recipient if operator else None, message=message,
        preview_token=_preview_token(row, message, operator),
        manual_preview_token=_preview_token(row, message, None) if operator and scope.kind == "shopping_quote" else None,
    )


def preview_case(session_id: str, case_id: str) -> MerchantCasePreview:
    with db() as conn:
        row = _load(conn, session_id, case_id)
        scope = MerchantCaseInput.model_validate_json(row["scope_json"])
        return _preview(row, scope, configured_operator(scope.merchant))


def authorize_case(session_id: str, case_id: str, input: MerchantCaseAuthorizationInput) -> MerchantCaseDetail:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = _load(conn, session_id, case_id)
        _check_revision(row, input.revision)
        if row["status"] != "draft" or row["dispatch_json"] or row["authorization_json"]:
            raise HTTPException(409, "This case no longer accepts a new authorization.")
        scope = MerchantCaseInput.model_validate_json(row["scope_json"])
        operator = configured_operator(scope.merchant)
        preview = _preview(row, scope, operator)
        if preview.manual_preview_token and hmac.compare_digest(preview.manual_preview_token, input.preview_token):
            operator = None
        elif not hmac.compare_digest(preview.preview_token, input.preview_token):
            raise HTTPException(409, "Preview the current delivery and scope before authorizing this case.")
        consent = Authorization(
            delivery="operator" if operator else "manual", recipient=operator.recipient if operator else None, authorized_at=now_iso(),
        )
        _bump(conn, case_id, "authorization_json=?, approved_destination=?", (
            consent.model_dump_json(), operator.url if operator else None,
        ), CaseEvent(action="authorized", source="user", at=consent.authorized_at,
                     note=f"Operator intake at {operator.recipient}" if operator else "Manual handoff"))
        return _detail(conn, _load(conn, session_id, case_id))


def revoke_case(session_id: str, case_id: str, revision: int) -> MerchantCaseDetail:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = _load(conn, session_id, case_id)
        if not row["authorization_json"]:
            return _detail(conn, row)
        _check_revision(row, revision)
        dispatch = _case(row).dispatch
        if dispatch and dispatch.status == "sending":
            raise HTTPException(409, "The request is being sent. Check its status before revoking the authorization.")
        _bump(conn, case_id, "authorization_json=NULL, approved_destination=NULL", (), CaseEvent(
            action="revoked", source="user", at=now_iso(),
        ))
        return _detail(conn, _load(conn, session_id, case_id))


def record_status(session_id: str, case_id: str, input: MerchantCaseStatusInput) -> MerchantCaseDetail:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = _load(conn, session_id, case_id)
        _check_revision(row, input.revision)
        if input.status not in STATUS_TRANSITIONS[row["status"]]:
            raise HTTPException(409, "That update does not follow the current case status.")
        dispatch = _case(row).dispatch
        if dispatch and dispatch.status == "sending":
            raise HTTPException(409, "Wait for the current send attempt before recording a merchant update.")
        _bump(conn, case_id, "status=?, authorization_json=NULL, approved_destination=NULL", (input.status,), CaseEvent(
            action="recorded", source="user", at=now_iso(), status=input.status, reference=input.reference, note=input.note,
        ))
        return _detail(conn, _load(conn, session_id, case_id))


def operator_client() -> httpx.Client:
    return httpx.Client(timeout=5, follow_redirects=False, trust_env=False)


def _send(operator: Operator, case: MerchantCase, request_id: str) -> tuple[DispatchStatus, str | None]:
    payload = case.model_dump(exclude_none=True, include={
        "kind", "merchant", "product_name", "product_identifier", "order_reference", "details", "budget_minor", "currency",
    })
    payload.update(case_id=case.id, request_id=request_id, operation=OPERATOR_OPERATION)
    headers = {
        "Authorization": f"Bearer {operator.token}", "Idempotency-Key": request_id,
        "Accept": "application/json", "Accept-Encoding": "identity",
    }
    deadline = monotonic() + 10
    try:
        with operator_client() as client, client.stream("POST", operator.url, json=payload, headers=headers) as response:
            if not response.is_success or response.headers.get("Content-Encoding", "identity").lower() != "identity":
                return "unknown", None
            body = bytearray()
            for chunk in response.iter_bytes():
                if len(body) + len(chunk) > 4096 or monotonic() > deadline:
                    return "unknown", None
                body.extend(chunk)
            result = json.loads(body)
    except (httpx.HTTPError, httpx.InvalidURL, ValueError, RecursionError):
        return "unknown", None
    if not isinstance(result, dict) or result.get("request_id") != request_id:
        return "unknown", None
    status, reference = result.get("status"), result.get("reference")
    if status == "rejected":
        return "rejected", None
    if status != "accepted" or not isinstance(reference, str) or not re.fullmatch(r"[ -~]{1,160}", reference) or not reference.strip():
        return "unknown", None
    return "accepted", reference.strip()


def dispatch_case(session_id: str, case_id: str, revision: int) -> MerchantCaseDetail:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = _load(conn, session_id, case_id)
        if row["dispatch_json"]:
            return _detail(conn, row)
        _check_revision(row, revision)
        case = _case(row)
        if row["status"] != "draft" or case.authorization is None or case.authorization.delivery != "operator":
            raise HTTPException(409, "This case requires a current operator authorization before sending.")
        operator = configured_operator(case.merchant)
        if not operator or operator.url != row["approved_destination"]:
            raise HTTPException(409, "The operator destination changed. Revoke the authorization and review a new preview.")
        attempt = Dispatch(status="sending", request_id=f"case-request-{uuid4().hex}", started_at=now_iso())
        _bump(conn, case_id, "dispatch_json=?", (attempt.model_dump_json(),), CaseEvent(
            action="dispatch_started", source="pickmate", at=attempt.started_at, status="sending",
        ))

    # Commit the unique attempt before contacting the operator. A lost reply cannot start a second request.
    status, reference = _send(operator, case, attempt.request_id)
    now = now_iso()
    final = attempt.model_copy(update={"status": status, "reference": reference, "finished_at": now})
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        _bump(conn, case_id, "dispatch_json=?", (final.model_dump_json(),), CaseEvent(
            action="dispatch_finished", source="pickmate" if status == "unknown" else "operator",
            at=now, status=status, reference=reference,
        ))
        return _detail(conn, _load(conn, session_id, case_id))

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError
from starlette.concurrency import run_in_threadpool

from ..accounts import Account, apply_rate_limit
from ..order_import import (
    MAX_CONFIRM_BYTES, MAX_EMAIL_BYTES, ImportEmailError, OrderImportPreview, OrderImportProduct,
    OrderImportResult, OrderImportUnavailable, confirm_order_import, preview_order_import,
)
from ..owned_products import OwnedProductInput
from .auth import current_account

router = APIRouter(prefix="/agent/order-imports", tags=["order-imports"])
SignedInAccount = Annotated[Account, Depends(current_account)]


class OrderImportConfirmInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    import_id: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]
    product: OrderImportProduct


async def read_bounded(request: Request, limit: int, allowed_types: set[str], limit_message: str) -> bytes:
    content_type = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if content_type not in allowed_types:
        raise HTTPException(415, "This file format is unsupported.")
    if request.headers.get("content-encoding", "identity").lower() != "identity":
        raise HTTPException(415, "Compressed order uploads are unsupported.")
    try:
        content_length = int(request.headers.get("content-length", "0"))
    except ValueError as error:
        raise HTTPException(400, "The request length is invalid.") from error
    if content_length > limit:
        raise HTTPException(413, limit_message)
    result = bytearray()
    async for chunk in request.stream():
        if len(result) + len(chunk) > limit:
            raise HTTPException(413, limit_message)
        result.extend(chunk)
    if not result:
        raise HTTPException(422, "The submitted content is empty.")
    return bytes(result)


@router.post("/preview")
async def preview(request: Request, account: SignedInAccount) -> OrderImportPreview:
    await run_in_threadpool(apply_rate_limit, "order-import-preview", account.id, 30, 3600)
    email = await read_bounded(
        request, MAX_EMAIL_BYTES, {"application/octet-stream", "message/rfc822", "text/plain"},
        "Choose an order email up to 1 MB.",
    )
    try:
        return await run_in_threadpool(preview_order_import, account, email)
    except ImportEmailError as error:
        raise HTTPException(422, str(error)) from error


@router.post("/confirm")
async def confirm(request: Request, account: SignedInAccount) -> OrderImportResult:
    await run_in_threadpool(apply_rate_limit, "order-import-confirm", account.id, 60, 3600)
    raw = await read_bounded(request, MAX_CONFIRM_BYTES, {"application/json"}, "The review details are too large.")
    try:
        body = OrderImportConfirmInput.model_validate_json(raw)
        product = OwnedProductInput.model_validate(body.product.model_dump())
    except ValidationError as error:
        raise HTTPException(422, "Check the reviewed product details.") from error
    try:
        return await run_in_threadpool(confirm_order_import, account, body.import_id, product)
    except OrderImportUnavailable as error:
        raise HTTPException(404, str(error)) from error

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter
from pydantic import BaseModel, Field

from ..services.task_delegation import delegate_shopping

router = APIRouter(prefix="/agent")


class DelegationIn(BaseModel):
    session_id: str
    message: str = Field(min_length=1, max_length=2000)
    product_id: str | None = Field(default=None, max_length=64)
    product_ids: list[Annotated[str, Field(min_length=1, max_length=64)]] | None = Field(default=None, max_length=20)
    conversation_id: str | None = Field(default=None, max_length=100)
    time_zone: str | None = Field(default=None, max_length=100)


@router.post("/delegate")
async def delegate(body: DelegationIn) -> dict:
    return await delegate_shopping(
        body.session_id, body.message, body.product_id, body.conversation_id,
        product_ids=body.product_ids, timezone_name=body.time_zone,
    )

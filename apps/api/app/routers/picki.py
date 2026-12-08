from __future__ import annotations

from fastapi import APIRouter

from ..schemas import HarnessRequest, HarnessResponse, PickiIn
from ..services.shopping_loop import agent_harness as harness

router = APIRouter()
@router.post("/picki/recommend")
async def recommend(body: PickiIn) -> HarnessResponse:
    return await harness.run_legacy(HarnessRequest(**body.model_dump(), action="recommend"))


@router.post("/picki/update")
async def update(body: PickiIn) -> HarnessResponse:
    return await harness.run_legacy(HarnessRequest(**body.model_dump(), action="preference_update"))


@router.post("/picki/compare")
async def compare(body: PickiIn) -> HarnessResponse:
    return await harness.run_legacy(HarnessRequest(**body.model_dump(), action="compare"))


@router.post("/picki/decide")
async def decide(body: PickiIn) -> HarnessResponse:
    return await harness.run_legacy(HarnessRequest(**body.model_dump(), action="decide"))


@router.post("/picki/price-check")
async def price_check(body: PickiIn) -> HarnessResponse:
    return await harness.run_legacy(HarnessRequest(**body.model_dump(), action="price_check"))


@router.post("/picki/product-question")
async def product_question(body: PickiIn) -> HarnessResponse:
    return await harness.run_legacy(HarnessRequest(**body.model_dump(), action="product_question"))

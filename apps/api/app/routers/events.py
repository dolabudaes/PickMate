from __future__ import annotations

from fastapi import APIRouter, Query

from ..schemas import EventIn
from ..services.events import recently_viewed_products, record_event

router = APIRouter()


@router.post("/events")
def events(body: EventIn) -> dict:
    return record_event(body.session_id, body.name, body.product_id, body.metadata)


@router.get("/events/recently-viewed")
def recently_viewed(session_id: str = Query(...), limit: int = Query(12, ge=1, le=48)) -> list[dict]:
    return recently_viewed_products(session_id, limit)

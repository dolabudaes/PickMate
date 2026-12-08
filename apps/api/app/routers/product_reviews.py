from contextlib import closing
from typing import Literal

from fastapi import APIRouter, HTTPException, Query

from ..db import AUTHORIZED_CATEGORY, product_db
from ..services.products import timestamp_to_iso

router = APIRouter()

REVIEW_FIELDS = "review_id, title, text, rating, verified_purchase, helpful_vote, timestamp"


def serialize_review(row):
    return {
        "id": str(row["review_id"]),
        "title": row["title"],
        "text": row["text"],
        "rating": row["rating"],
        "verified_purchase": bool(row["verified_purchase"]),
        "helpful_count": row["helpful_vote"],
        "created_at": timestamp_to_iso(row["timestamp"]),
    }


@router.get("/products/{product_id}/reviews")
def product_reviews(
    product_id: str,
    stars: int | None = Query(default=None, ge=1, le=5),
    sort: Literal["newest", "oldest", "helpful"] = "newest",
    limit: int = Query(default=6, ge=1, le=24),
    offset: int = Query(default=0, ge=0, le=2147483647),
) -> dict:
    orders = {
        "newest": "timestamp DESC NULLS LAST, review_id DESC",
        "oldest": "timestamp ASC NULLS LAST, review_id ASC",
        "helpful": "helpful_vote DESC, timestamp DESC NULLS LAST, review_id DESC",
    }
    with closing(product_db()) as conn:
        listing = conn.execute(
            "SELECT average_rating, rating_number FROM products WHERE product_id=? AND main_category=?",
            (product_id, AUTHORIZED_CATEGORY),
        ).fetchone()
        if listing is None:
            raise HTTPException(404, "Product not found in the Home Audio & Theater catalog")

        rows = []
        evidence: dict[str, list] = {"positive": [], "critical": []}
        counts = {star: 0 for star in range(1, 6)}
        archived_count = 0
        has_archive = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='reviews'"
        ).fetchone()
        if has_archive:
            for rating, count in conn.execute(
                "SELECT rating, COUNT(*) FROM reviews WHERE product_id=? GROUP BY rating", (product_id,),
            ):
                archived_count += count
                if rating in counts:
                    counts[rating] = count
            filters = "product_id=?" if stars is None else "product_id=? AND rating=?"
            args = (product_id,) if stars is None else (product_id, stars)
            rows = conn.execute(
                f"SELECT {REVIEW_FIELDS} "
                f"FROM reviews WHERE {filters} ORDER BY {orders[sort]} LIMIT ? OFFSET ?",
                (*args, limit, offset),
            ).fetchall()
            for label, bounds in (("positive", (4, 5)), ("critical", (1, 2))):
                evidence[label] = conn.execute(
                    f"SELECT {REVIEW_FIELDS} FROM reviews "
                    "WHERE product_id=? AND rating BETWEEN ? AND ? AND LENGTH(TRIM(text)) >= 32 "
                    "ORDER BY helpful_vote DESC NULLS LAST, verified_purchase DESC, timestamp DESC NULLS LAST, review_id DESC LIMIT 2",
                    (product_id, *bounds),
                ).fetchall()

    return {
        "items": [serialize_review(row) for row in rows],
        "evidence": {label: [serialize_review(row) for row in group] for label, group in evidence.items()},
        "stars": counts,
        "archived_count": archived_count,
        "rating_count": listing["rating_number"],
        "average_rating": listing["average_rating"],
        "offset": offset,
        "limit": limit,
        "total": archived_count if stars is None else counts[stars],
    }

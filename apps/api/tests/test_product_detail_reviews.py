from fastapi.testclient import TestClient

from app.db import product_query
from app.main import create_app


def test_archived_reviews_match_catalog_rows_across_pages():
    product_id = "B000001OM5"
    source = product_query(
        "SELECT review_id, title, text, rating FROM reviews WHERE product_id=? "
        "ORDER BY timestamp DESC, review_id DESC",
        (product_id,),
    )
    with TestClient(create_app()) as browser:
        rows = []
        for offset in range(0, len(source), 6):
            result = browser.get(f"/products/{product_id}/reviews", params={"offset": offset})
            assert result.status_code == 200
            page = result.json()
            assert page["archived_count"] == page["total"] == len(source)
            assert page["rating_count"] == 12721
            assert page["offset"] == offset
            assert sum(page["stars"].values()) == len(source)
            rows.extend(page["items"])

        assert len(rows) == len(source)
        for item, row in zip(rows, source, strict=True):
            assert item["id"] == str(row["review_id"])
            assert (item["title"], item["text"], item["rating"]) == (row["title"], row["text"], row["rating"])

        assert browser.get(f"/products/{product_id}/reviews", params={"offset": len(source)}).json()["items"] == []


def test_archived_review_filter_and_order():
    product_id = "B000001OM5"
    source = product_query(
        "SELECT review_id FROM reviews WHERE product_id=? AND rating=5 ORDER BY timestamp ASC, review_id ASC",
        (product_id,),
    )
    with TestClient(create_app()) as browser:
        path = f"/products/{product_id}/reviews"
        filtered = browser.get(path, params={"stars": 5, "sort": "oldest", "limit": 20}).json()
        assert [item["id"] for item in filtered["items"]] == [str(row["review_id"]) for row in source]
        assert filtered["total"] == filtered["stars"]["5"] == len(source)
        assert filtered["archived_count"] == 20
        assert browser.get(path, params={"stars": 6}).status_code == 422
        assert browser.get(path, params={"sort": "unknown"}).status_code == 422
        assert browser.get("/products/unknown-id/reviews").status_code == 404


def test_review_evidence_uses_real_high_and_low_rated_text_independent_of_filters():
    product_id = "B000001OM5"
    reviews = {
        str(row["review_id"]): row for row in product_query(
            "SELECT review_id, rating, title, text FROM reviews WHERE product_id=?", (product_id,),
        )
    }
    with TestClient(create_app()) as browser:
        path = f"/products/{product_id}/reviews"
        evidence = browser.get(path).json()["evidence"]
        assert browser.get(path, params={"stars": 5, "offset": 6}).json()["evidence"] == evidence
        assert len(evidence["positive"]) == len(evidence["critical"]) == 2
        for kind, items in evidence.items():
            for item in items:
                reference = reviews[item["id"]]
                assert (item["title"], item["text"]) == (reference["title"], reference["text"])
                assert item["rating"] == reference["rating"]
                assert item["rating"] >= 4 if kind == "positive" else item["rating"] <= 2


def test_catalog_media_reports_unavailable_without_synthetic_photo(monkeypatch):
    from fastapi import HTTPException

    from app.routers import media

    async def missing(_url):
        raise HTTPException(404)

    monkeypatch.setattr(media, "fetch_remote_image", missing)
    with TestClient(create_app()) as browser:
        assert browser.get("/media/product/B000001OM5").status_code == 404
        assert browser.get("/media/catalog/B000001OM5").status_code == 404

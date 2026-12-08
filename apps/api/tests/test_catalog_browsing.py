from fastapi.testclient import TestClient

from app.main import create_app


def test_catalog_filters_use_listing_categories_and_specifications():
    with TestClient(create_app()) as browser:
        filters = {
            "category": "Cable", "brand": "Amazon Basics",
            "spec_key": "Connector Type", "spec_value": "Optical",
            "min_price": 1, "max_price": 30, "sort": "price_low", "limit": 1,
        }
        response = browser.get("/products", params=filters)
        assert response.status_code == 200
        page = response.json()
        assert page["total"] > 0 and page["count"] == 1
        item = page["items"][0]
        assert item["brand"] == "Amazon Basics"
        assert 1 <= item["currentPrice"] <= 30
        assert "optical" in item["sourceFields"]["details"]["Connector Type"].lower()

        beyond = browser.get("/products", params={**filters, "offset": page["total"]}).json()
        assert beyond["items"] == []
        assert beyond["total"] == page["total"]

        unsupported = browser.get("/products", params={"category": "Running shoes"}).json()
        assert unsupported["items"] == []
        assert unsupported["total"] == 0


def test_search_matches_specification_text_and_rejects_unmatched_terms():
    with TestClient(create_app()) as browser:
        page = browser.get("/products", params={"q": "fiber optic", "category": "Cable"}).json()
        assert page["items"]
        for item in page["items"]:
            source = item["sourceFields"]
            searchable = " ".join((
                source["title"], source["store"], source["brand"], *source["features"],
                *source["description"], str(source["details"]),
            )).lower()
            assert "fiber" in searchable and "optic" in searchable
        item_id = page["items"][0]["id"]
        direct = browser.get("/products", params={"q": item_id}).json()
        assert [item["id"] for item in direct["items"]] == [item_id]
        empty = browser.get("/products", params={"q": "speaker zznosuchproduct"}).json()
        assert empty["items"] == []


def test_taxonomy_filters_exact_source_paths_and_lists_unclassified_products():
    with TestClient(create_app()) as browser:
        catalog = browser.get("/catalog").raise_for_status().json()
        taxonomy = catalog["taxonomy"]
        assert len(taxonomy) == 142
        assert len({entry["value"] for entry in taxonomy}) == len(taxonomy)
        assert sum(entry["count"] for entry in taxonomy) == catalog["product_count"] == 1000

        path = ["Electronics", "Home Audio", "Speakers", "Subwoofers"]
        subwoofers = next(entry for entry in taxonomy if entry["path"] == path)
        assert subwoofers["label"] == "Subwoofers"
        page = browser.get("/products", params={"category": subwoofers["value"]}).raise_for_status().json()
        assert page["total"] == subwoofers["count"] == 18
        assert all(item["sourceFields"]["categories"] == path for item in page["items"])
        assert browser.get("/products", params={"category": "Subwoofers"}).json()["total"] == 19

        unclassified = next(entry for entry in taxonomy if not entry["path"])
        items = browser.get("/products", params={"category": unclassified["value"]}).raise_for_status().json()
        assert items["total"] == unclassified["count"] == 11
        assert all(not item["sourceFields"]["categories"] for item in items["items"])


def test_rating_threshold_can_sort_by_catalog_rating_count():
    with TestClient(create_app()) as browser:
        params = {"min_rating": 4.8, "sort": "rating_count", "limit": 2}
        first = browser.get("/products", params=params).raise_for_status().json()
        assert first["total"] == 52
        assert [item["id"] for item in first["items"]] == ["B09MMWM2Y8", "B0BB6Y5N3M"]
        assert all(item["rating"] >= 4.8 for item in first["items"])
        second = browser.get("/products", params={**params, "offset": 2}).raise_for_status().json()
        assert [item["id"] for item in second["items"]] == ["B07TRQ9JSH", "B08LZKCGQ6"]
        assert browser.get("/products", params={"min_rating": 5.2}).status_code == 422


def test_brand_and_specification_facets_include_long_tail_source_values():
    with TestClient(create_app()) as browser:
        catalog = browser.get("/catalog").raise_for_status().json()
        assert "Zebra Pen" in catalog["brands"]
        assert "Country of Origin" in catalog["specification_keys"]
        page = browser.get("/products", params={"brand": "zebra pen"}).raise_for_status().json()
        assert page["total"] == 1
        assert page["items"][0]["brand"] == "Zebra Pen"
        specs = browser.get("/products", params={"spec_key": "Country of Origin", "limit": 1}).raise_for_status().json()
        assert specs["total"] == 426
        assert specs["items"][0]["sourceFields"]["details"]["Country of Origin"]


def test_listing_store_does_not_fill_in_missing_catalog_brand():
    with TestClient(create_app()) as browser:
        product = browser.get("/products/B000001OM5").raise_for_status().json()
        assert product["brand"] == product["sourceFields"]["brand"] == ""
        assert product["sellerType"] == product["sourceFields"]["store"] == "Maxell"


def test_gallery_serves_exact_listing_photo_and_rejects_missing_indices(monkeypatch, tmp_path):
    from fastapi.responses import Response

    from app import db
    from app.routers import media

    fetches = []

    async def listing_photo(url):
        fetches.append(url)
        return Response(url, media_type="image/jpeg")

    monkeypatch.setattr(media, "fetch_remote_image", listing_photo)
    monkeypatch.setattr(db, "APP_DB_PATH", tmp_path / "production.sqlite3")
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("PICKMATE_PUBLIC_ORIGIN", "https://pickmate.test")
    with TestClient(create_app(), base_url="https://pickmate.test") as browser:
        product = browser.get("/products", params={"q": "Amazon Basics Optical", "limit": 1}).json()["items"][0]
        assert len(product["imageUrls"]) > 1
        paths = [f"/media/product/{product['id']}/image/{index}" for index in range(2)]
        for index, path in enumerate(paths):
            response = browser.get(path)
            assert response.status_code == 200
            assert response.headers["content-type"] == "image/jpeg"
            assert response.text == product["imageUrls"][index]
        assert browser.get(paths[0]).text == product["imageUrls"][0]
        assert fetches == product["imageUrls"][:2]
        tile = browser.get(paths[0], params={"size": "tile"})
        assert tile.status_code == 200
        assert "._AC_SL500_." in tile.text
        assert tile.text.startswith(product["imageUrls"][0].split("._")[0])
        assert browser.get(paths[0]).text == product["imageUrls"][0]
        assert browser.get(paths[0], params={"size": "original"}).status_code == 422
        assert browser.get(f"/media/product/{product['id']}/image/1000").status_code == 404
        assert browser.get("/media/product/unknown-id/image/0").status_code == 404
        assert browser.get("/media", params={"url": product["imageUrls"][0]}).status_code == 404

import logging
from datetime import datetime, timezone

import httpx
import pytest

from app import offer_provider


ASIN = "B0BGNG1294"
KEEPA_EPOCH = 21564000
TASK = {"kind": "price_tracking", "product_id": ASIN, "currency": "USD"}


def seen_minute():
    return int(datetime.now(timezone.utc).timestamp() // 60) - KEEPA_EPOCH - 5


def offer(minute, **fields):
    return {
        "lastSeen": minute,
        "sellerId": "A1B2C3D4E5F6G7",
        "isAmazon": True,
        "isShippable": True,
        "isPreorder": False,
        "isMAP": False,
        "condition": 1,
        "offerCSV": [minute - 10, 5999, 299, minute - 1, 4099, 0],
        **fields,
    }


@pytest.fixture
def keepa(monkeypatch):
    monkeypatch.delenv("PICKMATE_OFFERS_API_URL", raising=False)
    monkeypatch.delenv("PICKMATE_OFFERS_ADDITIONAL_SOURCES", raising=False)
    monkeypatch.setenv("PICKMATE_KEEPA_API_KEY", "isolated-key")

    def set_transport(data, status=200):
        requests = []

        def respond(request):
            requests.append(request)
            return httpx.Response(status, json=data)

        client = httpx.Client(transport=httpx.MockTransport(respond))
        monkeypatch.setattr(offer_provider.httpx, "stream", client.stream)
        return requests

    return set_transport


def product(offers, indexes, **fields):
    return {"products": [{
        "asin": ASIN, "domainId": 1, "offersSuccessful": True,
        "offers": offers, "liveOffersOrder": indexes, **fields,
    }]}


def test_keepa_product_and_live_offer_contract(keepa):
    minute = seen_minute()
    requests = keepa(product([
        offer(minute - 48 * 60),
        offer(minute, sellerId="A1ACTIVE"),
        offer(minute, sellerId="A1USED", condition=2),
        offer(minute, sellerId="A1MAP", isMAP=True),
        offer(minute, sellerId="A1INACTIVE"),
    ], [0, 1, 2, 3]))
    quotes = offer_provider.fetch_offers(TASK)
    assert {key: requests[0].url.params[key] for key in ("asin", "domain", "only-live-offers")} == {
        "asin": ASIN, "domain": "1", "only-live-offers": "1",
    }
    assert requests[0].url.host == "api.keepa.com"
    assert quotes.coverage == {"configured": ["keepa_us"], "responded": ["keepa_us"], "unavailable": []}
    quote, = quotes
    assert quote.product_id == ASIN and quote.provider_source == "keepa_us"
    assert quote.total == 4099 and quote.shipping_minor == 0 and quote.condition == "New"
    assert quote.in_stock is True
    assert quote.observed_at == datetime.fromtimestamp((minute + KEEPA_EPOCH) * 60, timezone.utc)
    assert quote.source_url == f"https://www.amazon.com/dp/{ASIN}?smid=A1ACTIVE"


def test_keepa_tracks_exact_amazon_link_but_preserves_missing_shipping_and_stock(keepa):
    minute = seen_minute()
    product_url = f"https://www.amazon.com/gp/product/{ASIN}?tag=local-test"
    requests = keepa(product([offer(minute, isShippable=False, offerCSV=[minute, 3999, -1], isPrimeExcl=True)], [0]))
    quotes = offer_provider.fetch_offers({"kind": "stock_tracking", "product_url": product_url, "currency": "USD"})
    assert str(requests[0].url.params["stock"]) == "1"
    assert "tag" not in requests[0].url.params
    quote, = quotes
    assert quote.product_url == product_url and quote.product_id is None
    assert quote.total is None and quote.in_stock is None
    assert quote.offer_terms == "Prime membership required"


def test_keepa_does_not_check_unrelated_merchants(keepa):
    requests = keepa(product([], []))
    with pytest.raises(offer_provider.OfferError) as exc:
        offer_provider.fetch_offers({"kind": "price_tracking", "product_url": "https://www.bestbuy.com/site/item/123.p", "currency": "USD"})
    assert exc.value.blocked is True
    assert requests == []


def test_keepa_unsuccessful_offer_refresh_never_exposes_old_prices(keepa):
    minute = seen_minute()
    keepa(product([offer(minute)], [0], offersSuccessful=False))
    with pytest.raises(offer_provider.OfferError) as exc:
        offer_provider.fetch_offers(TASK)
    assert exc.value.coverage["responded"] == []
    assert exc.value.coverage["unavailable"] == ["keepa_us"]


def test_keepa_queries_do_not_log_the_api_key(keepa, caplog):
    minute = seen_minute()
    keepa(product([offer(minute)], [0]))
    with caplog.at_level(logging.INFO, logger="httpx"):
        assert offer_provider.fetch_offers(TASK)
    assert "isolated-key" not in caplog.text

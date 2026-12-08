"""Read normalized quotes from operator-configured providers."""
import json
import logging
import os
import re
import time
from datetime import datetime, timedelta, timezone
from functools import partial
from urllib.parse import urlsplit

import httpx
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PrivateAttr,
    StrictBool,
    field_validator,
)

from .task_models import Currency, Money, Text, web_url

KEEPA_URL = "https://api.keepa.com/product"
KEEPA_SOURCE = "keepa_us"
SIMULATED_SOURCE = "simulated_market"
KEEPA_EPOCH_MINUTES = 21_564_000
ASIN = re.compile(r"[A-Z0-9]{10}")
AMAZON_ITEM = re.compile(r"/(?:dp|gp/product)/([A-Z0-9]{10})(?:/|$)", re.I)
AMAZON_SELLER = re.compile(r"[A-Z0-9]{1,32}")
KEEPA_CONDITIONS = {
    1: "New", 2: "Used - Like New", 3: "Used - Very Good",
    4: "Used - Good", 5: "Used - Acceptable", 6: "Refurbished",
}


class _KeepaLogFilter(logging.Filter):
    def filter(self, record):
        if isinstance(record.args, tuple):
            record.args = tuple(
                KEEPA_URL if isinstance(arg, httpx.URL) and arg.host == "api.keepa.com" else arg
                for arg in record.args
            )
        return True


logging.getLogger("httpx").addFilter(_KeepaLogFilter())


class OfferError(Exception):
    def __init__(self, message, *, blocked=False, coverage=None):
        super().__init__(message)
        self.blocked = blocked
        self.coverage = coverage


class Offer(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    _provider_source: str = PrivateAttr(default="offer_provider")
    product_id: Text | None = None
    product_url: str | None = None
    merchant: Text
    price_minor: Money
    currency: Currency
    observed_at: datetime
    source_url: str
    variant: Text | None = None
    condition: Text | None = None
    in_stock: StrictBool | None = None
    shipping_minor: Money | None = None
    offer_terms: str | None = Field(default=None, max_length=500)

    @field_validator("source_url", "product_url")
    @classmethod
    def validate_url(cls, value):
        return web_url(value) if value is not None else None

    @field_validator("observed_at")
    @classmethod
    def fresh_quote(cls, value):
        now = datetime.now(timezone.utc)
        if value.tzinfo is None or not now - timedelta(
            hours=24
        ) <= value <= now + timedelta(minutes=2):
            raise ValueError("Quote timestamp is stale or invalid")
        return value.astimezone(timezone.utc)

    @property
    def total(self):
        return (
            None
            if self.shipping_minor is None
            else self.price_minor + self.shipping_minor
        )

    @property
    def provider_source(self):
        return self._provider_source


class OfferBatch(list):
    def __init__(self, offers, coverage):
        super().__init__(offers)
        self.coverage = coverage


def fetch_source(endpoint, token, task):
    try:
        url = urlsplit(endpoint)
        if (
            url.scheme != "https"
            or not url.hostname
            or url.username
            or url.password
            or url.fragment
        ):
            raise ValueError()
        query = {
            key: task[key]
            for key in (
                "product_id",
                "product_url",
                "currency",
                "merchant",
                "variant",
                "condition",
            )
            if task.get(key)
        }
        headers = {"Accept": "application/json", "Accept-Encoding": "identity"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        deadline = time.monotonic() + 12
        with httpx.stream(
            "GET",
            endpoint,
            params=query,
            headers=headers,
            timeout=5,
            follow_redirects=False,
        ) as response:
            response.raise_for_status()
            if (
                response.headers.get("Content-Encoding", "identity").lower()
                != "identity"
            ):
                raise ValueError()
            body = bytearray()
            for part in response.iter_raw():
                if time.monotonic() > deadline or len(body) + len(part) > 256_000:
                    raise ValueError()
                body.extend(part)
        records = json.loads(body)["offers"]
        if not isinstance(records, list) or len(records) > 100:
            raise ValueError()
        return [Offer.model_validate(row) for row in records]
    except (
        ValueError,
        TypeError,
        KeyError,
        httpx.HTTPError,
        httpx.InvalidURL,
    ) as exc:
        raise OfferError(
            "The offer provider returned no verifiable response. Picki will retry."
        ) from exc


def keepa_asin(task):
    if task.get("currency") != "USD":
        return None
    product_id = task.get("product_id")
    if isinstance(product_id, str) and ASIN.fullmatch(product_id):
        return product_id
    try:
        url = urlsplit(task.get("product_url") or "")
        if url.hostname not in {"amazon.com", "www.amazon.com", "m.amazon.com"}:
            return None
        if url.scheme != "https" or url.username or url.password or url.port not in {None, 443}:
            return None
    except ValueError:
        return None
    found = AMAZON_ITEM.search(url.path)
    return found[1].upper() if found else None


def keepa_time(minutes):
    if type(minutes) is not int or not 0 <= minutes <= 20_000_000:
        return None
    return datetime.fromtimestamp((minutes + KEEPA_EPOCH_MINUTES) * 60, timezone.utc)


def keepa_stock(row, now):
    stock = row.get("stockCSV")
    checked = keepa_time(row.get("lastStockUpdate"))
    if not checked or not now - timedelta(hours=24) <= checked <= now + timedelta(minutes=2):
        return None
    if not isinstance(stock, list) or len(stock) < 2 or len(stock) % 2:
        return None
    time, quantity = stock[-2:]
    seen = keepa_time(time)
    if not seen or seen > checked or type(quantity) is not int or quantity < 0:
        return None
    if quantity == 0:
        return False
    return True if row.get("isShippable") is True and row.get("isPreorder") is False else None


def keepa_quote(row, task, asin, now):
    if not isinstance(row, dict) or row.get("isMAP") is not False:
        return None
    seller = row.get("sellerId")
    if not isinstance(seller, str) or not AMAZON_SELLER.fullmatch(seller):
        return None
    condition_code = row.get("condition")
    condition = KEEPA_CONDITIONS.get(condition_code) if type(condition_code) is int else None
    if not condition or condition.casefold() != (task.get("condition") or "New").strip().casefold():
        return None
    history = row.get("offerCSV")
    if not isinstance(history, list) or len(history) < 3 or len(history) % 3:
        return None
    changed, amount, shipping = history[-3:]
    observed = keepa_time(row.get("lastSeen"))
    updated = keepa_time(changed)
    if (
        observed is None or updated is None or updated > observed
        or not now - timedelta(hours=24) <= observed <= now + timedelta(minutes=2)
        or type(amount) is not int or not 0 < amount <= 10**12
        or type(shipping) is not int or shipping > 10**12
    ):
        return None
    terms = []
    if row.get("isPrimeExcl") is True:
        terms.append("Prime membership required")
    minimum = row.get("minOrderQty")
    if type(minimum) is int and minimum > 1:
        terms.append(f"Minimum order quantity {minimum}")
    if row.get("isPreorder") is True:
        terms.append("Preorder")
    shippable = row.get("isShippable") is True and row.get("isPreorder") is False
    in_stock = keepa_stock(row, now) if task.get("kind") == "stock_tracking" else True if shippable else None
    return Offer(
        product_id=task.get("product_id"), product_url=task.get("product_url"),
        merchant="Amazon" if row.get("isAmazon") is True else f"Amazon seller {seller}",
        price_minor=amount, currency="USD", observed_at=observed,
        source_url=f"https://www.amazon.com/dp/{asin}?smid={seller}", variant=f"ASIN {asin}",
        condition=condition, in_stock=in_stock, shipping_minor=shipping if shipping >= 0 else None,
        offer_terms="; ".join(terms) or None,
    )


def fetch_keepa(api_key, asin, task):
    query = {
        "key": api_key, "domain": 1, "asin": asin, "offers": 20,
        "only-live-offers": 1, "history": 0, "days": 1,
    }
    if task.get("kind") == "stock_tracking":
        query["stock"] = 1
    try:
        deadline = time.monotonic() + 21
        with httpx.stream(
            "GET", KEEPA_URL, params=query,
            headers={"Accept": "application/json", "Accept-Encoding": "gzip"},
            timeout=httpx.Timeout(18, connect=4), follow_redirects=False,
        ) as response:
            response.raise_for_status()
            body = bytearray()
            for chunk in response.iter_bytes(chunk_size=32_768):
                if time.monotonic() > deadline or len(body) + len(chunk) > 512_000:
                    raise ValueError("Invalid response size or time")
                body.extend(chunk)
        products = json.loads(body)["products"]
        if products == []:
            return []
        if not isinstance(products, list) or len(products) != 1 or not isinstance(products[0], dict):
            raise ValueError("Invalid Keepa response shape")
        product = products[0]
        if product.get("asin") != asin or product.get("domainId") != 1 or product.get("offersSuccessful") is not True:
            raise ValueError("No verified listing refresh")
        offers, order = product.get("offers"), product.get("liveOffersOrder")
        if not offers and not order:
            return []
        if not isinstance(offers, list) or not isinstance(order, list) or len(offers) > 100 or len(order) > 100:
            raise ValueError("Invalid live offers")
        now = datetime.now(timezone.utc)
        live_indexes = dict.fromkeys(i for i in order if type(i) is int and 0 <= i < len(offers))
        return [quote for i in live_indexes if (quote := keepa_quote(offers[i], task, asin, now))]
    except (ValueError, TypeError, KeyError, httpx.HTTPError):
        # Keepa's credential is a query parameter. Do not propagate the raw request URL.
        raise OfferError("The Keepa offer source returned no verifiable response. Picki will retry.") from None


def additional_sources():
    raw = os.getenv("PICKMATE_OFFERS_ADDITIONAL_SOURCES")
    if not raw:
        return {}, None
    try:
        config = json.loads(raw)
        if not isinstance(config, dict) or len(config) > 3:
            raise ValueError()
        sources = {}
        for name, entry in config.items():
            if (
                not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 _-]{0,39}", name)
                or name.casefold() in {"offer_provider", KEEPA_SOURCE, SIMULATED_SOURCE}
                or not isinstance(entry, dict)
                or not isinstance(entry.get("url"), str)
                or ("token" in entry and not isinstance(entry["token"], str))
            ):
                raise ValueError()
            sources[name] = (entry["url"], entry.get("token"))
        return sources, None
    except ValueError:
        return {}, "additional source configuration"


def alternative_live_limit():
    configured = os.getenv("PICKMATE_ALTERNATIVES_LIVE_LIMIT", "0")
    return int(configured) if configured in {"1", "2", "3"} else 0


def configured_offer_mode():
    mode = os.getenv("PICKMATE_OFFER_MODE", "live").strip().lower()
    if mode not in {"simulated", "live"}:
        raise ValueError("PICKMATE_OFFER_MODE must be simulated or live.")
    return mode


def fetch_offers(task):
    primary = os.getenv("PICKMATE_OFFERS_API_URL")
    sources = {"offer_provider": (primary, os.getenv("PICKMATE_OFFERS_API_TOKEN"))} if primary else {}
    config_error = None
    if task.get("kind") == "price_comparison":
        additional, config_error = additional_sources()
        sources.update(additional)
    requests = {label: partial(fetch_source, endpoint, token, task) for label, (endpoint, token) in sources.items()}
    keepa_key = os.getenv("PICKMATE_KEEPA_API_KEY")
    if keepa_key and (not requests or task.get("kind") == "price_comparison"):
        asin = keepa_asin(task)
        if asin:
            requests[KEEPA_SOURCE] = partial(fetch_keepa, keepa_key, asin, task)
    coverage = {
        "configured": list(requests),
        "responded": [],
        "unavailable": [config_error] if config_error else [],
    }
    if not requests:
        raise OfferError(
            "No configured live offer provider covers this listing. Picki will retry."
            if keepa_key else "No live offer provider is configured. Picki will retry.",
            blocked=True, coverage=coverage,
        )
    offers = []
    for name, request in requests.items():
        try:
            quotes = request()
        except OfferError:
            coverage["unavailable"].append(name)
            continue
        coverage["responded"].append(name)
        for quote in quotes:
            quote._provider_source = name
            offers.append(quote)
    if not coverage["responded"]:
        raise OfferError(
            "The configured offer sources returned no verifiable response. Picki will retry.",
            coverage=coverage,
        )
    return OfferBatch(offers, coverage)

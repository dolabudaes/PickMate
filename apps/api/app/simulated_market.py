"""Deterministic quotes for real catalog listings, on a shared operator-configured clock."""
import hashlib
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP

from pydantic import field_validator

from .db import AUTHORIZED_CATEGORY, product_one
from .offer_provider import SIMULATED_SOURCE, Offer, OfferBatch, OfferError

DEFAULT_INTERVAL_SECONDS = 6 * 60 * 60
DEFAULT_START = datetime(2025, 1, 1, tzinfo=timezone.utc)
STAGGER = {"stagger_1": 3, "stagger_2": 5, "stagger_3": 7}
SCENARIOS = {"normal", "steady", "discount", "repeat_low", "temporary_error", "stock", *STAGGER}
CYCLE = 12
MAX_PRICE = 10**12


class MarketClock:
    def __init__(self):
        self.interval = timedelta(
            seconds=int(os.getenv("PICKMATE_SIM_MARKET_INTERVAL_SECONDS") or DEFAULT_INTERVAL_SECONDS)
        )
        if not timedelta(seconds=1) <= self.interval <= timedelta(hours=24):
            raise ValueError("Set the simulated market interval between 1 and 86400 seconds.")
        start = os.getenv("PICKMATE_SIM_MARKET_START_AT")
        self.start = datetime.fromisoformat(start.replace("Z", "+00:00")) if start else DEFAULT_START
        if self.start.tzinfo is None:
            raise ValueError("The simulated market start must include its UTC offset.")
        self.start = self.start.astimezone(timezone.utc)

    def tick(self, now):
        index = (now - self.start) // self.interval
        return index, self.start + self.interval * index

    def next_check(self, now):
        index, observed_at = self.tick(now)
        return self.start if index < 0 else observed_at + self.interval


class SimulatedOffer(Offer):
    source_url: str | None = None
    scenario: str
    market_tick: int
    discount_minor: int = 0

    @field_validator("observed_at")
    @classmethod
    def fresh_quote(cls, value):
        # The local market clock owns this timestamp. Live source validation
        # continues to use the freshness requirements in Offer.
        return value.astimezone(timezone.utc)


class SimulatedOfferProvider:
    def __init__(self, now=None, *, clock=None):
        self.now = now or datetime.now(timezone.utc)
        self.clock = clock or MarketClock()
        self.tick, self.observed_at = self.clock.tick(self.now)
        self.seed = os.getenv("PICKMATE_SIM_MARKET_SEED") or "pickmate"
        self.scenarios = {}
        for entry in (os.getenv("PICKMATE_SIM_MARKET_SCENARIOS") or "").split(","):
            if not entry.strip():
                continue
            product_id, separator, scenario = entry.strip().partition("=")
            if not separator or not product_id or scenario not in SCENARIOS:
                raise ValueError("Use comma-separated product_id=scenario entries for the simulated market.")
            self.scenarios[product_id] = scenario

    def catalog_reference(self, product_id):
        try:
            row = product_one(
                """SELECT price FROM products WHERE main_category=? AND product_id=?
                AND has_price=1 AND price>0""",
                (AUTHORIZED_CATEGORY, product_id),
            )
        except (sqlite3.Error, RuntimeError) as exc:
            raise OfferError("The catalog used by the simulated market is unavailable. Picki will retry.") from exc
        if row:
            return int((Decimal(str(row["price"])) * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP))
        return None

    def __call__(self, task):
        product_id = task.get("product_id")
        if task["currency"] != "USD":
            raise OfferError("The simulated market uses the catalog currency, USD.", blocked=True)
        reference = self.catalog_reference(product_id) if product_id else None
        if not reference:
            raise OfferError("The simulated market requires a catalog product with a reference price.", blocked=True)
        return self.quotes(product_id, reference, compare=task["kind"] == "price_comparison")

    def quotes(self, product_id, reference, *, compare=False, tick=None):
        tick = self.tick if tick is None else tick
        observed_at = self.observed_at + self.clock.interval * (tick - self.tick)
        scenario = self.scenarios.get(product_id, "normal")
        product_seed = int.from_bytes(
            hashlib.blake2b(f"{self.seed}\0{product_id}".encode(), digest_size=8).digest(), "big"
        )
        factor, in_stock = self.market_state(scenario, product_seed, tick)
        total = max(1, min(MAX_PRICE - 1000, (reference * factor + 5000) // 10000))
        listings = [("Simulated Direct", total, 0, None, 0)]
        if compare:
            # These independent channels offer different prices, freight and terms.
            member_price = max(1, total - min(4500, total // 7))
            listings.extend([
                ("Simulated Marketplace", max(1, total - min(1100, total // 18)), 499, None, 0),
                ("Simulated Outlet", max(1, total - min(3500, total // 10)), 699, None, 0),
                (
                    "Simulated Members", member_price, 0, "Simulated member pricing", total - member_price,
                ),
            ])
        offers = []
        for merchant, price, shipping, terms, discount in listings:
            quote = SimulatedOffer(
                product_id=product_id, merchant=merchant, price_minor=price, currency="USD",
                observed_at=observed_at, variant=f"Catalog {product_id}", condition="New",
                shipping_minor=shipping, in_stock=in_stock, offer_terms=terms,
                scenario=scenario, market_tick=tick, discount_minor=discount,
            )
            quote._provider_source = SIMULATED_SOURCE
            offers.append(quote)
        return OfferBatch(offers, {"configured": [SIMULATED_SOURCE], "responded": [SIMULATED_SOURCE], "unavailable": []})

    def market_state(self, scenario, product_seed, tick):
        if tick <= 0:
            return 10000, True
        if scenario == "repeat_low":
            return (10000 if tick < 3 else 7500), True
        phase = tick % CYCLE
        if scenario in STAGGER:
            first = STAGGER[scenario]
            factors = (10000, 9900, 9700)
            factor = 7500 if first <= phase < first + 3 else factors[min(phase, 2)]
            return factor, True
        if scenario == "temporary_error" and phase == 2:
            raise OfferError("Simulated market quote temporarily unavailable. Picki will retry.")
        if scenario == "stock":
            return 10000, phase not in {1, 2, 3}
        if scenario in {"discount", "temporary_error"}:
            return (10000, 9900, 9400, 7800, 7400, 7400, 8600, 9700, 10000, 10100, 10000, 10000)[phase], True
        if scenario == "steady":
            return (10000, 10100, 10000, 9900, 10000, 10000, 9950, 10050, 10000, 9900, 10050, 10000)[phase], True

        phase = (tick + product_seed % CYCLE) % CYCLE
        trend = (10000, 10000, 10040, 10040, 9950, 9950, 10000, 10060, 10060, 9980, 9980, 10000)[tick % CYCLE]
        fluctuation = (0, 0, 35, 35, -45, -45, 10, 20, 20, -25, -25, 0)[phase]
        discount = 0
        if product_seed % 10 < 6 and phase in {4, 5, 6}:
            discount = 900 + (product_seed // CYCLE) % 2200
        in_stock = product_seed % 7 != 0 or phase not in {8, 9}
        return min(11500, max(7000, trend + fluctuation - discount)), in_stock

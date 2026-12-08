"""Request contracts shared by the planner, API and scheduler."""
import json
from datetime import datetime, timezone
from typing import Annotated, Literal
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Kind = Literal[
    "price_tracking",
    "price_comparison",
    "cart_deals",
    "stock_tracking",
    "return_reminder",
    "warranty_reminder",
    "reminder",
    "shopping_digest",
    "product_research",
    "alternative_search",
    "alternative_monitoring",
    "price_adjustment",
    "replenishment",
    "need_watch",
]
Text = Annotated[str, Field(min_length=1, max_length=240)]
Money = Annotated[int, Field(strict=True, ge=0, le=10**12)]
Percent = Annotated[float, Field(gt=0, le=100, allow_inf_nan=False)]
Currency = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]
REMINDERS = {"return_reminder", "warranty_reminder", "reminder"}
CATALOG_PRODUCT_TASKS = {"product_research", "alternative_search", "alternative_monitoring"}
CATALOG_TASKS = CATALOG_PRODUCT_TASKS | {"need_watch"}
OFFER_TASKS = {"price_tracking", "price_comparison", "stock_tracking", "price_adjustment"}
MARKET_TASKS = OFFER_TASKS | {"need_watch", "cart_deals"}
SIMULATED_MARKET_TASKS = MARKET_TASKS - {"price_adjustment"}
ASSET_TASKS = {"price_adjustment", "replenishment"}
SCHEDULE_FIELDS = {"due_at", "cadence_days", "cadence_months", "cadence_anchor_day", "timezone", "snoozed_until"}
NEED_FIELDS = {"category", "query", "min_price_minor", "min_rating", "rating_exclusive", "brands", "required_specs", "use_case", "notify_on"}
NEED_CONSTRAINTS = NEED_FIELDS - {"notify_on", "rating_exclusive"} | {"target_price_minor"}
LIST_FIELDS = {"brands", "required_specs", "product_ids"}


def schedule_utc(value, timezone_name=None):
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=ZoneInfo(timezone_name) if timezone_name else timezone.utc)
    return value.astimezone(timezone.utc).isoformat()


def validate_need(data):
    category = data.get("category")
    specific_category = category and category.casefold() not in {"all", "any", "home audio & theater"}
    if category and category.startswith("path:"):
        path = json.loads(category.removeprefix("path:"))
        if not isinstance(path, list) or any(not isinstance(label, str) for label in path):
            raise ValueError("Choose a valid catalog category path.")
    phrases = [data.get("query"), data.get("use_case"), *(data.get("required_specs") or ())]
    if any(phrase and not any(character.isalnum() for character in phrase) for phrase in phrases):
        raise ValueError("Use words or numbers in catalog match terms.")
    if not (specific_category or any(
        data.get(field) is not None and data.get(field) != []
        for field in NEED_CONSTRAINTS - {"category"}
    )):
        raise ValueError("Add at least one catalog match condition.")
    minimum, maximum = data.get("min_price_minor"), maximum_price(data)
    if minimum is not None and maximum is not None and minimum > maximum:
        raise ValueError("The minimum budget exceeds the maximum.")
    if data.get("rating_exclusive") and data.get("min_rating") is None:
        raise ValueError("Enter the rating threshold for this watch.")


def validate_price_target(kind, target, exclusive):
    if exclusive and (kind not in {"price_tracking", "need_watch"} or target is None):
        raise ValueError("A strict price limit requires a target price on a watch.")


def maximum_price(task):
    target = task["target_price_minor"]
    return target - int(bool(task.get("target_exclusive"))) if target is not None else None


def web_url(value: str) -> str:
    url = urlsplit(value)
    if (
        len(value) > 2048
        or url.scheme not in {"http", "https"}
        or not url.hostname
        or url.username
        or url.password
        or any(c.isspace() for c in value)
    ):
        raise ValueError("Enter an HTTP or HTTPS product link.")
    return value


class Fields(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: Text | None = None
    target_price_minor: Money | None = None
    target_exclusive: bool | None = None
    threshold_percent: Percent | None = None
    merchant: Text | None = None
    variant: Text | None = None
    condition: Text | None = None
    due_at: datetime | None = None
    cadence_days: Annotated[int, Field(strict=True, ge=1, le=365)] | None = None
    cadence_months: Annotated[int, Field(strict=True, ge=1, le=12)] | None = None
    cadence_anchor_day: Annotated[int, Field(strict=True, ge=1, le=31)] | None = None
    timezone: Annotated[str, Field(min_length=1, max_length=100)] | None = None
    category: Annotated[str, Field(min_length=1, max_length=512)] | None = None
    query: Text | None = None
    min_price_minor: Money | None = None
    min_rating: Annotated[float, Field(ge=0, le=5, allow_inf_nan=False)] | None = None
    rating_exclusive: bool | None = None
    brands: Annotated[list[Text], Field(max_length=10)] | None = None
    required_specs: Annotated[list[Text], Field(max_length=10)] | None = None
    use_case: Text | None = None
    notify_on: Literal["new_match", "first_match"] | None = None

    @field_validator("timezone")
    @classmethod
    def timezone_name(cls, value):
        if value:
            try:
                ZoneInfo(value)
            except (ValueError, ZoneInfoNotFoundError) as exc:
                raise ValueError("Choose a valid IANA time zone.") from exc
        return value


class TaskCreate(Fields):
    session_id: Text
    kind: Kind
    asset_id: Text | None = None
    idempotency_key: Text | None = None
    product_id: Text | None = None
    product_ids: Annotated[list[Text], Field(min_length=1, max_length=5)] | None = None
    product_name: str | None = Field(default=None, min_length=1, max_length=2048)
    product_url: str | None = None
    currency: Currency = "USD"

    @field_validator("product_url")
    @classmethod
    def check_url(cls, value):
        return web_url(value) if value is not None else None

    @model_validator(mode="after")
    def check_required(self):
        validate_price_target(self.kind, self.target_price_minor, self.target_exclusive)
        if self.product_ids:
            if self.kind != "price_tracking" or self.product_id or self.product_url:
                raise ValueError("Multiple catalog products are only supported for Price Watch.")
            self.product_ids = list(dict.fromkeys(self.product_ids))
        if self.kind in OFFER_TASKS - ASSET_TASKS and not (self.product_id or self.product_url or self.product_ids):
            raise ValueError("Select a catalog product or enter its product link.")
        if self.kind == "cart_deals" and (self.product_id or self.product_url or self.asset_id or self.currency != "USD"):
            raise ValueError("Compare purchases already in your USD cart.")
        if self.kind in CATALOG_PRODUCT_TASKS and not self.product_id:
            raise ValueError("Select a catalog product for this task.")
        if self.kind in REMINDERS and self.due_at is None:
            raise ValueError("A deadline is required for this reminder.")
        if self.kind in ASSET_TASKS and not self.asset_id:
            raise ValueError("Select a purchase from My Stuff.")
        if self.kind == "price_adjustment" and self.due_at is None:
            raise ValueError("Enter the deadline for checking for a lower price.")
        if self.kind == "replenishment" and self.cadence_days is None:
            raise ValueError("Enter how many days apart reminders should be.")
        if self.kind not in REMINDERS | {"replenishment"} and self.cadence_days is not None:
            raise ValueError("A cadence applies to reminders.")
        validate_calendar_cadence(self.kind, self.cadence_days, self.cadence_months, self.cadence_anchor_day)
        if self.kind == "reminder" and not self.title:
            raise ValueError("Enter a title for this reminder.")
        if self.kind == "need_watch":
            if self.currency != "USD":
                raise ValueError("The installed catalog tracks reference prices in USD.")
            if self.product_id or self.product_url or self.asset_id:
                raise ValueError("Enter a purchase goal for this watch.")
            validate_need(self.model_dump())
        elif any(getattr(self, field) is not None for field in NEED_FIELDS):
            raise ValueError("Catalog match conditions apply to Smart Watch.")
        return self


class TaskPatch(Fields):
    session_id: Text
    snoozed_until: datetime | None = None
    status: Literal["active", "paused", "completed"] | None = None
    confirmed_savings_minor: Money | None = None


def validate_calendar_cadence(kind, days, months, anchor_day):
    if months is not None and (kind not in REMINDERS or days is not None):
        raise ValueError("Choose one day-based or calendar-month repeat for this reminder.")
    if anchor_day is not None and months is None:
        raise ValueError("An anchor day applies to a monthly reminder.")


class Owner(BaseModel):
    session_id: Text

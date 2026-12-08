"""Validated requests shared by the shopping planner and its draft tool."""
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

from .owned_products import LocalDate, ProductId
from .task_models import Currency, Money, Text

Name = Annotated[str, StringConstraints(min_length=1, max_length=160)]
MAX_PLANS = 50
MAX_ITEMS = 60
MAX_CANDIDATES = 8


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class PlanFields(Input):
    budget_minor: Money | None = None
    deadline: LocalDate | None = None

    @field_validator("deadline", mode="before")
    @classmethod
    def strip_deadline(cls, value: Any):
        return value.strip() if isinstance(value, str) else value


class ItemFields(Input):
    budget_minor: Money | None = None


class Item(ItemFields):
    name: Name
    candidate_ids: list[ProductId] = Field(default_factory=list, max_length=MAX_CANDIDATES)

    @field_validator("candidate_ids")
    @classmethod
    def distinct_candidates(cls, ids: list[str]):
        if len(ids) != len(set(ids)):
            raise ValueError("Choose each candidate product once.")
        return ids


class PlanDraft(PlanFields):
    name: Name
    currency: Currency = "USD"
    items: list[Item] = Field(default_factory=list, max_length=MAX_ITEMS)

    @field_validator("currency", mode="before")
    @classmethod
    def normalize_currency(cls, value: Any):
        return value.strip().upper() if isinstance(value, str) else value


class CreatePlan(PlanDraft):
    session_id: Text


class PatchPlan(PlanFields):
    session_id: Text
    name: Name | None = None
    currency: Currency | None = None

    @field_validator("currency", mode="before")
    @classmethod
    def normalize_currency(cls, value: Any):
        return PlanDraft.normalize_currency(value)

    @field_validator("name", "currency")
    @classmethod
    def required_if_supplied(cls, value):
        if value is None:
            raise ValueError("Enter a plan name and currency.")
        return value


class CreateItem(Item):
    session_id: Text


class PatchItem(ItemFields):
    session_id: Text
    name: Name | None = None
    purchased: Annotated[bool, Field(strict=True)] | None = None
    candidate_ids: list[ProductId] | None = Field(default=None, max_length=MAX_CANDIDATES)

    @field_validator("name", "purchased", "candidate_ids")
    @classmethod
    def required_if_supplied(cls, value):
        if value is None:
            raise ValueError("Supply a value for every field being edited.")
        return value

    @field_validator("candidate_ids")
    @classmethod
    def distinct_candidates(cls, ids: list[str] | None):
        return Item.distinct_candidates(ids) if ids is not None else None


class MoveItems(Input):
    session_id: Text
    item_ids: list[Text] = Field(max_length=MAX_ITEMS)


class DelegateItem(Input):
    session_id: Text
    kind: Literal["price_tracking", "need_watch"]
    product_id: ProductId | None = None
    target_price_minor: Money | None = None
    timezone: Text = "UTC"

    @model_validator(mode="after")
    def price_fields(self):
        if self.kind == "price_tracking" and not self.product_id:
            raise ValueError("Select a candidate product to track.")
        if self.kind == "need_watch" and (self.product_id or self.target_price_minor is not None):
            raise ValueError("Use the item name and budget to watch for matching products.")
        return self


class DraftGoal(Input):
    session_id: Text
    goal: Annotated[str, StringConstraints(min_length=2, max_length=1500)]

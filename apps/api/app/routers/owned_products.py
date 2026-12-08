from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, StrictBool, StringConstraints

from ..owned_products import (
    OwnedProduct, OwnedProductInput, OwnedProductPatch, create_owned_product, delete_owned_product,
    get_owned_product, list_owned_products, set_use_owned_products, update_owned_product, use_owned_products,
)

router = APIRouter(prefix="/agent", tags=["owned-products"])

SessionId = Annotated[str, StringConstraints(min_length=1, max_length=128)]
QuerySession = Annotated[str, Query(min_length=1, max_length=128)]


class AssetCreate(OwnedProductInput):
    session_id: SessionId


class AssetUpdate(OwnedProductPatch):
    session_id: SessionId


class AssetSettings(BaseModel):
    use_owned_products: StrictBool


class AssetSettingsUpdate(AssetSettings):
    session_id: SessionId


@router.get("/assets")
def assets(session_id: QuerySession) -> list[OwnedProduct]:
    return list_owned_products(session_id)


@router.post("/assets", status_code=201)
def create_asset(body: AssetCreate) -> OwnedProduct:
    product = OwnedProductInput.model_validate(body.model_dump(exclude={"session_id"}))
    try:
        return create_owned_product(body.session_id, product)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@router.get("/assets/{asset_id}")
def asset(asset_id: str, session_id: QuerySession) -> OwnedProduct:
    product = get_owned_product(session_id, asset_id)
    if product is None:
        raise HTTPException(404, "Product not found in My Stuff.")
    return product


@router.patch("/assets/{asset_id}")
def update_asset(asset_id: str, body: AssetUpdate) -> OwnedProduct:
    patch = OwnedProductPatch.model_validate(body.model_dump(exclude={"session_id"}, exclude_unset=True))
    try:
        product = update_owned_product(body.session_id, asset_id, patch)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    if product is None:
        raise HTTPException(404, "Product not found in My Stuff.")
    return product


@router.delete("/assets/{asset_id}", status_code=204, response_class=Response)
def delete_asset(asset_id: str, session_id: QuerySession) -> None:
    if not delete_owned_product(session_id, asset_id):
        raise HTTPException(404, "Product not found in My Stuff.")


@router.get("/asset-settings")
def asset_settings(session_id: QuerySession) -> AssetSettings:
    return AssetSettings(use_owned_products=use_owned_products(session_id))


@router.patch("/asset-settings")
def update_asset_settings(body: AssetSettingsUpdate) -> AssetSettings:
    set_use_owned_products(body.session_id, body.use_owned_products)
    return AssetSettings(use_owned_products=body.use_owned_products)

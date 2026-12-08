from __future__ import annotations

import asyncio
import re
from collections import OrderedDict
from collections.abc import Iterable
from time import monotonic
from typing import Literal
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response

from ..config import production_mode
from ..db import AUTHORIZED_CATEGORY, decode_json, product_one
from ..services.products import catalog_image_groups

router = APIRouter()

ALLOWED_HOSTS = {
    "m.media-amazon.com",
    "images-na.ssl-images-amazon.com",
    "images-eu.ssl-images-amazon.com",
    "images.amazon.com",
    "ecx.images-amazon.com",
}
IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"}
MAX_IMAGE_BYTES = 5 * 1024 * 1024
IMAGE_FETCH_SLOTS = asyncio.Semaphore(8)
PHOTO_CACHE_BYTES = 24 * 1024 * 1024
PHOTO_CACHE_TTL = 86400
PHOTO_HEADERS = {"Cache-Control": f"public, max-age={PHOTO_CACHE_TTL}"}
TILE_IMAGE_PATH = re.compile(r"^(/images/I/[A-Za-z0-9_+%-]+)(?:\._[A-Za-z0-9,_]+_)?(\.jpe?g|\.png|\.webp)$", re.IGNORECASE)

BROWSER_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    "Referer": "https://www.amazon.com/",
}


class CatalogPhotoCache:
    def __init__(self):
        self._photos: OrderedDict[str, tuple[float, bytes, str]] = OrderedDict()
        self._bytes = 0

    def get(self, url: str) -> Response | None:
        photo = self._photos.get(url)
        if photo is None:
            return None
        expires, body, content_type = photo
        if monotonic() >= expires:
            self._photos.pop(url)
            self._bytes -= len(body)
            return None
        self._photos.move_to_end(url)
        return Response(body, media_type=content_type, headers=PHOTO_HEADERS)

    def put(self, url: str, response: Response) -> None:
        content_type = response.headers.get("content-type", "")
        if response.status_code != 200 or content_type not in IMAGE_TYPES or not response.body:
            return
        if len(response.body) > PHOTO_CACHE_BYTES:
            return
        previous = self._photos.pop(url, None)
        if previous:
            self._bytes -= len(previous[1])
        while self._bytes + len(response.body) > PHOTO_CACHE_BYTES:
            _, (_, body, _) = self._photos.popitem(last=False)
            self._bytes -= len(body)
        self._photos[url] = (monotonic() + PHOTO_CACHE_TTL, response.body, content_type)
        self._bytes += len(response.body)


@router.get("/media/product/{product_id}")
async def product_media(product_id: str, request: Request) -> Response:
    photos = product_image_groups(product_id)
    if not photos:
        raise HTTPException(404, "Catalog photo not found")
    return await first_available_photo(request, (url for photo in photos[:3] for url in photo))


@router.get("/media/product/{product_id}/image/{index}")
async def product_gallery_photo(
    product_id: str, index: int, request: Request, size: Literal["full", "tile"] = "full",
) -> Response:
    photos = product_image_groups(product_id)
    if not 0 <= index < len(photos):
        raise HTTPException(404, "Catalog photo not found")
    candidates = photos[index]
    if size == "tile":
        parsed = urlparse(candidates[0])
        match = TILE_IMAGE_PATH.fullmatch(parsed.path) if parsed.hostname in ALLOWED_HOSTS else None
        if match:
            resized = parsed._replace(path=f"{match[1]}._AC_SL500_{match[2]}").geturl()
            candidates = [resized, *candidates]
    return await first_available_photo(request, candidates)


async def first_available_photo(request: Request, urls: Iterable[str]) -> Response:
    cache = getattr(request.app.state, "catalog_photo_cache", None)
    if cache is None:
        cache = request.app.state.catalog_photo_cache = CatalogPhotoCache()
    try:
        async with asyncio.timeout(8):
            for url in urls:
                cached = cache.get(url)
                if cached is not None:
                    return cached
                async with IMAGE_FETCH_SLOTS:
                    try:
                        response = await fetch_remote_image(url)
                    except HTTPException:
                        continue
                    cache.put(url, response)
                    return response
    except TimeoutError:
        pass
    raise HTTPException(404, "Catalog photo unavailable")


def product_image_groups(product_id: str) -> list[list[str]]:
    row = product_one(
        "SELECT data FROM products WHERE product_id=? AND main_category=?",
        (product_id, AUTHORIZED_CATEGORY),
    )
    return catalog_image_groups(decode_json(row["data"], {})) if row else []


@router.get("/media/catalog/{token}")
async def catalog_media(token: str, request: Request) -> Response:
    return await product_media(token, request)


@router.get("/media")
async def proxy_media(url: str = Query(..., min_length=8, max_length=2000)) -> Response:
    if production_mode():
        raise HTTPException(404, "Not found")
    return await fetch_remote_image(url)


async def fetch_remote_image(url: str) -> Response:
    candidates = [url]
    if "._AC_SL800_." in url:
        candidates.append(url.replace("._AC_SL800_.", "._AC_."))
        candidates.append(url.replace("._AC_SL800_.", "."))
    async with httpx.AsyncClient(follow_redirects=False, timeout=4.0) as client:
        for candidate in candidates:
            try:
                response = await stream_image(client, candidate)
            except (ValueError, httpx.HTTPError):
                continue
            if response is not None:
                return response
    raise HTTPException(404, "Image not found")


async def stream_image(client: httpx.AsyncClient, url: str) -> Response | None:
    for _ in range(3):
        parsed = urlparse(url)
        if (
            parsed.scheme not in {"http", "https"} or parsed.hostname not in ALLOWED_HOSTS
            or parsed.port not in {None, 443} or parsed.username or parsed.password
        ):
            return None
        url = parsed._replace(scheme="https").geturl()
        async with client.stream("GET", url, headers=BROWSER_HEADERS) as remote:
            if remote.is_redirect and (location := remote.headers.get("location")):
                url = urljoin(url, location)
                continue
            content_type = remote.headers.get("content-type", "").split(";")[0].strip().lower()
            if remote.status_code != 200 or content_type not in IMAGE_TYPES:
                return None
            body = bytearray()
            async for chunk in remote.aiter_bytes(chunk_size=65536):
                body.extend(chunk)
                if len(body) > MAX_IMAGE_BYTES:
                    return None
            if body:
                return Response(bytes(body), media_type=content_type, headers=PHOTO_HEADERS)
            return None
    return None

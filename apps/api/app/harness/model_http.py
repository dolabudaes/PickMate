from __future__ import annotations

import asyncio
import random
import re
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Awaitable, Callable

import httpx


class ProviderRateLimitError(RuntimeError):
    def __init__(self, message: str, *, retry_count: int) -> None:
        super().__init__(message[:240])
        self.status_code = 429
        self.retry_count = retry_count


_pace_lock: asyncio.Lock | None = None
_last_request_started: dict[str, float] = {}


async def _pace_request(key: str, min_interval: float) -> None:
    global _pace_lock
    if min_interval <= 0:
        return
    if _pace_lock is None:
        _pace_lock = asyncio.Lock()
    async with _pace_lock:
        now = time.monotonic()
        wait = max(0.0, _last_request_started.get(key, 0.0) + min_interval - now)
        if wait:
            await asyncio.sleep(wait)
        _last_request_started[key] = time.monotonic()


async def post_json_with_rate_limit(
    client: httpx.AsyncClient,
    url: str,
    *,
    payload: dict[str, Any],
    headers: dict[str, str] | None = None,
    max_retries: int = 5,
    base_delay: float = 1.0,
    max_delay: float = 30.0,
    min_interval: float = 0.0,
    pace: Callable[[str, float], Awaitable[None]] = _pace_request,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    random_value: Callable[[], float] = random.random,
    on_retry: Callable[[dict[str, Any]], None] | None = None,
) -> dict[str, Any]:
    retries = 0
    while True:
        await pace(url, float(min_interval))
        try:
            response = await client.post(url, json=payload, headers=headers)
        except httpx.TransportError:
            if retries >= max(0, int(max_retries)):
                raise
            wait = _backoff_seconds(retries, base_delay, max_delay, random_value)
            retries += 1
            event = {"attempt": retries, "http_status": None, "wait_ms": round(wait * 1000, 3), "error_type": "provider_transport"}
            if on_retry:
                on_retry(event)
            await sleep(wait)
            continue
        if response.status_code not in {429, 500, 502, 503, 504}:
            response.raise_for_status()
            return response.json()
        if retries >= max(0, int(max_retries)):
            if response.status_code == 429:
                raise ProviderRateLimitError(_safe_error_message(response), retry_count=retries)
            response.raise_for_status()
        wait = _retry_after_seconds(response.headers.get("Retry-After"))
        if wait is None:
            wait = _backoff_seconds(retries, base_delay, max_delay, random_value)
        retries += 1
        event = {
            "attempt": retries,
            "http_status": response.status_code,
            "wait_ms": round(wait * 1000, 3),
            "error_type": "provider_rate_limit" if response.status_code == 429 else "provider_transient",
        }
        if on_retry:
            on_retry(event)
        await sleep(wait)


def _backoff_seconds(retries: int, base_delay: float, max_delay: float, random_value: Callable[[], float]) -> float:
    base = min(float(max_delay), float(base_delay) * (2 ** retries))
    return min(float(max_delay), base * (1 + 0.1 * float(random_value())))


def http_status_from_error(exc: BaseException) -> int | None:
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None) or getattr(exc, "status_code", None)
    return int(status) if status is not None else None


def _retry_after_seconds(value: str | None) -> float | None:
    if not value:
        return None
    try:
        return max(0.0, float(value.strip()))
    except ValueError:
        try:
            when = parsedate_to_datetime(value)
            if when.tzinfo is None:
                when = when.replace(tzinfo=timezone.utc)
            return max(0.0, (when - datetime.now(timezone.utc)).total_seconds())
        except (TypeError, ValueError, OverflowError):
            return None


def _safe_error_message(response: httpx.Response) -> str:
    message = "provider rate limit exhausted"
    try:
        error = response.json().get("error")
        if isinstance(error, dict) and isinstance(error.get("message"), str):
            message = error["message"]
        elif isinstance(error, str):
            message = error
    except (ValueError, AttributeError):
        pass
    message = re.sub(r"org-[A-Za-z0-9_-]+<ak-[^>]+>", "[redacted-provider-account]", message)
    message = re.sub(r"\b(?:sk|ak)-[A-Za-z0-9_-]{8,}\b", "[redacted-credential]", message)
    message = re.sub(r"(?i)\bBearer\s+[A-Za-z0-9._-]+", "Bearer [redacted]", message)
    return " ".join(message.split())[:240]

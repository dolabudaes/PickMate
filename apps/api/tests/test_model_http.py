import asyncio

import httpx
import pytest

from apps.api.app.harness.model_http import ProviderRateLimitError, post_json_with_rate_limit


@pytest.mark.asyncio
async def test_rate_limit_uses_retry_after_then_succeeds():
    attempts = 0
    waits = []
    retries = []

    def handler(request):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, headers={"Retry-After": "2"}, json={"error": {"message": "rate limited"}})
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        data = await post_json_with_rate_limit(
            client, "https://provider.test/chat", payload={}, max_retries=5,
            sleep=lambda seconds: _record_wait(waits, seconds), random_value=lambda: 0.5,
            on_retry=retries.append,
        )
    assert data == {"ok": True}
    assert attempts == 2
    assert waits == [2.0]
    assert retries[0]["http_status"] == 429
    assert retries[0]["wait_ms"] == 2000


@pytest.mark.asyncio
async def test_rate_limit_without_header_uses_bounded_exponential_jitter():
    waits = []
    attempts = 0

    def handler(request):
        nonlocal attempts
        attempts += 1
        if attempts < 3:
            return httpx.Response(429, json={"error": "slow down"})
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        await post_json_with_rate_limit(
            client, "https://provider.test/chat", payload={}, max_retries=5,
            base_delay=1, max_delay=10, sleep=lambda seconds: _record_wait(waits, seconds),
            random_value=lambda: 0.5,
        )
    assert waits == [1.05, 2.1]


@pytest.mark.asyncio
async def test_exhausted_rate_limit_raises_sanitized_provider_error():
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(
        429, json={"error": {"message": "org-private<ak-secretvalue> quota exhausted", "api_key": "must-not-leak"}}
    ))) as client:
        with pytest.raises(ProviderRateLimitError) as caught:
            await post_json_with_rate_limit(
                client, "https://provider.test/chat", payload={"secret": "hidden"}, max_retries=1,
                sleep=lambda seconds: asyncio.sleep(0), random_value=lambda: 0,
            )
    assert caught.value.retry_count == 1
    assert caught.value.status_code == 429
    assert "quota exhausted" in str(caught.value)
    assert "org-private" not in str(caught.value)
    assert "ak-secretvalue" not in str(caught.value)
    assert "must-not-leak" not in str(caught.value)
    assert "hidden" not in str(caught.value)


@pytest.mark.asyncio
async def test_transient_500_is_retried_then_succeeds():
    attempts = 0
    retries = []

    def handler(request):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(500, request=request)
        return httpx.Response(200, json={"ok": True})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        result = await post_json_with_rate_limit(
            client, "https://provider.test/chat", payload={}, max_retries=1,
            sleep=lambda seconds: asyncio.sleep(0), on_retry=retries.append,
        )
    assert result == {"ok": True}
    assert attempts == 2
    assert retries[0]["http_status"] == 500
    assert retries[0]["error_type"] == "provider_transient"


@pytest.mark.asyncio
async def test_non_transient_400_is_not_retried():
    attempts = 0

    def handler(request):
        nonlocal attempts
        attempts += 1
        return httpx.Response(400, request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(httpx.HTTPStatusError):
            await post_json_with_rate_limit(client, "https://provider.test/chat", payload={})
    assert attempts == 1


@pytest.mark.asyncio
async def test_every_attempt_uses_provider_pacer():
    attempts = 0
    paced = []

    def handler(request):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, headers={"Retry-After": "0"}, json={"error": "slow down"})
        return httpx.Response(200, json={"ok": True})

    async def pacer(key, interval):
        paced.append((key, interval))

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        await post_json_with_rate_limit(
            client, "https://provider.test/chat", payload={}, max_retries=1,
            min_interval=20, pace=pacer, sleep=lambda seconds: asyncio.sleep(0),
        )
    assert paced == [
        ("https://provider.test/chat", 20.0),
        ("https://provider.test/chat", 20.0),
    ]


async def _record_wait(target, seconds):
    target.append(seconds)

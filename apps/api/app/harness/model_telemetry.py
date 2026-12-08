from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from typing import Any, Iterator
from datetime import datetime, timedelta, timezone


_ACTIVE_CALLS: ContextVar[list[dict[str, Any]] | None] = ContextVar("pickmate_model_calls", default=None)
_CALL_BUDGET: ContextVar[dict[str, int] | None] = ContextVar("pickmate_model_call_budget", default=None)


@contextmanager
def capture_model_calls() -> Iterator[list[dict[str, Any]]]:
    calls: list[dict[str, Any]] = []
    token = _ACTIVE_CALLS.set(calls)
    try:
        yield calls
    finally:
        _ACTIVE_CALLS.reset(token)


@contextmanager
def model_call_budget(max_calls: int) -> Iterator[dict[str, int]]:
    budget = {"limit": max(0, int(max_calls)), "reserved": 0}
    token = _CALL_BUDGET.set(budget)
    try:
        yield budget
    finally:
        _CALL_BUDGET.reset(token)


def reserve_model_call() -> bool:
    budget = _CALL_BUDGET.get()
    if budget is None:
        return True
    if budget["reserved"] >= budget["limit"]:
        return False
    budget["reserved"] += 1
    return True


def record_model_call(
    *,
    provider: str,
    model: str,
    operation: str,
    status: str,
    latency_ms: float,
    usage: dict[str, Any] | None = None,
    error_type: str | None = None,
    attempt: int | None = None,
    http_status: int | None = None,
    wait_ms: float | None = None,
    **_discarded: Any,
) -> None:
    calls = _ACTIVE_CALLS.get()
    if calls is None:
        return
    record: dict[str, Any] = {
        "provider": provider,
        "model": model,
        "operation": operation,
        "status": status,
        "latency_ms": round(float(latency_ms), 3),
    }
    ended_at = datetime.now(timezone.utc)
    record["end_timestamp"] = ended_at.isoformat()
    record["start_timestamp"] = (ended_at - timedelta(milliseconds=float(latency_ms))).isoformat()
    if usage is not None:
        sanitized_usage = {
            key: int(value)
            for key, value in usage.items()
            if key in {"prompt_tokens", "completion_tokens", "total_tokens", "input_tokens", "output_tokens"}
            and isinstance(value, (int, float))
        }
        details = usage.get("prompt_tokens_details") if isinstance(usage, dict) else None
        if isinstance(details, dict) and isinstance(details.get("cached_tokens"), (int, float)):
            sanitized_usage["cached_tokens"] = int(details["cached_tokens"])
        record["usage"] = sanitized_usage
    if error_type:
        record["error_type"] = str(error_type)[:80]
    if attempt is not None:
        record["attempt"] = int(attempt)
    if http_status is not None:
        record["http_status"] = int(http_status)
    if wait_ms is not None:
        record["wait_ms"] = round(float(wait_ms), 3)
    calls.append(record)

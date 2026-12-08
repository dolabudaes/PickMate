from __future__ import annotations

import time
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timezone
from typing import Any, Iterator


_ACTIVE_PHASES: ContextVar[list[dict[str, Any]] | None] = ContextVar("pickmate_phase_timings", default=None)


@contextmanager
def capture_phase_timings() -> Iterator[list[dict[str, Any]]]:
    phases: list[dict[str, Any]] = []
    token = _ACTIVE_PHASES.set(phases)
    try:
        yield phases
    finally:
        _ACTIVE_PHASES.reset(token)


@contextmanager
def timed_phase(name: str, **metadata: Any) -> Iterator[None]:
    rows = _ACTIVE_PHASES.get()
    started_wall = datetime.now(timezone.utc)
    started = time.perf_counter()
    error: Exception | None = None
    try:
        yield
    except Exception as exc:
        error = exc
        raise
    finally:
        if rows is not None:
            ended_wall = datetime.now(timezone.utc)
            row = {
                "phase": name, "start_timestamp": started_wall.isoformat(),
                "end_timestamp": ended_wall.isoformat(),
                "elapsed_ms": round((time.perf_counter() - started) * 1000, 3),
                "success": error is None,
            }
            row.update({key: value for key, value in metadata.items() if value is not None})
            if error is not None:
                row.update({"error_class": type(error).__name__, "error_message": str(error)[:300]})
            rows.append(row)

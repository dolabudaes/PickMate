from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class ExecutionPolicy:
    name: str
    llm_interpretation: bool
    model_tool_planning: bool
    model_response: bool


POLICIES = {
    "deterministic": ExecutionPolicy("rule-only", False, False, False),
    "model": ExecutionPolicy("model-driven", True, True, True),
    "assist": ExecutionPolicy("hybrid-assist", True, False, False),
}


def execution_policy() -> ExecutionPolicy:
    raw = (os.getenv("PICKI_AGENT_MODE") or os.getenv("PICKI_MODE") or "").lower()
    if raw in {"mock", "deterministic"}:
        return POLICIES["deterministic"]
    if raw in {"model", "assist"}:
        return POLICIES[raw]
    configured = bool((os.getenv("PICKI_MODEL_API_KEY") or os.getenv("LLM_API_KEY")) and (os.getenv("PICKI_MODEL_BASE_URL") or os.getenv("LLM_BASE_URL")))
    return POLICIES["assist"] if configured and os.getenv("LLM_MODE", "mock") == "real" else POLICIES["deterministic"]

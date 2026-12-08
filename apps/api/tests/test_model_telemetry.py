from apps.api.app.harness.model_telemetry import capture_model_calls, model_call_budget, record_model_call, reserve_model_call


def test_capture_records_usage_and_only_allowlisted_metadata():
    with capture_model_calls() as calls:
        record_model_call(
            provider="openai-compatible",
            model="fixed-model",
            operation="interpret",
            status="success",
            latency_ms=12.5,
            usage={"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
            secret="must-not-appear",
            raw={"authorization": "Bearer hidden", "content": "private prompt"},
        )
    timestamps = {key: calls[0].pop(key) for key in ("start_timestamp", "end_timestamp")}
    assert all(value.endswith("+00:00") for value in timestamps.values())
    assert calls == [{
        "provider": "openai-compatible",
        "model": "fixed-model",
        "operation": "interpret",
        "status": "success",
        "latency_ms": 12.5,
        "usage": {"prompt_tokens": 10, "completion_tokens": 4, "total_tokens": 14},
    }]
    assert "hidden" not in repr(calls)


def test_capture_records_sanitized_error_and_nested_scopes_are_isolated():
    with capture_model_calls() as outer:
        record_model_call(provider="x", model="m", operation="answer", status="error", latency_ms=3, error_type="ReadTimeout")
        with capture_model_calls() as inner:
            record_model_call(provider="x", model="m", operation="plan", status="success", latency_ms=4, usage={})
        record_model_call(provider="x", model="m", operation="finalize", status="success", latency_ms=5, usage=None)
    assert [item["operation"] for item in outer] == ["answer", "finalize"]
    assert outer[0]["error_type"] == "ReadTimeout"
    assert [item["operation"] for item in inner] == ["plan"]


def test_calls_outside_capture_are_discarded():
    record_model_call(provider="x", model="m", operation="noop", status="success", latency_ms=1)


def test_model_call_budget_reservation_never_exceeds_cap():
    with model_call_budget(2) as budget:
        assert reserve_model_call() is True
        assert reserve_model_call() is True
        assert reserve_model_call() is False
    assert budget == {"limit": 2, "reserved": 2}


def test_capture_keeps_cached_token_usage():
    with capture_model_calls() as calls:
        record_model_call(
            provider="moonshot", model="kimi-k2.6", operation="chat", status="success",
            latency_ms=1, usage={"prompt_tokens": 10, "completion_tokens": 2,
                                 "prompt_tokens_details": {"cached_tokens": 4}},
        )
    assert calls[0]["usage"]["cached_tokens"] == 4

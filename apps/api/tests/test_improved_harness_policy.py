from apps.api.app.harness.agent_harness import should_generate_grounded_answer


def test_improved_harness_uses_deterministic_grounded_copy_for_ordinary_turn(monkeypatch):
    monkeypatch.setenv("PICKI_AGENT_MODE", "assist")
    assert should_generate_grounded_answer(use_llm=True, action_status=None) is False


def test_original_harness_keeps_existing_grounded_answer_call(monkeypatch):
    monkeypatch.setenv("PICKI_AGENT_MODE", "model")
    assert should_generate_grounded_answer(use_llm=True, action_status=None) is True


def test_action_status_skips_grounded_answer_in_all_harnesses(monkeypatch):
    monkeypatch.setenv("PICKI_AGENT_MODE", "model")
    assert should_generate_grounded_answer(use_llm=True, action_status={"kind": "save"}) is False

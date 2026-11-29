"""
Step 6a-15 (docs/phase6-plan.md 6a-15): the reasoning-effort setting of the answer and condense calls.

What is under test, with no Postgres, no Redis and no network (the chain and the wired turn are in
test_llm_chain_reasoning_effort.py and test_chat_reasoning_effort.py):
  * LLM_ANSWER_REASONING_EFFORT and LLM_CONDENSE_REASONING_EFFORT: empty by default, "", low, medium or high only;
  * the per-model capability `reasoning_effort` in models.json (set for the two Groq gpt-oss models only);
  * the start-up policy: a non-empty setting with any model of that purpose's chain lacking the capability refuses to
    start and names the setting and the model key; the two purposes never mix;
  * LLMRequest carries the value; only the Groq adapter puts it into the body (`reasoning_effort`); the
    OpenAI-compatible code used for OpenRouter and the Gemini adapter never do;
  * reasoning text never reaches a token event, with the setting on, on all 8 real recordings and on a canary stream;
  * llm_smoke and eval_chat print the values in force (names and enum values only).
"""

from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from pydantic import SecretStr, ValidationError

from app.core.config import Settings, settings
from app.llm.errors import LLMError, LLMPolicyError, ModelRegistryError
from app.llm.gemini import GeminiClient
from app.llm.groq import GroqClient
from app.llm.models import ModelRegistry, load_registry, parse_registry
from app.llm.openrouter import OpenRouterClient
from app.llm.policy import check_llm_policy, effort_for, key_problems
from app.llm.types import LLMEvent, LLMMessage, LLMRequest, LLMTimeouts, TokenEvent
from app.scripts import eval_chat as ev
from app.scripts import llm_run as run
from app.scripts import llm_smoke as smoke

pytestmark = pytest.mark.usefixtures("no_network_at_all")

APP_LLM = Path(__file__).resolve().parent.parent / "app" / "llm"
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "llm"
CANARY = "sk-canary-effort-4c1d9a7e-never-anywhere"
THOUGHT = "REASONING-CANARY-7731-the-model-thinks-about-the-secret-plan"
EFFORTS = ("low", "medium", "high")
SETTING_NAMES = ("LLM_ANSWER_REASONING_EFFORT", "LLM_CONDENSE_REASONING_EFFORT")
ALL_ENV = (
    "LLM_ANSWER_CHAIN", "LLM_CONDENSE_CHAIN", "LLM_ZDR_CONFIRMED", "LLM_ALLOW_TRAINING_PROVIDERS", "ENVIRONMENT",
    *SETTING_NAMES,
)


# ── helpers ──────────────────────────────────────────────────────────────────────────────────────────


def entry(provider: str, model_id: str, *, purposes: list[str], efforts: list[str] | None = None) -> dict[str, Any]:
    row: dict[str, Any] = {
        "provider": provider, "model_id": model_id, "purposes": purposes, "trains_on_inputs": False,
        "rpm": 10, "rpd": 100, "pinned_on": "2026-11-24",
    }
    if efforts is not None:
        row["reasoning_effort"] = efforts
    return row


def registry() -> ModelRegistry:
    return parse_registry({"schema_version": 1, "models": [
        entry("groq", "cap", purposes=["answer", "condense"], efforts=list(EFFORTS)),
        entry("groq", "cap2", purposes=["answer", "condense"], efforts=list(EFFORTS)),
        entry("groq", "low-only", purposes=["answer", "condense"], efforts=["low"]),
        entry("openrouter", "vendor/plain:free", purposes=["answer", "condense"]),
    ]})


def settings_for(monkeypatch: pytest.MonkeyPatch, **overrides: object) -> Settings:
    for name in ALL_ENV:
        monkeypatch.delenv(name, raising=False)
    return Settings(_env_file=None, ENVIRONMENT="development", **overrides)  # type: ignore[call-arg]


def problems(s: Settings) -> tuple[str, ...]:
    with pytest.raises(LLMPolicyError) as caught:
        check_llm_policy(s, registry())
    return caught.value.problems


# ── 1. the two settings ──────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("name", SETTING_NAMES)
def test_both_settings_are_empty_by_default(name: str, monkeypatch: pytest.MonkeyPatch) -> None:
    assert getattr(settings_for(monkeypatch), name) == ""


@pytest.mark.parametrize("name", SETTING_NAMES)
@pytest.mark.parametrize("value", ["", *EFFORTS])
def test_the_allowed_values_are_accepted(name: str, value: str, monkeypatch: pytest.MonkeyPatch) -> None:
    assert getattr(settings_for(monkeypatch, **{name: value}), name) == value


@pytest.mark.parametrize("name", SETTING_NAMES)
@pytest.mark.parametrize("value", ["LOW", "Low", " low", "low ", "none", "minimal", "extreme", "1", "true", "default", "low,high"])
def test_any_other_value_refuses_to_start(name: str, value: str, monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(ValidationError) as caught:
        settings_for(monkeypatch, **{name: value})
    assert name in str(caught.value)


@pytest.mark.parametrize("name", SETTING_NAMES)
def test_a_value_read_from_the_environment_is_checked_too(name: str, monkeypatch: pytest.MonkeyPatch) -> None:
    for var in ALL_ENV:
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv(name, "extreme")
    with pytest.raises(ValidationError):
        Settings(_env_file=None, ENVIRONMENT="development")  # type: ignore[call-arg]
    monkeypatch.setenv(name, "")
    assert getattr(Settings(_env_file=None, ENVIRONMENT="development"), name) == ""  # type: ignore[call-arg]


@pytest.mark.parametrize("name", SETTING_NAMES)
def test_a_value_changed_after_start_is_refused_by_the_policy_check(name: str, monkeypatch: pytest.MonkeyPatch) -> None:
    s = settings_for(monkeypatch)
    object.__setattr__(s, name, "extreme")  # what a script or a test could do: pydantic does not re-validate
    assert any(name in p for p in problems(s))


# ── 2. the capability in models.json ─────────────────────────────────────────────────────────────────


def test_a_model_without_the_key_has_no_capability() -> None:
    assert registry().get("openrouter:vendor/plain:free").reasoning_efforts == ()  # type: ignore[union-attr]


def test_the_capability_is_read_in_the_order_given() -> None:
    assert registry().get("groq:cap").reasoning_efforts == EFFORTS  # type: ignore[union-attr]
    assert registry().get("groq:low-only").reasoning_efforts == ("low",)  # type: ignore[union-attr]


@pytest.mark.parametrize("bad", [[], ["extreme"], ["low", "low"], "low", ["LOW"], [1], True, ["low", ""], {"low": True}])
def test_a_bad_capability_is_refused(bad: Any) -> None:
    row = entry("groq", "x", purposes=["answer"])
    row["reasoning_effort"] = bad
    with pytest.raises(ModelRegistryError) as caught:
        parse_registry({"schema_version": 1, "models": [row]})
    assert any("reasoning_effort" in p for p in caught.value.problems)


def test_the_shipped_registry_gives_the_capability_to_the_two_groq_gpt_oss_models_only() -> None:
    reg = load_registry()
    capable = {m.key: m.reasoning_efforts for m in reg.models if m.reasoning_efforts}
    assert capable == {
        "groq:openai/gpt-oss-120b": EFFORTS,
        "groq:openai/gpt-oss-20b": EFFORTS,
    }
    assert all(m.provider == "groq" for m in reg.models if m.reasoning_efforts)


# ── 3. the start-up policy ───────────────────────────────────────────────────────────────────────────


def test_every_unset_combination_starts(monkeypatch: pytest.MonkeyPatch) -> None:
    check_llm_policy(settings_for(monkeypatch, LLM_ANSWER_CHAIN="openrouter:vendor/plain:free,groq:cap"), registry())


@pytest.mark.parametrize(("setting", "chain_setting"), [
    ("LLM_ANSWER_REASONING_EFFORT", "LLM_ANSWER_CHAIN"), ("LLM_CONDENSE_REASONING_EFFORT", "LLM_CONDENSE_CHAIN"),
])
def test_a_model_without_the_capability_refuses_to_start_and_is_named(
    setting: str, chain_setting: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    s = settings_for(monkeypatch, **{setting: "low", chain_setting: "groq:cap,openrouter:vendor/plain:free"})
    found = problems(s)
    assert len(found) == 1
    assert setting in found[0] and "openrouter:vendor/plain:free" in found[0]
    assert "groq:cap" not in found[0]  # the capable model is not blamed


@pytest.mark.parametrize(("setting", "chain_setting"), [
    ("LLM_ANSWER_REASONING_EFFORT", "LLM_ANSWER_CHAIN"), ("LLM_CONDENSE_REASONING_EFFORT", "LLM_CONDENSE_CHAIN"),
])
def test_the_model_does_not_need_to_be_the_first_one(setting: str, chain_setting: str, monkeypatch: pytest.MonkeyPatch) -> None:
    s = settings_for(monkeypatch, **{setting: "high", chain_setting: "groq:cap,groq:cap2,openrouter:vendor/plain:free"})
    assert any("openrouter:vendor/plain:free" in p for p in problems(s))


def test_a_value_the_model_does_not_list_is_refused_too(monkeypatch: pytest.MonkeyPatch) -> None:
    s = settings_for(monkeypatch, LLM_ANSWER_REASONING_EFFORT="high", LLM_ANSWER_CHAIN="groq:cap,groq:low-only")
    found = problems(s)
    assert len(found) == 1 and "groq:low-only" in found[0] and "LLM_ANSWER_REASONING_EFFORT" in found[0]
    check_llm_policy(settings_for(monkeypatch, LLM_ANSWER_REASONING_EFFORT="low", LLM_ANSWER_CHAIN="groq:cap,groq:low-only"), registry())


def test_the_two_purposes_are_checked_separately(monkeypatch: pytest.MonkeyPatch) -> None:
    # condense effort set: only the condense chain matters. The answer chain holds a model without the capability.
    check_llm_policy(settings_for(
        monkeypatch, LLM_CONDENSE_REASONING_EFFORT="low", LLM_CONDENSE_CHAIN="groq:cap",
        LLM_ANSWER_CHAIN="openrouter:vendor/plain:free",
    ), registry())
    # and the other way round
    check_llm_policy(settings_for(
        monkeypatch, LLM_ANSWER_REASONING_EFFORT="low", LLM_ANSWER_CHAIN="groq:cap",
        LLM_CONDENSE_CHAIN="openrouter:vendor/plain:free",
    ), registry())


def test_a_setting_with_an_empty_chain_is_fine(monkeypatch: pytest.MonkeyPatch) -> None:
    check_llm_policy(settings_for(monkeypatch, LLM_ANSWER_REASONING_EFFORT="low", LLM_CONDENSE_REASONING_EFFORT="high"), registry())


def test_the_shipped_registry_accepts_the_setting_on_the_groq_models_and_not_elsewhere(monkeypatch: pytest.MonkeyPatch) -> None:
    reg = load_registry()
    check_llm_policy(settings_for(
        monkeypatch, LLM_ANSWER_REASONING_EFFORT="low", LLM_ANSWER_CHAIN="groq:openai/gpt-oss-120b,groq:openai/gpt-oss-20b",
        LLM_CONDENSE_REASONING_EFFORT="low", LLM_CONDENSE_CHAIN="groq:openai/gpt-oss-120b",
    ), reg)


def test_the_chains_per_call_check_carries_the_rule_too(monkeypatch: pytest.MonkeyPatch) -> None:
    # key_problems is what the chain runs before EVERY call, so a setting changed after start-up cannot reach a model
    reg = registry()
    s = settings_for(monkeypatch, LLM_ANSWER_REASONING_EFFORT="low")
    assert key_problems(s, reg, "groq:cap", "answer") == []
    bad = key_problems(s, reg, "openrouter:vendor/plain:free", "answer")
    assert len(bad) == 1 and "LLM_ANSWER_REASONING_EFFORT" in bad[0]
    assert key_problems(s, reg, "openrouter:vendor/plain:free", "condense") == []  # the condense setting is empty


def test_the_app_refuses_to_start_on_it(monkeypatch: pytest.MonkeyPatch) -> None:
    import app.main as app_main

    s = settings_for(monkeypatch, LLM_ANSWER_REASONING_EFFORT="low", LLM_ANSWER_CHAIN="openrouter:vendor/plain:free")
    assert app_main.check_llm_policy is check_llm_policy  # the start-up calls this one function
    with pytest.raises(LLMPolicyError):
        app_main.check_llm_policy(s, registry())


# ── 3b. what the chain will send: one function ───────────────────────────────────────────────────────


def test_effort_for_gives_the_value_only_for_the_right_purpose_and_a_capable_model(monkeypatch: pytest.MonkeyPatch) -> None:
    reg = registry()
    s = settings_for(monkeypatch, LLM_ANSWER_REASONING_EFFORT="low", LLM_CONDENSE_REASONING_EFFORT="high")
    cap, plain, low_only = reg.get("groq:cap"), reg.get("openrouter:vendor/plain:free"), reg.get("groq:low-only")
    assert cap is not None and plain is not None and low_only is not None
    assert effort_for(s, cap, "answer") == "low"
    assert effort_for(s, cap, "condense") == "high"
    assert effort_for(s, plain, "answer") is None and effort_for(s, plain, "condense") is None
    assert effort_for(s, low_only, "condense") is None  # "high" is not in its list
    assert effort_for(settings_for(monkeypatch), cap, "answer") is None  # empty: the parameter is not sent


# ── 4. the request ───────────────────────────────────────────────────────────────────────────────────


def make_req(model_key: str = "groq:openai/gpt-oss-120b", **kw: Any) -> LLMRequest:
    return LLMRequest(
        **{
            "model_key": model_key, "system": "You answer only from the sources.",
            "messages": (LLMMessage(role="user", content="What is a prop?"),), "max_output_tokens": 600,
            "timeouts": LLMTimeouts(connect=5.0, first_token=10.0, idle=15.0, total=45.0), "request_id": "req-0001", **kw,
        }
    )


def test_a_request_has_no_effort_unless_one_is_given() -> None:
    assert make_req().reasoning_effort is None


@pytest.mark.parametrize("value", EFFORTS)
def test_a_request_carries_an_allowed_effort(value: str) -> None:
    assert make_req(reasoning_effort=value).reasoning_effort == value


@pytest.mark.parametrize("value", ["", "LOW", "extreme", 1, True, b"low", ["low"]])
def test_a_request_refuses_any_other_effort(value: Any) -> None:
    with pytest.raises((ValueError, TypeError)):
        make_req(reasoning_effort=value)


# ── 5. which adapter sends it ────────────────────────────────────────────────────────────────────────

OK_BODY = (
    b'data: {"choices":[{"index":0,"delta":{"content":"Hi"},"finish_reason":null}]}\n\n'
    b'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'
    b"data: [DONE]\n\n"
)
GEMINI_BODY = b'data: {"candidates":[{"content":{"parts":[{"text":"Hi"}]},"index":0,"finishReason":"STOP"}]}\n\n'


def all_keys(value: Any) -> set[str]:
    if isinstance(value, dict):
        return set(value) | {k for v in value.values() for k in all_keys(v)}
    if isinstance(value, list):
        return {k for v in value for k in all_keys(v)}
    return set()


async def sent_body(client_cls: type, model_key: str, req: LLMRequest, payload: bytes = OK_BODY) -> dict[str, Any]:
    bodies: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, content=payload, headers={"content-type": "text/event-stream"})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        client = client_cls(api_key=SecretStr(CANARY), http=http)
        async for _ in client.stream(req):
            pass
    assert len(bodies) == 1
    return bodies[0]


@pytest.mark.parametrize("value", EFFORTS)
async def test_the_groq_adapter_sends_the_effort_as_its_request_field(value: str) -> None:
    body = await sent_body(GroqClient, "groq:openai/gpt-oss-120b", make_req(reasoning_effort=value))
    assert body["reasoning_effort"] == value
    assert set(body) == {"model", "messages", "max_completion_tokens", "temperature", "stream", "reasoning_effort"}


async def test_the_groq_adapter_sends_nothing_when_there_is_no_effort() -> None:
    body = await sent_body(GroqClient, "groq:openai/gpt-oss-120b", make_req())
    assert set(body) == {"model", "messages", "max_completion_tokens", "temperature", "stream"}
    assert "reasoning" not in json.dumps(body).lower().replace("reasoning_effort", "")  # nothing about reasoning at all


@pytest.mark.parametrize("value", EFFORTS)
async def test_the_openai_compatible_adapter_never_sends_it(value: str) -> None:
    body = await sent_body(OpenRouterClient, "openrouter:openai/gpt-oss-120b", make_req("openrouter:openai/gpt-oss-120b", reasoning_effort=value))
    assert "reasoning_effort" not in all_keys(body) and "reasoning" not in all_keys(body)
    assert value not in [v for v in body.values() if isinstance(v, str)]
    assert set(body) == {"model", "messages", "max_completion_tokens", "temperature", "stream", "provider"}


@pytest.mark.parametrize("value", EFFORTS)
async def test_the_gemini_adapter_never_sends_it(value: str) -> None:
    body = await sent_body(GeminiClient, "gemini:gemini-3.5-flash-lite", make_req("gemini:gemini-3.5-flash-lite", reasoning_effort=value), GEMINI_BODY)
    assert not {"reasoning_effort", "reasoning", "thinkingConfig", "thinking_budget"} & all_keys(body)
    assert set(body) == {"systemInstruction", "contents", "generationConfig"}


def test_only_the_groq_adapter_and_the_policy_code_name_the_field() -> None:
    # A source scan: the shared OpenAI-compatible code, the transport and the other adapters never mention it.
    for name in ("openai_compat.py", "openrouter.py", "gemini.py", "transport.py", "sse.py", "errmap.py", "fake.py"):
        assert "reasoning_effort" not in (APP_LLM / name).read_text(encoding="utf-8"), name
    assert 'body["reasoning_effort"]' in (APP_LLM / "groq.py").read_text(encoding="utf-8") or '"reasoning_effort"' in (
        APP_LLM / "groq.py"
    ).read_text(encoding="utf-8")


# ── 6. reasoning text never reaches the output ───────────────────────────────────────────────────────

RECORDINGS = sorted(FIXTURES.glob("recorded_groq_*.sse"))


def reasoning_of(raw: bytes) -> str:
    """The test's own reader: every delta.reasoning of a recording, joined."""
    parts: list[str] = []
    for line in raw.decode("utf-8").split("\n"):
        if line.startswith("data:") and line[5:].strip() != "[DONE]":
            for choice in json.loads(line[5:]).get("choices", []):
                text = choice.get("delta", {}).get("reasoning")
                if text:
                    parts.append(text)
    return "".join(parts)


async def events_of(raw: bytes, req: LLMRequest) -> tuple[list[LLMEvent], dict[str, Any], LLMError | None]:
    bodies: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, content=raw, headers={"content-type": "text/event-stream"})

    events: list[LLMEvent] = []
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        try:
            async for event in GroqClient(api_key=SecretStr(CANARY), http=http).stream(req):
                events.append(event)
        except LLMError as exc:
            return events, bodies[0], exc
    return events, bodies[0], None


@pytest.mark.parametrize("path", RECORDINGS, ids=lambda p: p.stem.removeprefix("recorded_groq_openai_gpt-oss-"))
@pytest.mark.parametrize("effort", EFFORTS)
async def test_with_the_setting_on_no_reasoning_of_a_real_stream_reaches_the_output(path: Path, effort: str) -> None:
    raw = path.read_bytes()
    thinking = reasoning_of(raw)
    assert len(thinking) >= 20, "the recording has no reasoning: this test would prove nothing"
    events, body, error = await events_of(raw, make_req(reasoning_effort=effort))
    assert error is None and body["reasoning_effort"] == effort
    answer = "".join(e.text for e in events if isinstance(e, TokenEvent))
    assert thinking not in answer and thinking[:40] not in answer
    assert "".join(repr(e) for e in events).find(thinking[:40]) == -1  # not in any event's repr either


async def test_a_canary_in_every_reasoning_field_reaches_no_event_and_no_log(caplog: pytest.LogCaptureFixture) -> None:
    from structlog.testing import capture_logs

    raw = (
        b'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n'
        + b'data: {"choices":[{"index":0,"delta":{"reasoning":"' + THOUGHT.encode() + b'","reasoning_content":"' + THOUGHT.encode() + b'","channel":"analysis"},"finish_reason":null}]}' + b"\n\n"
        + b'data: {"choices":[{"index":0,"delta":{"content":"Answer"},"finish_reason":null}]}\n\n'
        + b'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":50}}\n\n'
        + b"data: [DONE]\n\n"
    )
    with capture_logs() as logs, caplog.at_level("DEBUG"):
        events, _, error = await events_of(raw, make_req(reasoning_effort="low"))
    assert error is None
    assert "".join(e.text for e in events if isinstance(e, TokenEvent)) == "Answer"
    assert THOUGHT not in repr(events) and THOUGHT not in repr(logs) and THOUGHT not in caplog.text


# ── 7. llm_smoke and eval_chat print what was in force ──────────────────────────────────────────────


class StubChain:
    """What the scripts need of a chain. It remembers the effort settings as they are at the moment of each call."""

    def __init__(self) -> None:
        self.seen: list[tuple[str, str, str]] = []

    def answer_stream(self, purpose: str, req: LLMRequest, tenant_ctx: object) -> AsyncIterator[LLMEvent]:
        self.seen.append((purpose, settings.LLM_ANSWER_REASONING_EFFORT, settings.LLM_CONDENSE_REASONING_EFFORT))
        raise AssertionError("a dry run must not call the chain")


@pytest.fixture
def dev(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    monkeypatch.setattr(settings, "LLM_ANSWER_CHAIN", "")
    monkeypatch.setattr(settings, "GROQ_API_KEY", SecretStr(CANARY))
    monkeypatch.delenv(run.RECORD_ENV, raising=False)


def effort_line(out: str) -> str:
    lines = [line for line in out.splitlines() if "REASONING_EFFORT" in line]
    assert len(lines) == 1, out
    return lines[0]


@pytest.mark.parametrize(("answer", "condense", "answer_shown", "condense_shown"), [
    ("", "", "none", "none"), ("low", "", "low", "none"), ("", "medium", "none", "medium"), ("high", "low", "high", "low"),
])
async def test_llm_smoke_prints_both_values_before_anything_is_sent(
    answer: str, condense: str, answer_shown: str, condense_shown: str, dev: None, tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(settings, "LLM_ANSWER_REASONING_EFFORT", answer)
    monkeypatch.setattr(settings, "LLM_CONDENSE_REASONING_EFFORT", condense)
    args = smoke.parse_args(["--model", "groq:openai/gpt-oss-120b", "--lang", "en", "--out", str(tmp_path), "--pause", "0"])  # no --yes
    assert await smoke.run_smoke(args, chain=StubChain()) == 0
    out = capsys.readouterr().out
    line = effort_line(out)
    assert f"LLM_ANSWER_REASONING_EFFORT={answer_shown}" in line and f"LLM_CONDENSE_REASONING_EFFORT={condense_shown}" in line
    assert out.index(line) < out.index("--yes")  # at the start, before the estimate and the prompt to confirm
    assert CANARY not in out and "gsk_" not in out


@pytest.mark.parametrize(("answer", "condense", "answer_shown", "condense_shown"), [("", "", "none", "none"), ("low", "high", "low", "high")])
async def test_eval_chat_prints_both_values_before_anything_is_sent(
    answer: str, condense: str, answer_shown: str, condense_shown: str, dev: None, tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(settings, "LLM_ANSWER_REASONING_EFFORT", answer)
    monkeypatch.setattr(settings, "LLM_CONDENSE_REASONING_EFFORT", condense)
    args = ev.parse_args(["--model", "groq:openai/gpt-oss-120b", "--lang", "en", "--out", str(tmp_path), "--pause", "0"])
    assert await ev.run_eval(args, chain=StubChain()) == 0
    out = capsys.readouterr().out
    line = effort_line(out)
    assert f"LLM_ANSWER_REASONING_EFFORT={answer_shown}" in line and f"LLM_CONDENSE_REASONING_EFFORT={condense_shown}" in line
    assert CANARY not in out


def test_the_printed_line_holds_names_and_enum_values_only(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "LLM_ANSWER_REASONING_EFFORT", "medium")
    monkeypatch.setattr(settings, "LLM_CONDENSE_REASONING_EFFORT", "")
    text = run.effort_line(settings)
    assert re.fullmatch(r"[A-Za-z0-9_=,;:()./ -]+", text), text
    assert "LLM_ANSWER_REASONING_EFFORT=medium" in text and "LLM_CONDENSE_REASONING_EFFORT=none" in text


async def test_the_condense_probe_sends_the_condense_effort_not_the_answer_one_and_puts_both_back(
    dev: None, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # llm_smoke --condense goes through the one-model ANSWER chain (6a-13b, decision 2). The chain picks the effort
    # by purpose, so the probe applies the CONDENSE setting for its run; otherwise the owner's condense before/after
    # run would measure the answer setting.
    from app.llm.fake import FakeLLM, Script
    from app.llm.types import UsageEvent

    monkeypatch.setattr(settings, "LLM_ANSWER_REASONING_EFFORT", "high")
    monkeypatch.setattr(settings, "LLM_CONDENSE_REASONING_EFFORT", "low")
    fake = FakeLLM(default=Script(tokens=("a standalone question",), usage=UsageEvent(100, 20, False)))
    seen: list[tuple[str, str]] = []

    class Chain:
        def answer_stream(self, purpose: str, req: LLMRequest, tenant_ctx: object) -> AsyncIterator[LLMEvent]:
            seen.append((purpose, settings.LLM_ANSWER_REASONING_EFFORT))
            return fake.stream(req)

    async def no_cooldown(key: str) -> float:
        return 0.0

    async def no_sleep(seconds: float) -> None:
        return None

    args = smoke.parse_args(["--model", "groq:openai/gpt-oss-120b", "--lang", "en", "--out", str(tmp_path), "--pause", "0", "--yes", "--condense", "--count", "2"])
    assert await smoke.run_smoke(args, chain=Chain(), sleep=no_sleep, cooldown_remaining_s=no_cooldown) == 0
    assert seen and all(value == "low" for _, value in seen)
    assert settings.LLM_ANSWER_REASONING_EFFORT == "high" and settings.LLM_CONDENSE_REASONING_EFFORT == "low"  # put back


async def test_the_answer_probe_and_eval_chat_keep_the_answer_effort(dev: None, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.llm.fake import FakeLLM, Script
    from app.llm.types import UsageEvent

    monkeypatch.setattr(settings, "LLM_ANSWER_REASONING_EFFORT", "high")
    monkeypatch.setattr(settings, "LLM_CONDENSE_REASONING_EFFORT", "low")
    fake = FakeLLM(default=Script(tokens=("NOT_IN_SOURCES",), usage=UsageEvent(100, 20, False)))
    seen: list[str] = []

    class Chain:
        def answer_stream(self, purpose: str, req: LLMRequest, tenant_ctx: object) -> AsyncIterator[LLMEvent]:
            seen.append(settings.LLM_ANSWER_REASONING_EFFORT)
            return fake.stream(req)

    async def no_cooldown(key: str) -> float:
        return 0.0

    async def no_sleep(seconds: float) -> None:
        return None

    s_args = smoke.parse_args(["--model", "groq:openai/gpt-oss-120b", "--lang", "en", "--out", str(tmp_path / "s"), "--pause", "0", "--yes", "--count", "1"])
    await smoke.run_smoke(s_args, chain=Chain(), sleep=no_sleep, cooldown_remaining_s=no_cooldown)
    e_args = ev.parse_args(["--model", "groq:openai/gpt-oss-120b", "--lang", "en", "--out", str(tmp_path / "e"), "--pause", "0", "--yes", "--count", "1"])
    await ev.run_eval(e_args, chain=Chain(), sleep=no_sleep, cooldown_remaining_s=no_cooldown)
    assert seen == ["high", "high"]

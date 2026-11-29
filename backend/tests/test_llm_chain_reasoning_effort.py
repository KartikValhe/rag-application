"""
Step 6a-15 (docs/phase6-plan.md 6a-15): the reasoning effort in the chain, on the test Redis with FakeLLM.

The chain is the one place that puts the effort into the request, chosen by the PURPOSE of the call:
  * an answer call carries LLM_ANSWER_REASONING_EFFORT, a condense call LLM_CONDENSE_REASONING_EFFORT, never the other
    one, and a value a caller put on the request is replaced (it cannot push an effort the settings do not allow);
  * a model without the capability in models.json never gets the parameter (it is skipped like any key the policy
    refuses, so a setting changed after start-up cannot reach it);
  * the retry and a fallback model carry the effort too;
  * the `llm_attempt` log line has the field `reasoning_effort`: the enum value, or "none";
  * the token window is NOT touched by the setting: the reservation is the same with and without it.
"""

from __future__ import annotations

import dataclasses
import uuid
from collections.abc import AsyncIterator, Sequence
from typing import Any

import pytest
from structlog.testing import capture_logs

from app.core.config import Settings
from app.core.slots import SlotManager
from app.llm.breaker import Breaker, Cooldowns
from app.llm.chain import LLMChain, LLMChainExhausted, TenantLLMContext
from app.llm.errors import LLMUnavailable
from app.llm.fake import FakeLLM, Script
from app.llm.models import ModelRegistry, load_registry, parse_registry
from app.llm.tpm import TpmWindow
from app.llm.types import LLMEvent, LLMMessage, LLMRequest, LLMTimeouts, UsageEvent
from app.services import llm_budget
from tests.fixtures.llm_chain import FakeClock, clean_llm_keys  # noqa: F401  (pytest fixture)

pytestmark = pytest.mark.usefixtures("clean_llm_keys")

TENANT = TenantLLMContext(tenant_id=uuid.UUID("7a1b2c3d-0000-4000-8000-00000000beef"))
EFFORTS = ("low", "medium", "high")
LOGGED = {"none", "low", "medium", "high"}


@pytest.fixture
def uid() -> str:
    return uuid.uuid4().hex[:10]


@pytest.fixture
def keys(uid: str) -> dict[str, str]:
    # A and B can reason; N cannot (no `reasoning_effort` in its models.json entry)
    return {"A": f"groq:a-{uid}", "B": f"groq:b-{uid}", "N": f"openrouter:n-{uid}"}


@pytest.fixture
def clock() -> FakeClock:
    return FakeClock()


def registry(keys: dict[str, str], *, tpm: int | None = None) -> ModelRegistry:
    rows = []
    for name, key in keys.items():
        provider, model_id = key.split(":", 1)
        row: dict[str, Any] = {
            "provider": provider, "model_id": model_id, "purposes": ["answer", "condense"], "trains_on_inputs": False,
            "rpm": 100, "rpd": 1000, "pinned_on": "2026-11-24",
        }
        if name != "N":
            row["reasoning_effort"] = list(EFFORTS)
        if tpm is not None and name == "A":
            row["tpm"] = tpm
        rows.append(row)
    return parse_registry({"schema_version": 1, "models": rows})


def make_settings(answer: Sequence[str] = (), condense: Sequence[str] = (), *, answer_effort: str = "", condense_effort: str = "") -> Settings:
    return Settings(  # type: ignore[call-arg]
        _env_file=None, ENVIRONMENT="development", LLM_ANSWER_CHAIN=",".join(answer), LLM_CONDENSE_CHAIN=",".join(condense),
        LLM_ZDR_CONFIRMED=False, LLM_ALLOW_TRAINING_PROVIDERS=False,
        LLM_ANSWER_REASONING_EFFORT=answer_effort, LLM_CONDENSE_REASONING_EFFORT=condense_effort,
    )


def request(**overrides: Any) -> LLMRequest:
    fields: dict[str, Any] = {
        "model_key": "chain:any", "system": "You are a careful tutor.",
        "messages": (LLMMessage(role="user", content="What is osmosis?"),), "max_output_tokens": 1000,
        "timeouts": LLMTimeouts(connect=5, first_token=10, idle=15, total=45), "request_id": "req-0001",
    }
    fields.update(overrides)
    return LLMRequest(**fields)


def ok(*tokens: str) -> Script:
    return Script(tokens=tokens or ("Hello", " world"), usage=UsageEvent(prompt_tokens=11, completion_tokens=2, estimated=False))


def build(clock: FakeClock, settings_: Settings, reg: ModelRegistry, client: Any) -> LLMChain:
    return LLMChain(
        clients={"groq": client, "openrouter": client, "gemini": client}, registry=reg, settings=settings_,
        slots=SlotManager(), breaker=Breaker(now_ms=clock.now_ms), cooldowns=Cooldowns(now_ms=clock.now_ms),
        clock=clock.monotonic, sleep=clock.sleep, jitter=lambda: 1.25, tpm=TpmWindow(now_ms=clock.now_ms),
    )


async def collect(stream: AsyncIterator[LLMEvent]) -> list[LLMEvent]:
    return [event async for event in stream]


def efforts_sent(fake: FakeLLM) -> list[str | None]:
    return [call.reasoning_effort for call in fake.calls]


# ── the purpose picks the setting ────────────────────────────────────────────────────────────────────


async def test_an_answer_call_carries_the_answer_effort_and_a_condense_call_the_condense_effort(clock: FakeClock, keys: dict[str, str]) -> None:
    fake = FakeLLM(default=ok())
    s = make_settings([keys["A"]], [keys["A"]], answer_effort="low", condense_effort="high")
    chain = build(clock, s, registry(keys), fake)
    await collect(chain.answer_stream("answer", request(), TENANT))
    await collect(chain.answer_stream("condense", request(), TENANT))
    assert efforts_sent(fake) == ["low", "high"]


@pytest.mark.parametrize(("answer_effort", "condense_effort", "expected"), [
    ("low", "", ["low", None]),      # the answer setting does not leak into a condense call
    ("", "medium", [None, "medium"]),  # and the condense setting does not leak into an answer call
    ("", "", [None, None]),          # empty: the parameter is not sent at all
    ("high", "high", ["high", "high"]),
])
async def test_the_two_settings_never_leak_into_each_other(
    answer_effort: str, condense_effort: str, expected: list[str | None], clock: FakeClock, keys: dict[str, str]
) -> None:
    fake = FakeLLM(default=ok())
    s = make_settings([keys["A"]], [keys["A"]], answer_effort=answer_effort, condense_effort=condense_effort)
    chain = build(clock, s, registry(keys), fake)
    await collect(chain.answer_stream("answer", request(), TENANT))
    await collect(chain.answer_stream("condense", request(), TENANT))
    assert efforts_sent(fake) == expected


@pytest.mark.parametrize("purpose", ["answer", "condense"])
async def test_a_value_the_caller_put_on_the_request_is_replaced_by_the_setting(purpose: str, clock: FakeClock, keys: dict[str, str]) -> None:
    fake = FakeLLM(default=ok())
    chain = build(clock, make_settings([keys["A"]], [keys["A"]]), registry(keys), fake)  # both settings empty
    await collect(chain.answer_stream(purpose, request(reasoning_effort="high"), TENANT))  # type: ignore[arg-type]
    assert efforts_sent(fake) == [None]
    fake = FakeLLM(default=ok())
    chain = build(clock, make_settings([keys["A"]], [keys["A"]], answer_effort="low", condense_effort="low"), registry(keys), fake)
    await collect(chain.answer_stream(purpose, request(reasoning_effort="high"), TENANT))  # type: ignore[arg-type]
    assert efforts_sent(fake) == ["low"]


async def test_the_callers_request_object_is_not_changed(clock: FakeClock, keys: dict[str, str]) -> None:
    fake = FakeLLM(default=ok())
    chain = build(clock, make_settings([keys["A"]], answer_effort="low"), registry(keys), fake)
    req = request()
    await collect(chain.answer_stream("answer", req, TENANT))
    assert req.reasoning_effort is None and efforts_sent(fake) == ["low"]


async def test_everything_else_of_the_request_is_sent_unchanged(clock: FakeClock, keys: dict[str, str]) -> None:
    fake = FakeLLM(default=ok())
    chain = build(clock, make_settings([keys["A"]], answer_effort="low"), registry(keys), fake)
    req = request()
    await collect(chain.answer_stream("answer", req, TENANT))
    sent = fake.calls[0]
    assert dataclasses.replace(sent, model_key=req.model_key, reasoning_effort=None, timeouts=req.timeouts) == req
    assert sent.max_output_tokens == req.max_output_tokens and sent.temperature == req.temperature


# ── a model without the capability never gets it ─────────────────────────────────────────────────────


async def test_a_model_without_the_capability_is_never_called_while_an_effort_is_set(clock: FakeClock, keys: dict[str, str]) -> None:
    # start-up would have refused this chain; here the setting was changed after start, and the per-call check holds
    fake = FakeLLM(default=ok())
    chain = build(clock, make_settings([keys["N"], keys["A"]], answer_effort="low"), registry(keys), fake)
    stream = chain.answer_stream("answer", request(), TENANT)
    await collect(stream)
    assert stream.model_key == keys["A"] and efforts_sent(fake) == ["low"] and fake.call_count == 1
    assert [(a.model_key, a.result) for a in stream.attempts] == [(keys["N"], "not_allowed"), (keys["A"], "ok")]


async def test_a_chain_of_models_without_the_capability_sends_nothing_at_all(clock: FakeClock, keys: dict[str, str]) -> None:
    fake = FakeLLM(default=ok())
    chain = build(clock, make_settings([keys["N"]], answer_effort="low"), registry(keys), fake)
    with pytest.raises(LLMChainExhausted):
        await collect(chain.answer_stream("answer", request(), TENANT))
    assert fake.call_count == 0


async def test_a_model_without_the_capability_works_as_before_when_the_setting_is_empty(clock: FakeClock, keys: dict[str, str]) -> None:
    fake = FakeLLM(default=ok())
    chain = build(clock, make_settings([keys["N"]]), registry(keys), fake)
    await collect(chain.answer_stream("answer", request(), TENANT))
    assert efforts_sent(fake) == [None]


async def test_the_effort_of_one_purpose_does_not_block_the_other_purposes_models(clock: FakeClock, keys: dict[str, str]) -> None:
    # condense effort set, the condense chain has only capable models; the answer chain holds N and must still work
    fake = FakeLLM(default=ok())
    s = make_settings([keys["N"]], [keys["A"]], condense_effort="low")
    chain = build(clock, s, registry(keys), fake)
    await collect(chain.answer_stream("answer", request(), TENANT))
    await collect(chain.answer_stream("condense", request(), TENANT))
    assert efforts_sent(fake) == [None, "low"]


# ── retry and fallback ───────────────────────────────────────────────────────────────────────────────


async def test_the_retry_and_the_fallback_model_carry_the_effort_too(clock: FakeClock, keys: dict[str, str]) -> None:
    fake = FakeLLM([Script(error=LLMUnavailable(provider="groq")), Script(error=LLMUnavailable(provider="groq")), ok()])
    chain = build(clock, make_settings([keys["A"], keys["B"]], answer_effort="medium"), registry(keys), fake)
    stream = chain.answer_stream("answer", request(), TENANT)
    await collect(stream)
    assert [c.model_key for c in fake.calls] == [keys["A"], keys["A"], keys["B"]]  # A, A's one retry, then B
    assert efforts_sent(fake) == ["medium", "medium", "medium"]


# ── the log line ─────────────────────────────────────────────────────────────────────────────────────


def attempts_logged(logs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [entry for entry in logs if entry["event"] == "llm_attempt"]


@pytest.mark.parametrize(("effort", "shown"), [("low", "low"), ("medium", "medium"), ("high", "high"), ("", "none")])
async def test_the_attempt_line_carries_the_effort_or_none(effort: str, shown: str, clock: FakeClock, keys: dict[str, str]) -> None:
    fake = FakeLLM(default=ok())
    chain = build(clock, make_settings([keys["A"]], answer_effort=effort), registry(keys), fake)
    with capture_logs() as logs:
        await collect(chain.answer_stream("answer", request(), TENANT))
    lines = attempts_logged(logs)
    assert [(line["result"], line["reasoning_effort"]) for line in lines] == [("ok", shown)]


async def test_a_skipped_model_logs_none_because_nothing_was_sent(clock: FakeClock, keys: dict[str, str]) -> None:
    fake = FakeLLM(default=ok())
    chain = build(clock, make_settings([keys["N"], keys["A"]], answer_effort="high"), registry(keys), fake)
    with capture_logs() as logs:
        await collect(chain.answer_stream("answer", request(), TENANT))
    assert [(line["result"], line["reasoning_effort"]) for line in attempts_logged(logs)] == [("not_allowed", "none"), ("ok", "high")]


async def test_a_failed_attempt_logs_the_effort_that_was_sent(clock: FakeClock, keys: dict[str, str]) -> None:
    fake = FakeLLM([Script(error=LLMUnavailable(provider="groq")), ok()])
    chain = build(clock, make_settings([keys["A"]], answer_effort="low"), registry(keys), fake)
    with capture_logs() as logs:
        await collect(chain.answer_stream("answer", request(), TENANT))
    assert [(line["result"], line["reasoning_effort"]) for line in attempts_logged(logs)] == [("unavailable", "low"), ("ok", "low")]


async def test_the_log_holds_the_enum_value_only_no_text_and_no_request_body(clock: FakeClock, keys: dict[str, str]) -> None:
    fake = FakeLLM(default=ok("PROMPT-ANSWER-CANARY"))
    chain = build(clock, make_settings([keys["A"]], answer_effort="low"), registry(keys), fake)
    with capture_logs() as logs:
        await collect(chain.answer_stream("answer", request(system="SYSTEM-CANARY"), TENANT))
    assert {line["reasoning_effort"] for line in attempts_logged(logs)} <= LOGGED
    assert "SYSTEM-CANARY" not in repr(logs) and "PROMPT-ANSWER-CANARY" not in repr(logs) and "osmosis" not in repr(logs)


# ── the token window is not touched ──────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("effort", ["", "low", "high"])
async def test_the_token_reservation_is_the_same_with_and_without_the_effort(effort: str, clock: FakeClock, keys: dict[str, str]) -> None:
    req = request()
    weight = llm_budget.reservation_amount(req)
    assert llm_budget.reservation_amount(dataclasses.replace(req, reasoning_effort="low")) == weight  # the formula ignores it
    fake = FakeLLM(default=ok())
    chain = build(clock, make_settings([keys["A"]], answer_effort=effort), registry(keys, tpm=8000), fake)
    with capture_logs() as logs:
        await collect(chain.answer_stream("answer", req, TENANT))
    settled = [line for line in logs if line["event"] == "llm_tpm_settled"]
    assert len(settled) == 1 and settled[0]["reserved"] == weight == 1014 and settled[0]["used"] == 13


# ── the shipped registry ─────────────────────────────────────────────────────────────────────────────


async def test_the_shipped_120b_gets_the_effort_on_both_purposes(clock: FakeClock) -> None:
    model = "groq:openai/gpt-oss-120b"
    fake = FakeLLM(default=ok())
    s = make_settings([model], [model], answer_effort="low", condense_effort="medium")
    chain = build(clock, s, load_registry(), fake)
    await collect(chain.answer_stream("answer", request(), TENANT))
    await collect(chain.answer_stream("condense", request(), TENANT))
    assert efforts_sent(fake) == ["low", "medium"]

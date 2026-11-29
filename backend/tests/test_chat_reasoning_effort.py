"""
tests/test_chat_reasoning_effort.py
───────────────────────────────────
Step 6a-15 (docs/phase6-plan.md 6a-15): the reasoning effort through the WIRED RAG turn, with the REAL Groq adapter and
the real chain replaying the 8 real recordings (they carry `delta.reasoning`) and one stream built here around a canary.

Rules checked:
  - with LLM_ANSWER_REASONING_EFFORT set, the one request body that leaves the adapter has `reasoning_effort`; with it
    empty the body is exactly today's, byte for byte in its keys;
  - the setting never changes the token window or the daily budget: the reservation and the settled counts are the same;
  - the hidden reasoning text reaches nothing a student or an operator can see: not a token event, not the replace
    event, not the stored answer, not a log record (captured at DEBUG, as production renders them), not an audit row.
    (Before 6a-15 only the adapter-level tests proved this; this is the end-to-end proof, now with the setting on.)
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.llm.groq import GroqClient
from tests.fixtures.academic_world import AcademicWorld
from tests.fixtures.chat_world import conversation, rows
from tests.fixtures.rag_world import (
    KEY_CANARY,
    ObservedProvider,
    RagSwitch,
    RecordingClient,
    rag_fixture,  # noqa: F401  (the `rag` pytest fixture)
    read_recording,
    recording_path,
    seed_in_scope,
    tenant_tokens,
)
from tests.security.chat_leak_assertions import (
    all_logs,
    assert_logs_clean,
    assert_no_canary,
    audit_texts,
)
from tests.test_chat_rag import MR_QUESTION, QUESTION, REFUSAL_EN, ask, client_text, tokens_of

pytestmark = pytest.mark.usefixtures("fixed_clock")

THOUGHT = "REASONING-CANARY-8842-the-hidden-plan-must-stay-hidden"
STANDARD_KEYS = {"model", "messages", "max_completion_tokens", "temperature", "stream"}

CASES = [
    ("120b_en_answerable", QUESTION), ("120b_mr_answerable", MR_QUESTION),
    ("120b_en_near_topic", QUESTION), ("120b_mr_near_topic", MR_QUESTION),
    ("20b_en_answerable", QUESTION), ("20b_mr_near_topic", MR_QUESTION),
]


@pytest.fixture
async def material(academic_world: AcademicWorld, raw_db: AsyncSession) -> Any:
    return await seed_in_scope(raw_db, academic_world.a)


def reasoning_of(name: str) -> str:
    """The test's own reader of a recording: every delta.reasoning, joined."""
    parts: list[str] = []
    for line in recording_path(name).read_text(encoding="utf-8").split("\n"):
        if line.startswith("data:") and line[5:].strip() != "[DONE]":
            for choice in json.loads(line[5:]).get("choices", []):
                text = choice.get("delta", {}).get("reasoning")
                if text:
                    parts.append(text)
    return "".join(parts)


def canary_stream(visible: tuple[str, ...], *, prompt: int = 900, completion: int = 400) -> bytes:
    """A Groq stream whose hidden reasoning is the canary, then the visible text, then the usage (reasoning counted)."""
    def chunk(delta: dict[str, Any], finish: str | None = None, **extra: Any) -> bytes:
        payload = {"choices": [{"index": 0, "delta": delta, "finish_reason": finish}], **extra}
        return b"data: " + json.dumps(payload).encode() + b"\n\n"

    out = chunk({"role": "assistant", "content": ""})
    for piece in THOUGHT.split("-"):
        out += chunk({"reasoning": piece + "-", "reasoning_content": piece + "-", "channel": "analysis"})
    for piece in visible:
        out += chunk({"content": piece})
    out += chunk({}, "stop", x_groq={"usage": {"prompt_tokens": prompt, "completion_tokens": completion}})
    return out + b"data: [DONE]\n\n"


def use_stream(rag: RagSwitch, raw: bytes) -> RecordingClient:
    bodies: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, content=raw, headers={"content-type": "text/event-stream"})

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    rag._http.append(http)  # noqa: SLF001  (closed by the fixture)
    client = GroqClient(api_key=SecretStr(KEY_CANARY), http=http)
    rag.use(ObservedProvider(client))
    return RecordingClient(client, http, bodies)


# ── the request ───────────────────────────────────────────────────────────────


@pytest.mark.parametrize(("name", "question"), CASES[:2])
@pytest.mark.parametrize("effort", ["low", "medium", "high"])
async def test_the_setting_reaches_the_one_request_body(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, material: Any,
    monkeypatch: pytest.MonkeyPatch, name: str, question: str, effort: str,
) -> None:
    monkeypatch.setattr(settings, "LLM_ANSWER_REASONING_EFFORT", effort)
    w = academic_world.a
    rec = rag.use_recording(name)
    conv = await conversation(raw_db, w, w.s1)
    await ask(w, w.s1, conv.id, question)
    assert len(rec.bodies) == 1
    assert rec.bodies[0]["reasoning_effort"] == effort
    assert set(rec.bodies[0]) == STANDARD_KEYS | {"reasoning_effort"}
    assert KEY_CANARY not in json.dumps(rec.bodies[0])


@pytest.mark.parametrize(("name", "question"), CASES[:2])
async def test_with_the_setting_empty_the_body_is_exactly_todays(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, material: Any, name: str, question: str
) -> None:
    assert settings.LLM_ANSWER_REASONING_EFFORT == ""  # the default
    w = academic_world.a
    rec = rag.use_recording(name)
    conv = await conversation(raw_db, w, w.s1)
    await ask(w, w.s1, conv.id, question)
    assert len(rec.bodies) == 1 and set(rec.bodies[0]) == STANDARD_KEYS


async def test_the_condense_setting_never_reaches_an_answer_request(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, material: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "LLM_CONDENSE_REASONING_EFFORT", "high")  # answer setting stays empty
    w = academic_world.a
    rec = rag.use_recording("120b_en_answerable")
    conv = await conversation(raw_db, w, w.s1)
    await ask(w, w.s1, conv.id, QUESTION)
    assert len(rec.bodies) == 1 and set(rec.bodies[0]) == STANDARD_KEYS


# ── the budget and the window do not move ─────────────────────────────────────


@pytest.mark.parametrize("effort", ["", "low"])
async def test_the_budget_counts_the_reported_usage_whatever_the_setting(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, material: Any,
    monkeypatch: pytest.MonkeyPatch, effort: str,
) -> None:
    monkeypatch.setattr(settings, "LLM_ANSWER_REASONING_EFFORT", effort)
    w = academic_world.a
    name = "120b_en_answerable"
    rec = read_recording(name)
    rag.use_recording(name)
    conv = await conversation(raw_db, w, w.s1)
    await ask(w, w.s1, conv.id, QUESTION)
    _, answer = await rows(raw_db, conv.id)
    assert (answer.prompt_tokens, answer.completion_tokens) == rec.usage  # hidden reasoning is in the reported count
    assert await tenant_tokens(w.id) == sum(rec.usage)
    assert rag.provider is not None
    sent = rag.provider.requests[0]
    assert sent.max_output_tokens == settings.CHAT_MAX_OUTPUT_TOKENS  # the cap is not touched by the setting


# ── reasoning never reaches a student or an operator ──────────────────────────


@pytest.mark.parametrize(("name", "question"), CASES)
@pytest.mark.parametrize("effort", ["", "low"])
async def test_the_reasoning_of_a_real_stream_reaches_nothing_visible(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, material: Any,
    monkeypatch: pytest.MonkeyPatch, name: str, question: str, effort: str,
) -> None:
    monkeypatch.setattr(settings, "LLM_ANSWER_REASONING_EFFORT", effort)
    w = academic_world.a
    thinking = reasoning_of(name)
    assert len(thinking) >= 20, "the recording has no reasoning: this test would prove nothing"
    canaries = {"reasoning": thinking, "reasoning_start": thinking[:40]}
    rag.use_recording(name)
    conv = await conversation(raw_db, w, w.s1)
    with all_logs() as sink:
        result = await ask(w, w.s1, conv.id, question)
    _, answer = await rows(raw_db, conv.id)
    assert_no_canary("sse body", [result.body.decode()], canaries)
    assert_no_canary("token text", [tokens_of(result), client_text(result)], canaries)
    assert_no_canary("stored answer", [answer.content], canaries)
    assert_logs_clean("logs", sink, canaries)
    assert_no_canary("audit rows", await audit_texts(raw_db, [w.id]), canaries)
    assert {e.name for e in result.events} <= {"meta", "token", "replace", "citations", "done"}


@pytest.mark.parametrize("effort", ["", "low"])
async def test_a_canary_in_the_reasoning_of_an_answered_turn_reaches_nothing_visible(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, material: Any,
    monkeypatch: pytest.MonkeyPatch, effort: str,
) -> None:
    monkeypatch.setattr(settings, "LLM_ANSWER_REASONING_EFFORT", effort)
    w = academic_world.a
    rec = use_stream(rag, canary_stream(("ANSWERABLE\n", "A prop is an input [S1].")))
    conv = await conversation(raw_db, w, w.s1)
    with all_logs() as sink:
        result = await ask(w, w.s1, conv.id)
    _, answer = await rows(raw_db, conv.id)
    assert answer.outcome == "answered" and answer.content == "A prop is an input [S1]."
    assert tokens_of(result) == answer.content
    canaries = {"thought": THOUGHT, "thought_start": THOUGHT.split("-")[0] + "-" + THOUGHT.split("-")[1]}
    assert_no_canary("sse body", [result.body.decode()], canaries)
    assert_no_canary("stored answer", [answer.content], canaries)
    assert_logs_clean("logs", sink, canaries)
    assert_no_canary("audit rows", await audit_texts(raw_db, [w.id]), canaries)
    assert ("reasoning_effort" in rec.bodies[0]) is (effort != "")


@pytest.mark.parametrize("effort", ["", "low"])
async def test_a_canary_in_the_reasoning_of_a_refused_turn_is_not_in_the_replace_event(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, material: Any,
    monkeypatch: pytest.MonkeyPatch, effort: str,
) -> None:
    monkeypatch.setattr(settings, "LLM_ANSWER_REASONING_EFFORT", effort)
    w = academic_world.a
    use_stream(rag, canary_stream(("NOT_IN_SOURCES",)))
    conv = await conversation(raw_db, w, w.s1)
    with all_logs() as sink:
        result = await ask(w, w.s1, conv.id)
    _, answer = await rows(raw_db, conv.id)
    assert answer.outcome == "refused_by_model" and answer.content == REFUSAL_EN == client_text(result)
    assert "replace" in result.names
    canaries = {"thought": THOUGHT, "thought_start": THOUGHT.split("-")[0] + "-" + THOUGHT.split("-")[1]}
    assert_no_canary("sse body", [result.body.decode()], canaries)
    assert_logs_clean("logs", sink, canaries)
    assert_no_canary("audit rows", await audit_texts(raw_db, [w.id]), canaries)

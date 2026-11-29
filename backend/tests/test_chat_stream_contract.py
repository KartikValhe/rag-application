"""
tests/test_chat_stream_contract.py
──────────────────────────────────
The SSE contract of docs/api/phase6.md (step 6a-13d), checked against REAL turns of the message route (fake model, full
app stack, real database roles), the same way tests/test_chat_rag.py runs them.

  - every event of every recorded stream validates against the event models of app/schemas/chat.py (extra keys are an
    error, so a new field has to be added to the model and to the document);
  - the order rules of the contract hold: `meta` first; at most one `replace`; `citations` only before `done`; exactly
    one of `done` or `error` last, never both;
  - the transcripts printed in the document (`<!-- stream: NAME -->` blocks) are the recorded wire bytes: they must equal
    a fresh recording, apart from the ids and the latency numbers (replaced by a placeholder on both sides);
  - the error answers of the document (409, 422, 429, 404) come from real requests and validate against the error models.

The model is the FakeLLM: no network, no key.
"""

from __future__ import annotations

import json
import uuid
from typing import Any

import pytest
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.llm.errors import LLMUnavailable
from app.llm.fake import Script
from app.main import app
from app.schemas.chat import DuplicateRequestErrorDetail, ErrorDetail, RateLimitErrorDetail
from tests.fixtures.academic_world import AcademicWorld, WorldTenant
from tests.fixtures.chat_contract import EVENT_MODELS, assert_stream_contract, doc_blocks, normalise
from tests.fixtures.chat_world import conversation, messages_path, raw_json
from tests.fixtures.documents import auth
from tests.fixtures.rag_world import (  # noqa: F401  (the `rag` pytest fixture)
    RagSwitch,
    fake,
    rag_fixture,
    scripted,
)
from tests.fixtures.retrieval_world import ChunkSpec, axis_vector, seed_document
from tests.fixtures.sse_client import SseResult, stream_request

pytestmark = pytest.mark.usefixtures("fixed_clock")

QUESTION = "what is a prop in react"
ANSWER_TOKENS = ("ANSWER", "ABLE", "\n", "A prop is an input", " [", "S", "1", "]", " and state is local [S2].")


async def ask(w: WorldTenant, conv_id: uuid.UUID, content: str = QUESTION, request_id: str | None = None) -> SseResult:
    return await stream_request(app, "POST", messages_path(conv_id), headers=auth(w, w.s1),
                                body=raw_json(content, request_id))


async def record_streams(rag: RagSwitch, raw_db: AsyncSession, w: WorldTenant) -> dict[str, SseResult]:
    """The three streams of the document: an answer with citations, a replace, and an error after some text."""
    out: dict[str, SseResult] = {}
    rag.use(fake(*ANSWER_TOKENS, prompt=900, completion=120))
    out["answered"] = await ask(w, (await conversation(raw_db, w, w.s1)).id)
    rag.use(fake("ANSWERABLE\n", "Props are inputs.", " Nothing cited."))
    out["replace"] = await ask(w, (await conversation(raw_db, w, w.s1)).id)
    rag.use(scripted(Script(tokens=("ANSWERABLE\n", "Props are", " inputs [S1]", " and", " more"),
                            error=LLMUnavailable(provider="groq"), error_after_tokens=3)))
    out["error"] = await ask(w, (await conversation(raw_db, w, w.s1)).id)
    return out


def wire_of(result: SseResult) -> str:
    return result.body.decode("utf-8")


@pytest.fixture
async def material(academic_world: AcademicWorld, raw_db: AsyncSession) -> Any:
    """Plain class material (no random canary text, so the document can print the recorded stream as it is)."""
    w = academic_world.a
    return await seed_document(
        raw_db, w, subject="Math", classes=("10-A",), uploader=w.admin, title="Intro to React", file_kind="pdf",
        chunks=[
            ChunkSpec("A prop is an input that a parent component passes to a child component.",
                      heading="Components > Props", page_start=3, page_end=3, vector=axis_vector(0.95, 1)),
            ChunkSpec("State is data that one component owns and changes over time.",
                      heading="Components > State", page_start=4, page_end=5, vector=axis_vector(0.90, 2)),
        ],
    )


def assert_contract(result: SseResult) -> None:
    assert result.status == 200
    assert_stream_contract([(e.name, e.data) for e in result.events if e.name != "ping"])


async def test_real_streams_follow_the_documented_contract(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, material: Any
) -> None:
    streams = await record_streams(rag, raw_db, academic_world.a)
    for result in streams.values():
        assert_contract(result)
    assert streams["answered"].names == ["meta", *["token"] * (len(streams["answered"].names) - 3), "citations", "done"]
    assert streams["replace"].names[-2:] == ["replace", "done"]
    assert streams["error"].names[-1] == "error" and "done" not in streams["error"].names
    assert streams["error"].first("error")["partial"] is True
    # Every one of the six event names is shown by one of the streams
    shown = {name for result in streams.values() for name in result.names}
    assert shown == set(EVENT_MODELS)


async def test_the_streams_printed_in_the_document_are_the_recorded_wire_bytes(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, material: Any
) -> None:
    streams = await record_streams(rag, raw_db, academic_world.a)
    documented = doc_blocks("stream")
    assert set(documented) == set(streams), "the document must print exactly these streams"
    for name, result in streams.items():
        assert normalise(documented[name]) == normalise(wire_of(result)), f"the stream {name!r} of the document is stale"


async def test_the_error_answers_of_the_document_come_from_real_requests(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, material: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    w = academic_world.a
    rag.use(fake(*ANSWER_TOKENS))
    conv = await conversation(raw_db, w, w.s1)
    first_id = str(uuid.uuid4())
    first = await ask(w, conv.id, request_id=first_id)
    assert first.status == 200
    real: dict[str, tuple[int, Any, type[BaseModel]]] = {}

    again = await ask(w, conv.id, request_id=first_id)
    real["duplicate_request"] = (again.status, again.json(), DuplicateRequestErrorDetail)
    empty = await ask(w, conv.id, content="   ")
    real["invalid_message"] = (empty.status, empty.json(), ErrorDetail)
    too_long = await ask(w, conv.id, content="a" * (settings.CHAT_MAX_INPUT_CHARS + 1))
    real["message_too_long"] = (too_long.status, too_long.json(), ErrorDetail)
    missing = await ask(w, uuid.uuid4())
    real["not_found"] = (missing.status, missing.json(), ErrorDetail)
    monkeypatch.setattr(settings, "CHAT_MESSAGES_PER_USER_PER_MINUTE", 1)
    limited = await ask(w, conv.id)
    real["chat_rate_limit_exceeded"] = (limited.status, limited.json(), RateLimitErrorDetail)
    assert limited.header("retry-after") == str(limited.json()["detail"]["retry_after_seconds"])

    documented = doc_blocks("http-error")
    assert set(documented) == set(real), "the document must show exactly these error answers"
    for code, (status, body, model) in real.items():
        assert status == int(documented[code].splitlines()[0].split()[1]), code  # first line: "HTTP 409"
        model.model_validate(body["detail"])
        assert body["detail"]["code"] == code
        shown = json.loads(documented[code].split("\n", 1)[1])
        assert shown["detail"]["code"] == code and shown["detail"]["message"] == body["detail"]["message"]
        model.model_validate(shown["detail"])
        assert set(shown["detail"]) == set(body["detail"])

"""
tests/fixtures/leak_scenarios.py
────────────────────────────────
What one caller does in the chat leak suite (step 6a-13c), through the full app with the real roles (every route runs
its queries as app_tenant inside chat_session_context, so row-level security applies). Shared by tests/test_chat_leaks.py
and its prove-it breaks (tests/security/test_prove_it_fails_chat.py), which run the SAME scenario with one defence off.

caller_session() calls every chat route a caller can reach and records every byte it gets back (Seen):
  conversations  create (own pair, and pairs the caller must be refused: when a refused create succeeds anyway, the
                 scenario asks a question in it, so a broken scope check shows up as canaries), list, get, delete
  messages       a RAG answer, a retrieval-only fallback, a schedule answer, an embedding failure, a repeated
                 client_request_id (409), another user's client_request_id (must start a new turn), every other
                 user's conversation (404), the 422 texts; every SSE event of each stream
  history        own (with citations and feedback), every other user's (404), cursors of other users' messages (422)
  feedback       put and delete on own answers and on every other user's (404)
  settings       GET and PATCH (403 for students and teachers; the tenant's own values for an admin)
Every model request is recorded too (`requests`): nothing outside the scope may reach a prompt (plan 11.2).
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass, field
from typing import Any

from httpx import AsyncClient

from app.db.models.user import User
from app.llm.errors import LLMUnavailable
from app.llm.fake import Script
from app.llm.types import LLMRequest
from app.main import app
from tests.fixtures.academic_world import WorldTenant
from tests.fixtures.chat_world import CONV, messages_path, raw_json
from tests.fixtures.documents import auth
from tests.fixtures.history_world import feedback_path, history_path
from tests.fixtures.leak_world import QUESTION, SCHEDULE_QUESTION, LeakWorld
from tests.fixtures.rag_world import RagSwitch, _delete_keys, fake, scripted
from tests.fixtures.sse_client import SseResult, stream_request
from tests.security.chat_leak_assertions import Seen

ANSWER = ("ANSWERABLE\n", "A prop is an input [S1] and state is local [S2].")
SETTINGS = "/api/v1/admin/chat/settings"


@dataclass
class SessionResult:
    seen: Seen = field(default_factory=Seen)
    requests: list[LLMRequest] = field(default_factory=list)
    not_found: list[tuple[str, int, str]] = field(default_factory=list)  # (where, status, body) of every probe
    generic_404: str = ""
    turns: dict[str, SseResult] = field(default_factory=dict)


async def ask(w: WorldTenant, user: User, conv_id: uuid.UUID | str, content: str = QUESTION,
              client_request_id: uuid.UUID | str | None = None, **kw: Any) -> SseResult:
    return await stream_request(app, "POST", messages_path(conv_id), headers=auth(w, user),
                                body=raw_json(content, client_request_id), **kw)


def _record_stream(out: SessionResult, where: str, result: SseResult) -> None:
    out.seen.add(where, result.body.decode("utf-8", "replace"))
    out.turns[where] = result
    if result.status != 200:  # refused before the stream: a JSON error body, kept as text above
        return
    for event in result.events:
        if event.data is not None:
            out.seen.bodies.append(event.data)
    out.turns[where] = result


async def _record(out: SessionResult, where: str, resp: Any) -> Any:
    raw = resp.text
    try:
        body = resp.json() if raw else None
    except ValueError:
        body = None
    out.seen.add(where, raw + "\n" + "\n".join(f"{k}: {v}" for k, v in resp.headers.items()), body)
    return resp


def refused_pairs(lw: LeakWorld, key: str) -> list[tuple[str, WorldTenant, str, str]]:
    """Pairs the caller must not open a conversation for (generic 404)."""
    other_tenant = ("tenant", lw.b, "10-A", "Math")
    by_caller = {
        "a.s1": [("class_not_in", lw.a, "10-B", "Math"), ("subject_not_offered", lw.a, "11-A", "Physics")],
        "a.t1": [("class_not_taught", lw.a, "11-A", "Chemistry"), ("subject_not_taught", lw.a, "10-B", "Physics")],
        "a.admin": [("subject_not_offered", lw.a, "11-A", "Physics")],
    }
    return [*by_caller.get(key, []), other_tenant]


async def caller_session(client: AsyncClient, lw: LeakWorld, w: WorldTenant, user: User, rag: RagSwitch) -> SessionResult:
    out = SessionResult()
    me = lw.key_of(w, user)
    h = auth(w, user)
    providers = []

    def use(provider: Any) -> None:
        providers.append(rag.use(provider))

    async def probe(where: str, resp: Any) -> None:
        await _record(out, where, resp)
        out.not_found.append((where, resp.status_code, resp.text))

    # The generic 404 of an id that exists nowhere: every "not yours" must be byte-identical to it.
    out.generic_404 = (await _record(out, "get.unknown", await client.get(f"{CONV}/{uuid.uuid4()}", headers=h))).text

    # ── conversations ──
    created = await _record(out, "create.own", await client.post(
        CONV, headers=h, json={"class_id": str(w.classes["10-A"].id), "subject_id": str(w.subjects["Math"].id)}))
    assert created.status_code == 201, created.text
    conv_id = created.json()["id"]
    for name, wt, class_name, subject in refused_pairs(lw, me):
        resp = await client.post(CONV, headers=h, json={"class_id": str(wt.classes[class_name].id),
                                                        "subject_id": str(wt.subjects[subject].id)})
        await probe(f"create.{name}", resp)
        if resp.status_code == 201:  # a broken scope check: follow it through, so it shows up as canaries
            use(fake(*ANSWER))
            _record_stream(out, f"ask.{name}", await ask(w, user, resp.json()["id"]))

    # ── messages ──
    use(fake(*ANSWER))
    answered = await ask(w, user, conv_id)
    _record_stream(out, "ask.rag", answered)
    answer_id = answered.first("meta")["message_id"]
    first_crid = uuid.uuid4()
    use(fake(*ANSWER))
    _record_stream(out, "ask.crid", await ask(w, user, conv_id, "what is state in react", first_crid))
    await _record(out, "ask.duplicate", await client.post(
        messages_path(conv_id), headers=h, json={"content": "what is state in react", "client_request_id": str(first_crid)}))
    for key, rows in lw.rows.items():
        if key == me:
            continue
        use(fake(*ANSWER))  # another user's client_request_id in the caller's own conversation: a new turn, never a 409
        _record_stream(out, f"ask.foreign_crid.{key}", await ask(w, user, conv_id, "what is a prop",
                                                                 rows.question.client_request_id))
        await probe(f"ask.foreign_conversation.{key}", await client.post(
            messages_path(rows.conversation.id), headers=h, json={"content": QUESTION, "client_request_id": str(uuid.uuid4())}))
    _record_stream(out, "ask.schedule", await ask(w, user, conv_id, SCHEDULE_QUESTION))
    rag.embed.fail = True
    use(fake(*ANSWER))
    _record_stream(out, "ask.embedding_failure", await ask(w, user, conv_id))
    rag.embed.fail = False
    use(scripted(Script(error=LLMUnavailable(provider="groq"))))
    _record_stream(out, "ask.fallback", await ask(w, user, conv_id))
    await _delete_keys("llm:*")  # the failed call left a breaker count; the next turns start clean
    for where, content in (("empty", "   "), ("too_long", "x" * 501), ("schema_too_long", "y" * 4001)):
        await _record(out, f"ask.{where}", await client.post(
            messages_path(conv_id), headers=h, json={"content": content, "client_request_id": str(uuid.uuid4())}))

    # ── conversations again ──
    await _record(out, "list", await client.get(CONV, headers=h))
    await _record(out, "get.own", await client.get(f"{CONV}/{conv_id}", headers=h))
    own = lw.rows[me].conversation.id if me in lw.rows else None
    if own is not None:
        await _record(out, "get.own_seeded", await client.get(f"{CONV}/{own}", headers=h))
        await _record(out, "history.own_seeded", await client.get(history_path(own), headers=h))
    await _record(out, "history.own", await client.get(history_path(conv_id), headers=h))
    for key, rows in lw.rows.items():
        if key == me:
            continue
        await probe(f"get.{key}", await client.get(f"{CONV}/{rows.conversation.id}", headers=h))
        await probe(f"history.{key}", await client.get(history_path(rows.conversation.id), headers=h))
        for message in (rows.question, rows.answer):
            await _record(out, f"history.cursor.{key}", await client.get(
                history_path(conv_id), headers=h, params={"before": str(message.id)}))
        await probe(f"feedback.put.{key}", await client.put(
            feedback_path(rows.answer.id), headers=h, json={"rating": "down", "comment": "probe"}))
        await probe(f"feedback.delete.{key}", await client.delete(feedback_path(rows.answer.id), headers=h))
        await probe(f"delete.{key}", await client.delete(f"{CONV}/{rows.conversation.id}", headers=h))

    # ── feedback on the caller's own answer ──
    await _record(out, "feedback.put.own", await client.put(
        feedback_path(answer_id), headers=h, json={"rating": "up", "comment": "clear answer"}))
    await _record(out, "history.own.after_feedback", await client.get(history_path(conv_id), headers=h))
    await _record(out, "feedback.delete.own", await client.delete(feedback_path(answer_id), headers=h))

    # ── settings ──
    await _record(out, "settings.get", await client.get(SETTINGS, headers=h))
    await _record(out, "settings.patch", await client.patch(SETTINGS, headers=h, json={"chat_enabled": True}))

    for provider in providers:
        out.requests += provider.requests
    return out

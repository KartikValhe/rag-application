"""
tests/test_chat_logs.py
───────────────────────
Step 6a-13c, the chat log suite (docs/phase6-plan.md 9.5, 10.1, 11.1; exit criteria of 6a-13): with canary strings in
the question, the answer, the source text, the document title and heading, the caller's name and e-mail address, a
feedback comment, a teacher's name and a room, NONE of them appears in any log record on any chat path, nor in any
audit row.

"Any log record" is every record that reaches the root logger while the path runs, captured at DEBUG (more than
production writes) and rendered as production renders it (tests/security/chat_leak_assertions.py: LogSink), plus the raw
message, its arguments and any traceback. The app runs as uvicorn runs it (`as_server`): an exception that escapes a
route is logged with its traceback on uvicorn.error, exactly what the real server writes.

Paths: answer; refusal (NOT_IN_SOURCES, no valid citation); truncated; not found; errors (a refused provider call, an
embedding failure, a failure mid-stream, a router error, a schedule failure, a failed T1, a failed T3, an unhandled
database error in a route); cancel; schedule; condense (used and failed); retrieval-only fallback (every model failing,
the budget exhausted); the maintenance worker (retention, stale answers, citation blanking); settings changes (accepted
and refused); the conversation, history and feedback routes; and the audit rows all of them write.
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
import pytest_asyncio
import structlog
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.config import settings
from app.db.models.user import User
from app.llm.errors import LLMBadRequest, LLMUnavailable
from app.llm.fake import Script
from app.main import app
from app.services import chat_feedback, chat_messages, chat_router, chat_schedule
from app.workers import sweeper
from app.workers.db import WorkerDatabases
from tests.fixtures.academic_world import AcademicWorld, WorldTenant
from tests.fixtures.chat_world import (
    CONV,
    Lecture,
    conversation,
    messages_path,
    publish_timetables,
    raw_json,
)
from tests.fixtures.condense_world import ANSWER_MODEL, GROQ_CONDENSE, use_models
from tests.fixtures.documents import auth
from tests.fixtures.history_world import feedback_path, history_path
from tests.fixtures.leak_world import canary
from tests.fixtures.maint_world import (
    CLOCK_START,
    cite,
    make_maint_engine,
    make_maintenance,
    make_sweeper_with,
    old_conversation,
    pending_answer,
    set_retention,
)
from tests.fixtures.rag_world import RagSwitch, fake, rag_fixture, scripted  # noqa: F401  (the `rag` fixture)
from tests.fixtures.retrieval_world import ChunkSpec, axis_vector, seed_document
from tests.fixtures.sse_client import SseResult, stream_request
from tests.fixtures.worker import FakeClock
from tests.security.chat_leak_assertions import (
    LogSink,
    all_logs,
    as_server,
    assert_logs_clean,
    assert_no_canary,
    audit_texts,
)

pytestmark = pytest.mark.usefixtures("fixed_clock")

SERVER = as_server(app)


@dataclass
class LogWorld:
    w: WorldTenant
    canaries: dict[str, str]
    question: str  # holds the question canary, the caller's first name and e-mail

    def answer_tokens(self) -> tuple[str, ...]:
        return ("ANSWERABLE\n", f"{self.canaries['answer']} props are inputs [S1].")


async def _rename(raw_db: AsyncSession, user: User, name: str, email: str | None = None) -> None:
    values: dict[str, str] = {"full_name": name}
    if email is not None:
        values["email"] = email
    await raw_db.execute(update(User).where(User.id == user.id).values(**values))
    await raw_db.commit()
    user.full_name = name
    if email is not None:
        user.email = email


@pytest_asyncio.fixture
async def lg(academic_world: AcademicWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> LogWorld:
    monkeypatch.setattr(settings, "CHAT_MESSAGES_PER_USER_PER_MINUTE", 200)
    monkeypatch.setattr(settings, "CHAT_MESSAGES_PER_USER_PER_DAY", 200)
    w = academic_world.a
    c = {k: canary(f"log.{k}") for k in ("question", "answer", "source", "title", "heading", "file", "comment",
                                         "room", "condensed", "admin")}
    c["name"] = canary("log.name")
    c["email"] = f"{canary('log.email').lower()}@world.example.com"
    c["teacher"] = canary("log.teacher")
    c["admin_email"] = f"{canary('log.adminemail').lower()}@world.example.com"
    await _rename(raw_db, w.s1, f"{c['name']} Learner", c["email"])
    await _rename(raw_db, w.t1, f"{c['teacher']} Teacher")
    await _rename(raw_db, w.admin, f"{c['admin']} Admin", c["admin_email"])
    await seed_document(
        raw_db, w, subject="Math", classes=("10-A",), uploader=w.admin, title=c["title"],
        original_filename=f"{c['file']}.pdf",
        chunks=[ChunkSpec(f"A prop is an input of a component. {c['source']}", heading=c["heading"], page_start=3,
                          page_end=3, vector=axis_vector(0.95, 1)),
                ChunkSpec("State is data that one component owns.", heading="State", page_start=4, page_end=4,
                          vector=axis_vector(0.90, 2))],
    )
    await publish_timetables(raw_db, w, (Lecture("10-A", 0, "10:00", "11:00", "Math", "t1", c["room"]),))
    question = f"{c['question']} what is a prop, asks {c['name']} at {c['email']}"
    return LogWorld(w, c, question)


async def ask(w: WorldTenant, user: User, conv_id: uuid.UUID | str, content: str, **kw: Any) -> SseResult:
    return await stream_request(SERVER, "POST", messages_path(conv_id), headers=auth(w, user), body=raw_json(content), **kw)


@pytest_asyncio.fixture
async def server_client() -> AsyncIterator[AsyncClient]:
    async with AsyncClient(transport=ASGITransport(app=SERVER, raise_app_exceptions=False),
                           base_url="http://testserver") as c:
        yield c


def outcomes(sink: LogSink) -> list[str]:
    return [str(e.get("outcome")) for e in sink.event_dicts("chat_turn")]


async def assert_clean(where: str, sink: LogSink, raw_db: AsyncSession, lg: LogWorld) -> None:
    assert_logs_clean(where, sink, lg.canaries)
    assert_no_canary(f"{where} (audit rows)", await audit_texts(raw_db, [lg.w.id]), lg.canaries)


# ── The sink itself ───────────────────────────────────────────────────────────


def test_the_sink_sees_structlog_stdlib_tracebacks_and_escaped_text() -> None:
    """A check that cannot see a canary proves nothing: each kind of record is caught, Marathi text in its JSON form."""
    marathi = "प्रश्न" + uuid.uuid4().hex[:6]
    plain = {"s": canary("ctl.structlog"), "l": canary("ctl.stdlib"), "t": canary("ctl.trace"), "m": marathi}
    with all_logs() as sink:
        chat_messages.logger.info("probe", value=plain["s"])
        structlog.get_logger("tests.probe").debug("probe", nested={"deep": [plain["m"]]})
        import logging

        logging.getLogger("some.library").warning("line %s", plain["l"])
        try:
            raise RuntimeError(plain["t"])
        except RuntimeError:
            logging.getLogger("uvicorn.error").error("Exception in ASGI application\n", exc_info=True)
    with pytest.raises(AssertionError) as caught:
        assert_logs_clean("control", sink, plain)
    for name in plain:
        assert name in str(caught.value)
    assert "probe" in sink.events()


# ── Answer, refusal, not found ────────────────────────────────────────────────


async def test_answer_refusal_truncated_and_not_found_log_no_text(
    rag: RagSwitch, lg: LogWorld, raw_db: AsyncSession
) -> None:
    w = lg.w
    conv = await conversation(raw_db, w, w.s1)
    empty = await conversation(raw_db, w, w.s1, subject_name="Physics")  # no material: not found
    with all_logs() as sink:
        rag.use(fake(*lg.answer_tokens()))
        await ask(w, w.s1, conv.id, lg.question)
        rag.use(fake("NOT_IN_SOURCES\n", lg.canaries["answer"]))
        await ask(w, w.s1, conv.id, lg.question)
        rag.use(fake("ANSWERABLE\n", f"{lg.canaries['answer']} with no label at all."))
        await ask(w, w.s1, conv.id, lg.question)
        rag.use(fake("ANSWERABLE\n", f"{lg.canaries['answer']} [S1]", finish_reason="length"))
        await ask(w, w.s1, conv.id, lg.question)
        await ask(w, w.s1, empty.id, lg.question)
    assert outcomes(sink) == ["answered", "refused_by_model", "no_valid_citations", "truncated", "not_found"]
    await assert_clean("answer paths", sink, raw_db, lg)


# ── Errors ────────────────────────────────────────────────────────────────────


async def test_every_error_path_logs_codes_and_class_names_only(
    rag: RagSwitch, lg: LogWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each failure is made to carry the question in its exception message: the logs still hold the class name only."""
    w = lg.w
    conv = await conversation(raw_db, w, w.s1)
    q = lg.question
    with all_logs() as sink:
        rag.use(scripted(Script.tool_call_response()))
        refused = await ask(w, w.s1, conv.id, q)
        rag.use(fake(*lg.answer_tokens()))
        rag.embed.fail = True
        embedding = await ask(w, w.s1, conv.id, q)
        rag.embed.fail = False
        rag.use(scripted(Script(tokens=("ANSWERABLE\n", f"{lg.canaries['answer']} [S1]", " more"),
                                error=LLMUnavailable(provider="groq"), error_after_tokens=2)))
        interrupted = await ask(w, w.s1, conv.id, q)

        def router_boom(text_value: str, *_a: Any, **_k: Any) -> Any:
            raise ValueError(f"router failed on {text_value}")

        with monkeypatch.context() as m:
            m.setattr(chat_router, "_route", router_boom)
            rag.use(fake(*lg.answer_tokens()))
            router = await ask(w, w.s1, conv.id, q)

        async def schedule_boom(*_a: Any, **_k: Any) -> Any:
            raise RuntimeError(f"timetable failed for {q} in {lg.canaries['room']}")

        with monkeypatch.context() as m:
            m.setattr(chat_schedule, "answer", schedule_boom)
            schedule = await ask(w, w.s1, conv.id, "what is my next lecture")

        async def t1_boom(*_a: Any, **_k: Any) -> Any:
            raise RuntimeError(f"insert failed for {q}")

        with monkeypatch.context() as m:
            m.setattr(chat_messages, "_insert_user_row", t1_boom)
            t1 = await ask(w, w.s1, conv.id, q)

        async def t3_boom(*_a: Any, **_k: Any) -> Any:
            raise RuntimeError(f"update failed for {q} {lg.canaries['answer']}")

        with monkeypatch.context() as m:
            m.setattr(chat_messages, "_finish_row", t3_boom)
            rag.use(fake(*lg.answer_tokens()))
            t3 = await ask(w, w.s1, conv.id, q)

    assert refused.first("error")["code"] == "answer_unavailable"
    assert embedding.first("error")["code"] == "search_unavailable"
    assert interrupted.first("error")["code"] == "stream_interrupted"
    assert router.first("meta")["route"] == "rag"
    assert schedule.first("error")["code"] == "schedule_unavailable"
    assert t1.status == 500 and t3.first("error")["code"] == "internal_error"
    events = sink.events()
    for name in ("chat_llm_refused", "chat_embedder_unavailable", "chat_llm_interrupted", "chat_router_error",
                 "chat_schedule_error", "chat_persist_error"):
        assert name in events, name
    await assert_clean("error paths", sink, raw_db, lg)


async def test_an_unhandled_database_error_in_a_route_logs_no_text(
    lg: LogWorld, raw_db: AsyncSession, server_client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The feedback upsert fails for real (the answer is deleted between the ownership check and the insert, as a
    concurrent conversation delete would): the error escapes the route, the client gets the generic 500 and the server
    logs the traceback. That traceback must not carry the comment (SQL parameters)."""
    w = lg.w
    conv = await conversation(raw_db, w, w.s1)
    from tests.fixtures.history_world import BASE_TIME, exchange

    ex = await exchange(raw_db, w, w.s1, conv.id, lg.question, f"{lg.canaries['answer']} [S1]", at=BASE_TIME)
    real = chat_feedback.is_own_answer

    async def racing(db: Any, user: Any, message_id: uuid.UUID) -> bool:
        own = await real(db, user, message_id)
        await raw_db.execute(text("DELETE FROM app.messages WHERE id = :m"), {"m": message_id})
        await raw_db.commit()
        return own

    monkeypatch.setattr(chat_feedback, "is_own_answer", racing)
    with all_logs() as sink:
        resp = await server_client.put(feedback_path(ex.answer.id), headers=auth(w, w.s1),
                                       json={"rating": "down", "comment": f"{lg.canaries['comment']} unclear"})
    assert resp.status_code == 500 and lg.canaries["comment"] not in resp.text
    assert any("Exception in ASGI application" in line for line in sink.lines), "the server logged the error"
    await assert_clean("unhandled database error", sink, raw_db, lg)


# ── Cancel, schedule ──────────────────────────────────────────────────────────


async def test_a_cancelled_answer_logs_no_text(rag: RagSwitch, lg: LogWorld, raw_db: AsyncSession) -> None:
    w = lg.w
    conv = await conversation(raw_db, w, w.s1)
    gone = asyncio.Event()
    rag.use(fake("ANSWERABLE\n", f"{lg.canaries['answer']} [S1]", " and", " more", delay_between_tokens_s=0.05))

    def leave_after_text(_n: int, chunk: bytes) -> None:
        if b'"token"' in chunk or b"event: token" in chunk:
            gone.set()

    with all_logs() as sink:
        await ask(w, w.s1, conv.id, lg.question, disconnect=gone, on_chunk=leave_after_text)
        await asyncio.sleep(0.2)
    assert outcomes(sink) == ["cancelled"]
    await assert_clean("cancel", sink, raw_db, lg)


@pytest.mark.parametrize("role", ["s1", "t1", "admin"])
async def test_a_schedule_answer_logs_no_room_or_name(lg: LogWorld, raw_db: AsyncSession, role: str) -> None:
    w = lg.w
    user = getattr(w, role)
    conv = await conversation(raw_db, w, user)
    with all_logs() as sink:
        result = await ask(w, user, conv.id, "what is my timetable today")
    shown = "".join(e.data["text"] for e in result.events if e.name == "token")
    assert lg.canaries["room"] in shown, "the answer really holds the room"
    await assert_clean("schedule", sink, raw_db, lg)


# ── Condense, fallback ────────────────────────────────────────────────────────


async def test_condense_used_and_failed_logs_no_text(
    rag: RagSwitch, lg: LogWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    w = lg.w
    conv = await conversation(raw_db, w, w.s1)
    answer = fake(*lg.answer_tokens())
    condense = fake(f"{lg.canaries['condensed']} what is a prop", prompt=50, completion=9)
    use_models(rag, monkeypatch, answer=[(ANSWER_MODEL, answer)], condense=[(GROQ_CONDENSE, condense)])
    with all_logs() as sink:
        await ask(w, w.s1, conv.id, lg.question)
        await ask(w, w.s1, conv.id, f"and {lg.canaries['name']} asks about it?")
        use_models(rag, monkeypatch, answer=[(ANSWER_MODEL, answer)],
                   condense=[(GROQ_CONDENSE, scripted(Script(error=LLMBadRequest(provider="groq"))))])
        await ask(w, w.s1, conv.id, "and about it?")
    assert condense.requests, "the follow-up was condensed"
    assert "chat_condense_failed" in sink.events()
    await assert_clean("condense", sink, raw_db, lg)


async def test_the_retrieval_only_fallback_logs_no_text(
    rag: RagSwitch, lg: LogWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    w = lg.w
    conv = await conversation(raw_db, w, w.s1)
    with all_logs() as sink:
        rag.use(scripted(Script(error=LLMUnavailable(provider="groq"))))
        failing = await ask(w, w.s1, conv.id, lg.question)
        monkeypatch.setattr(settings, "LLM_TENANT_DAILY_TOKENS", 10)
        rag.use(fake(*lg.answer_tokens()))
        budget = await ask(w, w.s1, conv.id, lg.question)
    assert failing.first("done")["outcome"] == "fallback_retrieval_only"
    assert budget.first("done")["outcome"] == "budget_retrieval_only"
    assert lg.canaries["title"] in failing.body.decode(), "the fallback really shows the passages"
    await assert_clean("fallback", sink, raw_db, lg)


# ── The maintenance worker ────────────────────────────────────────────────────


@pytest_asyncio.fixture
async def maint_engine() -> AsyncIterator[AsyncEngine]:
    engine = make_maint_engine()
    yield engine
    await engine.dispose()


async def test_the_maintenance_worker_logs_and_audits_no_text(
    worker_dbs: WorkerDatabases, lg: LogWorld, raw_db: AsyncSession, maint_engine: AsyncEngine, tmp_path: Path,
    quiet_queue: None,
) -> None:
    w = lg.w
    clock = FakeClock(CLOCK_START)
    await set_retention(raw_db, w, 30)
    prefix = f"{lg.canaries['question']} {lg.canaries['answer']}"
    _, expired = await old_conversation(raw_db, w, w.s1, last_message_at=CLOCK_START - timedelta(days=45), text_prefix=prefix)
    conv, fresh = await old_conversation(raw_db, w, w.s1, last_message_at=CLOCK_START - timedelta(days=1), text_prefix=prefix)
    await cite(raw_db, w, w.s1, expired[1], uuid.uuid4(), snippet=lg.canaries["source"], heading=lg.canaries["heading"])
    doc = uuid.uuid4()
    await cite(raw_db, w, w.s1, fresh[1], doc, snippet=lg.canaries["source"], heading=lg.canaries["heading"])
    await raw_db.execute(text("INSERT INTO app.chat_citation_blank_queue (tenant_id, document_id) VALUES (:t, :d)"),
                         {"t": w.id, "d": doc})
    await raw_db.commit()
    await pending_answer(raw_db, w, w.s1, conv, created_at=CLOCK_START - timedelta(hours=1))
    sweeper_ = make_sweeper_with(worker_dbs, tmp_path, make_maintenance(maint_engine, clock), clock, {w.id})
    stop = asyncio.Event()
    reports: list[Any] = []
    real_run = sweeper_.run_once

    async def one_round() -> Any:  # the worker's own loop, for exactly one round (it writes the summary line)
        reports.append(await real_run())
        stop.set()
        return reports[-1]

    sweeper_.run_once = one_round  # type: ignore[method-assign]
    with all_logs() as sink:
        await sweeper.run_sweeper_loop(sweeper_, stop)
    (report,) = reports
    assert report.ran and report.stale_marked == 1 and report.blanked_citations == 1
    assert any("sweeper_run" in line for line in sink.lines)
    await assert_clean("maintenance", sink, raw_db, lg)


# ── Settings, conversations, history, feedback ────────────────────────────────


async def test_settings_changes_log_and_audit_no_text(lg: LogWorld, raw_db: AsyncSession, server_client: AsyncClient) -> None:
    w = lg.w
    h = auth(w, w.admin)
    with all_logs() as sink:
        for body in ({"chat_enabled": False}, {"retention_days": 45, "allowed_llm_providers": ["groq"]},
                     {"daily_token_budget": 5000}, {"chat_enabled": True}, {"bot_name": lg.canaries["question"]},
                     {"allowed_llm_providers": [lg.canaries["answer"]]}, {"retention_days": lg.canaries["source"]}):
            resp = await server_client.patch("/api/v1/admin/chat/settings", headers=h, json=body)
            assert resp.status_code in (200, 422), resp.text
        assert (await server_client.get("/api/v1/admin/chat/settings", headers=h)).status_code == 200
    assert "chat_settings_updated" in sink.events()
    await assert_clean("settings", sink, raw_db, lg)


async def test_the_conversation_history_and_feedback_routes_log_and_audit_no_text(
    rag: RagSwitch, lg: LogWorld, raw_db: AsyncSession, server_client: AsyncClient
) -> None:
    w = lg.w
    h = auth(w, w.s1)
    with all_logs() as sink:
        created = await server_client.post(CONV, headers=h, json={"class_id": str(w.classes["10-A"].id),
                                                                  "subject_id": str(w.subjects["Math"].id)})
        conv_id = created.json()["id"]
        rag.use(fake(*lg.answer_tokens()))
        answered = await ask(w, w.s1, conv_id, lg.question)
        answer_id = answered.first("meta")["message_id"]
        listed = await server_client.get(CONV, headers=h)
        assert lg.canaries["question"] in listed.text, "the title really holds the question"
        await server_client.get(f"{CONV}/{conv_id}", headers=h)
        await server_client.get(history_path(conv_id), headers=h)
        for comment in (f"{lg.canaries['comment']} unclear", f"{lg.canaries['comment']} {'z' * 600}"):
            await server_client.put(feedback_path(answer_id), headers=h, json={"rating": "down", "comment": comment})
        await server_client.delete(feedback_path(answer_id), headers=h)
        assert (await server_client.delete(f"{CONV}/{conv_id}", headers=h)).status_code == 204
    assert {"chat_conversation_created", "chat_feedback_saved", "chat_feedback_removed",
            "chat_conversation_deleted"} <= set(sink.events())
    await assert_clean("conversation routes", sink, raw_db, lg)

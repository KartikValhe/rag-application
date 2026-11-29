"""
tests/test_chat_report.py
────────────────────────
app/scripts/chat_report.py against the TEST database (step 6a-13d; docs/phase6-plan.md 10.2, R20, backlog B112).

  - the numbers are right: turns by route and outcome, refusal and replace rates per language, fallback, cancelled and
    interrupted rates, invalid citations, latency percentiles, tokens per day, failed model calls, thumbs, stale pending
    answers, the depth of the citation-blank queue and the age of its oldest row;
  - tenants are not mixed: a tenant filter shows only that tenant, and a row of another tenant changes no number;
  - NO TEXT: chat text, titles, citation text, comments, retrieval queries, provider and model names, user names and
    e-mails, tenant names and slugs are planted as canaries and none appears in the text or the JSON output;
  - the connection is read only: the server refuses an UPDATE or INSERT on it, and the report changes no row.

Rows are written through the superuser session with explicit times, so no test sleeps.
"""

from __future__ import annotations

import dataclasses
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.models.chat import Conversation, Message, MessageCitation
from app.scripts import chat_report
from tests.fixtures.academic_world import AcademicWorld, WorldTenant

UNIQUE = uuid.uuid4().hex[:10]
CANARIES = {
    "title": f"RPTTITLE{UNIQUE}", "question": f"RPTQUESTION{UNIQUE}", "answer": f"RPTANSWER{UNIQUE}",
    "query": f"RPTQUERY{UNIQUE}", "snippet": f"RPTSNIPPET{UNIQUE}", "heading": f"RPTHEADING{UNIQUE}",
    "doc_title": f"RPTDOCTITLE{UNIQUE}", "comment": f"RPTCOMMENT{UNIQUE}", "provider": f"rptprov{UNIQUE}",
    "model": f"rptprov{UNIQUE}:rptmodel{UNIQUE}",
}


def url() -> str:
    value = settings.MIGRATION_DATABASE_URL
    assert (make_url(value).database or "").endswith("_test"), "the report tests use the test database only"
    return value


async def add_exchange(
    raw_db: AsyncSession, w: WorldTenant, conv: Conversation, *, outcome: str, route: str = "rag", language: str = "en",
    at: datetime, latency: dict[str, int] | None = None, invalid: int = 0, needs_review: bool = False,
    partial: bool = False,
) -> uuid.UUID:
    """One question and its answer row (with canary text everywhere a text column exists)."""
    q = Message(tenant_id=w.id, conversation_id=conv.id, user_id=conv.user_id, role="user",
                content=f"{CANARIES['question']} {uuid.uuid4().hex}", client_request_id=uuid.uuid4(),
                created_at=at - timedelta(seconds=1))
    raw_db.add(q)
    await raw_db.flush()
    a = Message(tenant_id=w.id, conversation_id=conv.id, user_id=conv.user_id, role="assistant",
                content="" if outcome == "pending" else f"{CANARIES['answer']} [S1]", reply_to_id=q.id, outcome=outcome,
                route=route, language=language, partial=partial, retrieval_query=CANARIES["query"],
                provider=CANARIES["provider"], model_key=CANARIES["model"], latency_ms=latency, invalid_citation_count=invalid,
                needs_review=needs_review, created_at=at)
    raw_db.add(a)
    await raw_db.flush()
    return a.id


async def world_rows(raw_db: AsyncSession, w: WorldTenant, now: datetime) -> dict[str, uuid.UUID]:
    """The numbers of tenant `w` (see EXPECTED in the tests): every answer row inside the last day."""
    conv = Conversation(tenant_id=w.id, user_id=w.s1.id, class_id=w.classes["10-A"].id,
                        subject_id=w.subjects["Math"].id, title=CANARIES["title"], message_count=0,
                        created_at=now - timedelta(days=1), last_message_at=now - timedelta(hours=1))
    raw_db.add(conv)
    await raw_db.flush()
    day = now - timedelta(hours=5)
    ids: dict[str, uuid.UUID] = {}
    ids["answered1"] = await add_exchange(raw_db, w, conv, outcome="answered", at=day,
                                          latency={"first_token": 100, "total": 400}, invalid=1)
    ids["answered2"] = await add_exchange(raw_db, w, conv, outcome="answered", at=day + timedelta(minutes=1),
                                          latency={"first_token": 200, "total": 800})
    ids["answered3"] = await add_exchange(raw_db, w, conv, outcome="answered", at=day + timedelta(minutes=2),
                                          latency={"first_token": 300, "total": 1200}, needs_review=True)
    await add_exchange(raw_db, w, conv, outcome="not_found", at=day + timedelta(minutes=3))
    await add_exchange(raw_db, w, conv, outcome="no_valid_citations", at=day + timedelta(minutes=4))
    await add_exchange(raw_db, w, conv, outcome="refused_by_model", language="mr", at=day + timedelta(minutes=5))
    await add_exchange(raw_db, w, conv, outcome="fallback_retrieval_only", at=day + timedelta(minutes=6))
    await add_exchange(raw_db, w, conv, outcome="schedule_answered", route="schedule",
                       at=day + timedelta(minutes=7), latency={"first_token": 10, "total": 20})
    await add_exchange(raw_db, w, conv, outcome="cancelled", at=day + timedelta(minutes=8), partial=True)
    await add_exchange(raw_db, w, conv, outcome="interrupted", at=day + timedelta(minutes=9), partial=True)
    await add_exchange(raw_db, w, conv, outcome="pending", at=now - timedelta(seconds=5))  # young: not stale
    await add_exchange(raw_db, w, conv, outcome="pending", at=now - timedelta(minutes=30))  # stale
    ids["conversation"] = conv.id
    await raw_db.commit()
    return ids


async def add_usage(raw_db: AsyncSession, w: WorldTenant, rows: list[tuple[str, str, int, int, datetime]]) -> None:
    for purpose, outcome, prompt, completion, at in rows:
        await raw_db.execute(text(
            "INSERT INTO app.llm_usage_events (tenant_id, id, purpose, provider, model_key, prompt_tokens, "
            "completion_tokens, estimated, latency_ms, outcome, attempt, created_at) VALUES "
            "(:t, gen_random_uuid(), :purpose, :provider, :model, :p, :c, false, 100, :outcome, 1, :at)"),
            {"t": w.id, "purpose": purpose, "provider": CANARIES["provider"], "model": CANARIES["model"], "p": prompt,
             "c": completion, "outcome": outcome, "at": at})
    await raw_db.commit()


async def add_feedback(raw_db: AsyncSession, w: WorldTenant, message_id: uuid.UUID, rating: int, at: datetime) -> None:
    await raw_db.execute(text(
        "INSERT INTO app.message_feedback (tenant_id, id, message_id, user_id, rating, comment, created_at, updated_at) "
        "VALUES (:t, gen_random_uuid(), :m, :u, :r, :c, :at, :at)"),
        {"t": w.id, "m": message_id, "u": w.s1.id, "r": rating, "c": CANARIES["comment"], "at": at})
    await raw_db.commit()


async def add_citation(raw_db: AsyncSession, w: WorldTenant, message_id: uuid.UUID) -> None:
    raw_db.add(MessageCitation(
        tenant_id=w.id, message_id=message_id, user_id=w.s1.id, label="S1", ordinal=1, chunk_id=uuid.uuid4(),
        document_id=uuid.uuid4(), version_id=uuid.uuid4(), document_title=CANARIES["doc_title"], version_no=1,
        file_kind="pdf", location_kind="page", page_start=1, page_end=1, heading_path=CANARIES["heading"],
        snippet=CANARIES["snippet"], flagged=False, similarity=0.9))
    await raw_db.commit()


async def add_queue_row(raw_db: AsyncSession, w: WorldTenant, at: datetime) -> None:
    await raw_db.execute(text(
        "INSERT INTO app.chat_citation_blank_queue (tenant_id, id, document_id, created_at) "
        "VALUES (:t, gen_random_uuid(), gen_random_uuid(), :at)"), {"t": w.id, "at": at})
    await raw_db.commit()


@pytest.fixture
async def report_world(academic_world: AcademicWorld, raw_db: AsyncSession) -> tuple[WorldTenant, WorldTenant, datetime]:
    now = datetime.now(UTC)
    a, b = academic_world.a, academic_world.b
    ids = await world_rows(raw_db, a, now)
    await add_citation(raw_db, a, ids["answered1"])
    await add_usage(raw_db, a, [
        ("answer", "ok", 900, 100, now - timedelta(hours=5)), ("answer", "ok", 800, 100, now - timedelta(hours=5)),
        ("answer", "rate_limited", 0, 0, now - timedelta(hours=5)), ("condense", "ok", 90, 10, now - timedelta(hours=4)),
        ("answer", "ok", 500, 500, now - timedelta(days=1, hours=2)),
    ])
    await add_feedback(raw_db, a, ids["answered1"], 1, now - timedelta(hours=2))
    await add_feedback(raw_db, a, ids["answered2"], 1, now - timedelta(hours=2))
    await add_feedback(raw_db, a, ids["answered3"], -1, now - timedelta(hours=2))
    await add_queue_row(raw_db, a, now - timedelta(days=1))
    await add_queue_row(raw_db, a, now - timedelta(hours=1))
    # tenant b: must change no number of tenant a
    ids_b = await world_rows(raw_db, b, now)
    await add_usage(raw_db, b, [("answer", "ok", 7000, 7000, now - timedelta(hours=1))])
    await add_feedback(raw_db, b, ids_b["answered1"], -1, now - timedelta(hours=2))
    await add_queue_row(raw_db, b, now - timedelta(days=3))
    return a, b, now


def options(world: tuple[WorldTenant, WorldTenant, datetime], *tenants: WorldTenant) -> chat_report.Options:
    _, _, now = world
    return chat_report.Options(since=now - timedelta(days=2), until=now + timedelta(hours=1),
                               tenants=tuple(t.id for t in tenants), stale_seconds=settings.CHAT_PENDING_STALE_SECONDS)


async def report_for(world: tuple[WorldTenant, WorldTenant, datetime], *tenants: WorldTenant) -> chat_report.Report:
    engine = chat_report.build_engine(url())
    try:
        return await chat_report.collect(engine, options(world, *tenants))
    finally:
        await engine.dispose()


# ── The numbers ───────────────────────────────────────────────────────────────


async def test_the_numbers_of_one_tenant(report_world: tuple[WorldTenant, WorldTenant, datetime]) -> None:
    a, _, now = report_world
    report = await report_for(report_world, a)
    assert report.tenants_with_activity == 1 and [t.tenant_id for t in report.tenants] == [str(a.id)]
    t = report.tenants[0]
    # finished answers: 3 answered, not_found, no_valid_citations, refused (mr), fallback, schedule, cancelled, interrupted
    assert t.turns == 10 and t.pending_in_range == 2 and t.stale_pending == 1
    assert t.by_route_outcome == {
        "rag/answered": 3, "rag/not_found": 1, "rag/no_valid_citations": 1, "rag/refused_by_model": 1,
        "rag/fallback_retrieval_only": 1, "schedule/schedule_answered": 1, "rag/cancelled": 1, "rag/interrupted": 1}
    assert t.rag_turns == 9
    en, mr = t.languages["en"], t.languages["mr"]
    assert (en.rag_turns, en.refusals, en.replaces) == (8, 2, 1) and (mr.rag_turns, mr.refusals, mr.replaces) == (1, 1, 1)
    assert en.refusal_rate == 0.25 and en.replace_per_100 == 12.5 and mr.refusal_rate == 1.0 and mr.replace_per_100 == 100.0
    assert t.refusal_rate == round(3 / 9, 4) and t.replace_per_100 == round(200 / 9, 2)
    assert t.invalid_citations == 1 and t.invalid_citation_per_rag_turn == round(1 / 9, 4) and t.needs_review == 1
    assert t.fallback_rate == 0.1 and t.cancelled_rate == 0.1 and t.interrupted_rate == 0.1 and t.partial_turns == 2
    # latency: the four rows that carry it are 100/200/300 (rag) and 10 (schedule)
    assert t.first_token_ms_p50 == 150.0 and t.total_ms_p50 == 600.0
    assert t.first_token_ms_p95 == 285.0 and t.total_ms_p95 == 1140.0  # interpolated between 200 and 300, 800 and 1200


async def test_tokens_model_calls_feedback_and_the_blank_queue(report_world: tuple[WorldTenant, WorldTenant, datetime]) -> None:
    a, _, now = report_world
    t = (await report_for(report_world, a)).tenants[0]
    today, yesterday = (now - timedelta(hours=5)).date().isoformat(), (now - timedelta(days=1, hours=2)).date().isoformat()
    by_day = {today: 900 + 100 + 800 + 100 + 90 + 10, yesterday: 1000}
    if today == yesterday:  # the test ran just after midnight UTC
        by_day = {today: sum(by_day.values())}
    assert t.tokens_by_day == by_day
    assert t.llm_calls == 5 and t.llm_calls_not_ok == 1 and t.llm_not_ok_rate == 0.2
    assert t.llm_outcomes == {"answer/ok": 3, "answer/rate_limited": 1, "condense/ok": 1}
    assert (t.feedback_up, t.feedback_down, t.feedback_up_ratio) == (2, 1, round(2 / 3, 4))
    assert t.blank_queue_depth == 2
    assert t.blank_queue_oldest_age_seconds is not None and 86_400 <= t.blank_queue_oldest_age_seconds < 86_400 + 600


async def test_the_date_range_limits_the_turns_but_not_the_queue_or_the_stale_count(
    report_world: tuple[WorldTenant, WorldTenant, datetime]
) -> None:
    a, _, now = report_world
    engine = chat_report.build_engine(url())
    try:
        old = chat_report.Options(since=now - timedelta(days=30), until=now - timedelta(days=20), tenants=(a.id,))
        report = await chat_report.collect(engine, old)
    finally:
        await engine.dispose()
    assert report.tenants_with_activity == 1  # only the queue and the stale count: no turns in that range
    t = report.tenants[0]
    assert t.turns == 0 and t.tokens_by_day == {} and t.feedback_up == 0
    assert t.blank_queue_depth == 2 and t.stale_pending == 1


async def test_tenants_are_not_mixed(report_world: tuple[WorldTenant, WorldTenant, datetime]) -> None:
    a, b, _ = report_world
    only_a = (await report_for(report_world, a)).tenants[0]
    both = await report_for(report_world, a, b)
    assert both.tenants_with_activity == 2
    by_id = {t.tenant_id: t for t in both.tenants}
    same_age = dataclasses.replace(by_id[str(a.id)], blank_queue_oldest_age_seconds=only_a.blank_queue_oldest_age_seconds)
    assert same_age == only_a  # b's rows changed nothing of a (the age moves on by a second between two runs)
    assert by_id[str(b.id)].feedback_down == 1 and by_id[str(b.id)].blank_queue_oldest_age_seconds is not None
    assert by_id[str(b.id)].blank_queue_oldest_age_seconds > 3 * 86_400 - 600
    assert both.blank_queue_depth_total == 3 and both.blank_queue_oldest_age_seconds == by_id[str(b.id)].blank_queue_oldest_age_seconds
    top1 = await chat_report.collect(
        engine := chat_report.build_engine(url()), chat_report.Options(**{**options(report_world, a, b).__dict__, "top": 1}))
    await engine.dispose()
    assert top1.tenants_shown == 1 and top1.tenants_with_activity == 2


# ── No text ───────────────────────────────────────────────────────────────────


async def test_no_planted_text_reaches_the_output(
    report_world: tuple[WorldTenant, WorldTenant, datetime], capsys: pytest.CaptureFixture[str]
) -> None:
    a, b, _ = report_world
    planted = [*CANARIES.values(), a.s1.email, a.s1.full_name, a.admin.email, b.s1.email,
               a.tenant.slug, b.tenant.slug, a.tenant.name, b.tenant.name]
    engine = chat_report.build_engine(url())
    outputs: list[str] = []
    try:
        for flag in ([], ["--json"]):
            args = chat_report.parse_args(["--tenant", str(a.id), "--tenant", str(b.id), *flag])
            assert await chat_report.run(args, engine=engine) == 0
            outputs.append(capsys.readouterr().out)
    finally:
        await engine.dispose()
    assert str(a.id) in outputs[0] and "chat report" in outputs[0]
    assert json.loads(outputs[1])["tenants_with_activity"] == 2
    for out in outputs:
        for value in planted:
            assert value and value not in out, "a planted text reached the report"
    # the planted values are really in the tables (the check above could pass on an empty database)
    raw = [(await _db_text_exists(column)) for column in ("content", "title", "snippet", "heading_path", "comment")]
    assert all(raw)


async def _db_text_exists(column: str) -> bool:
    tables = {"content": "messages", "title": "conversations", "snippet": "message_citations",
              "heading_path": "message_citations", "comment": "message_feedback"}
    engine = chat_report.build_engine(url())
    try:
        async with engine.connect() as conn:
            found = (await conn.execute(text(
                f"SELECT count(*) FROM app.{tables[column]} WHERE {column} LIKE 'RPT%{UNIQUE}%'"))).scalar_one()
        return bool(found)
    finally:
        await engine.dispose()


# ── Read only ─────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("statement", [
    "UPDATE app.messages SET partial = partial WHERE false",
    "DELETE FROM app.chat_citation_blank_queue WHERE false",
    "INSERT INTO app.chat_citation_blank_queue (tenant_id, id, document_id) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid())",
    "CREATE TABLE app.chat_report_probe (x int)",
])
async def test_the_report_connection_cannot_write(statement: str) -> None:
    engine = chat_report.build_engine(url())
    try:
        async with engine.connect() as conn:
            with pytest.raises(DBAPIError) as caught:
                await conn.execute(text(statement))
    finally:
        await engine.dispose()
    assert "read-only" in str(caught.value).lower()


async def test_the_report_changes_no_row(report_world: tuple[WorldTenant, WorldTenant, datetime]) -> None:
    a, _, _ = report_world
    counts_sql = ("SELECT (SELECT count(*) FROM app.messages), (SELECT count(*) FROM app.message_citations), "
                  "(SELECT count(*) FROM app.chat_citation_blank_queue), (SELECT count(*) FROM app.llm_usage_events), "
                  "(SELECT count(*) FROM app.message_feedback), (SELECT count(*) FROM app.conversations)")
    engine = chat_report.build_engine(url())
    try:
        async with engine.connect() as conn:
            before: Any = (await conn.execute(text(counts_sql))).one()
        await chat_report.collect(engine, options(report_world, a))
        async with engine.connect() as conn:
            after: Any = (await conn.execute(text(counts_sql))).one()
    finally:
        await engine.dispose()
    assert tuple(before) == tuple(after)

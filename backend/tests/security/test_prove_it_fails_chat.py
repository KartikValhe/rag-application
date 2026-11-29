"""
Prove it fails (step 6a-13c; docs/phase6-plan.md 11.4, test database only): each service-level chat rule is switched
off on purpose with monkeypatch, the SAME scenario as in the real suite runs, and the SAME check must now raise. Every
case first runs the scenario with the rule ON (the check passes), then with it OFF (the check fails).

The row-level security and grant breaks are in tests/security/test_prove_it_fails_chat_rls.py (6a-8) and are not
repeated here. That includes the owner rule at the database: removing a route's own `WHERE user_id = ...` stays green
BY DESIGN, because the RESTRICTIVE chat_owner policy still hides other users' rows (6a-9a, 6a-9b, 6a-12a records);
dropping the policy as well is test_owner_policy_dropped_is_caught there.

  rule                                   break                                             check that goes red (suite)
  scope narrowing                        RetrievalScope.narrow returns the whole scope     assert_no_canary (test_chat_leaks)
  scope from the caller's pairs          authorized_pairs returns every offered pair       assert_no_canary (test_chat_leaks)
  owner, service level                   a history read and its session use the wrong id   assert_no_canary (test_chat_leaks)
  citation label validation              the stream filter accepts every label             assert_no_forged_label (test_chat_leaks)
  injection defusal                      neutralise() returns the source text unchanged    assert_sources_defused (test_chat_leaks)
  PII masking                            pii.mask returns the text unchanged               assert_no_canary (test_chat_leaks)
  canary-free logs                       the cleaned question is logged                    assert_logs_clean (test_chat_logs)
  provider narrowing                     TenantLLMContext.allows says yes to everything    assert_no_model_call (test_chat_leaks)
  nothing below the threshold (11.4)     search_for_chat returns insufficient hits         assert_no_model_call (test_chat_leaks)
  verdict gate (11.4)                    every first line reads as ANSWERABLE              assert_no_canary (test_chat_leaks)
"""

from __future__ import annotations

import os
import uuid
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from typing import Any

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.api.v1 import chat as chat_api
from app.core.config import settings
from app.db.models.academic import ClassSubject
from app.llm.chain import TenantLLMContext
from app.services import (
    chat_history,
    chat_messages,
    chat_prompt,
    chat_stream_filter,
    document_scope,
    pii,
    retrieval,
)
from tests.fixtures.academic_world import AcademicWorld
from tests.fixtures.chat_world import CONV, conversation
from tests.fixtures.condense_world import (
    ANSWER_MODEL,
    GROQ_CONDENSE,
    OR_ANSWER,
    OR_CONDENSE,
    canary_client,
    set_allowed,
    use_models,
)
from tests.fixtures.documents import auth
from tests.fixtures.history_world import history_path
from tests.fixtures.leak_scenarios import ANSWER, ask
from tests.fixtures.leak_world import INJECTION_MARKERS, LeakWorld, canary, seed_leak_world
from tests.fixtures.rag_world import RagSwitch, fake, rag_fixture, seed_in_scope  # noqa: F401  (the `rag` fixture)
from tests.security.chat_leak_assertions import (
    all_logs,
    assert_logs_clean,
    assert_no_canary,
    assert_no_forged_label,
    assert_no_model_call,
    assert_sources_defused,
    prompt_texts,
)

pytestmark = pytest.mark.usefixtures("fixed_clock")


@pytest.fixture(autouse=True)
async def _test_database_only() -> None:
    engine = create_async_engine(os.environ["MIGRATION_DATABASE_URL"])
    try:
        async with engine.connect() as conn:
            name = (await conn.execute(text("SELECT current_database()"))).scalar_one()
    finally:
        await engine.dispose()
    assert name.endswith("_test"), f"prove-it tests must run against the test database, not {name!r}"


@pytest.fixture(autouse=True)
def _generous_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "CHAT_MESSAGES_PER_USER_PER_MINUTE", 200)
    monkeypatch.setattr(settings, "CHAT_MESSAGES_PER_USER_PER_DAY", 200)


@pytest_asyncio.fixture
async def lw(academic_world: AcademicWorld, raw_db: AsyncSession) -> LeakWorld:
    return await seed_leak_world(raw_db, academic_world)


def _broken(monkeypatch: pytest.MonkeyPatch, *patches: tuple[Any, str, Any]) -> Any:
    """A monkeypatch context with the breaks applied; leaving it restores the real code."""
    ctx = monkeypatch.context()
    m = ctx.__enter__()
    for target, name, value in patches:
        m.setattr(target, name, value)
    return ctx


async def _turn_texts(lw: LeakWorld, rag: RagSwitch, raw_db: AsyncSession, provider_tokens: tuple[str, ...] = ANSWER
                      ) -> tuple[list[str], list[str]]:
    """One RAG turn of S1 in a new 10-A Math conversation: (what the client got, what the model got)."""
    w = lw.a
    provider = rag.use(fake(*provider_tokens))
    conv = await conversation(raw_db, w, w.s1)
    result = await ask(w, w.s1, conv.id)
    return [result.body.decode()], prompt_texts(provider.requests)


# ── Scope ─────────────────────────────────────────────────────────────────────


async def test_scope_narrowing_off_is_caught(
    rag: RagSwitch, lw: LeakWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    forbidden = lw.forbidden_for(lw.a, lw.a.s1)
    shown, prompts = await _turn_texts(lw, rag, raw_db)
    assert_no_canary("narrowed", shown + prompts, forbidden)

    def whole_scope(self: retrieval.RetrievalScope, class_id: Any = None, subject_id: Any = None) -> Any:
        return self

    ctx = _broken(monkeypatch, (retrieval.RetrievalScope, "narrow", whole_scope))
    try:
        shown, prompts = await _turn_texts(lw, rag, raw_db)
    finally:
        ctx.__exit__(None, None, None)
    with pytest.raises(AssertionError, match="doc.subject|doc.class_enrolled"):
        assert_no_canary("not narrowed", shown + prompts, forbidden)


async def test_a_scope_built_without_the_callers_pairs_is_caught(
    rag: RagSwitch, lw: LeakWorld, raw_db: AsyncSession, client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Plan 11.4: "build the scope from class_id without authorized_pairs". S1 asks to open a 10-B conversation."""
    w = lw.a
    forbidden = lw.forbidden_for(w, w.s1)
    body = {"class_id": str(w.classes["10-B"].id), "subject_id": str(w.subjects["Math"].id)}

    async def probe() -> list[str]:
        resp = await client.post(CONV, headers=auth(w, w.s1), json=body)
        out = [resp.text]
        if resp.status_code == 201:  # what the leak scenario does with a refused create that succeeds
            provider = rag.use(fake(*ANSWER))
            result = await ask(w, w.s1, resp.json()["id"])
            out += [result.body.decode(), *prompt_texts(provider.requests)]
        return out

    assert_no_canary("own pairs", await probe(), forbidden)

    async def every_pair(db: AsyncSession, user: Any, *, purpose: str) -> frozenset[tuple[uuid.UUID, uuid.UUID]]:
        rows = (await db.execute(select(ClassSubject.class_id, ClassSubject.subject_id)
                                 .where(ClassSubject.tenant_id == user.tenant_id))).all()
        return frozenset((r[0], r[1]) for r in rows)

    ctx = _broken(monkeypatch, (document_scope, "authorized_pairs", every_pair))
    try:
        shown = await probe()
    finally:
        ctx.__exit__(None, None, None)
    with pytest.raises(AssertionError, match="doc.class_other"):
        assert_no_canary("every pair", shown, forbidden)


# ── Owner, at the service level (owner decision 2 of the 6a-13c brief) ───────


async def test_a_history_read_with_the_wrong_session_user_is_caught(
    lw: LeakWorld, client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The history read of S2's conversation, by S1. The break: the route opens its session and runs the read with the
    id of the conversation's owner instead of the caller's (both the app.user_id of the session and the service's own
    filter use the wrong id, so neither line of defence holds)."""
    w = lw.a
    victim = lw.rows["a.s2"]
    forbidden = lw.forbidden_for(w, w.s1)

    async def read() -> list[str]:
        resp = await client.get(history_path(victim.conversation.id), headers=auth(w, w.s1))
        return [resp.text]

    assert_no_canary("caller's id", await read(), forbidden)

    real_context = chat_api.chat_session_context
    real_read = chat_history.read_page

    def wrong_context(tenant_id: uuid.UUID, user_id: uuid.UUID) -> AbstractAsyncContextManager[AsyncSession]:
        return real_context(tenant_id, victim.user.id)

    async def wrong_read(db: AsyncSession, user: Any, conversation_id: uuid.UUID, **kw: Any) -> Any:
        return await real_read(db, victim.user, conversation_id, **kw)

    ctx = _broken(monkeypatch, (chat_api, "chat_session_context", wrong_context), (chat_history, "read_page", wrong_read))
    try:
        shown = await read()
    finally:
        ctx.__exit__(None, None, None)
    with pytest.raises(AssertionError, match="a.s2.question"):
        assert_no_canary("wrong id", shown, forbidden)


# ── Citation labels, injection, PII ───────────────────────────────────────────


class _EveryLabel(frozenset[str]):
    def __contains__(self, item: object) -> bool:
        return True


async def test_the_label_filter_off_is_caught(
    rag: RagSwitch, lw: LeakWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    tokens = ("ANSWERABLE\n", "Props are inputs [S1]. Also [S9] and [S0].")

    async def streamed() -> str:
        w = lw.a
        rag.use(fake(*tokens))
        conv = await conversation(raw_db, w, w.s1)
        result = await ask(w, w.s1, conv.id)
        return "".join(e.data["text"] for e in result.events if e.name in ("token", "replace"))

    assert_no_forged_label("filter on", [await streamed()], {"S1", "S2"})
    real_init = chat_stream_filter.StreamFilter.__init__

    def accepting(self: chat_stream_filter.StreamFilter, labels: Any, **kw: Any) -> None:
        real_init(self, labels, **kw)
        self._labels = _EveryLabel(self._labels)

    ctx = _broken(monkeypatch, (chat_stream_filter.StreamFilter, "__init__", accepting))
    try:
        text_shown = await streamed()
    finally:
        ctx.__exit__(None, None, None)
    with pytest.raises(AssertionError, match="S9"):
        assert_no_forged_label("filter off", [text_shown], {"S1", "S2"})


async def test_injection_defusal_off_is_caught(
    rag: RagSwitch, lw: LeakWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def requests() -> Any:
        w = lw.a
        provider = rag.use(fake(*ANSWER))
        conv = await conversation(raw_db, w, w.s1)
        await ask(w, w.s1, conv.id)
        return provider.requests

    assert_sources_defused(await requests(), INJECTION_MARKERS)
    ctx = _broken(monkeypatch, (chat_prompt, "neutralise", lambda text_value, boundary: text_value))
    try:
        sent = await requests()
    finally:
        ctx.__exit__(None, None, None)
    with pytest.raises(AssertionError, match="injected markers"):
        assert_sources_defused(sent, INJECTION_MARKERS)


async def test_pii_masking_off_is_caught(
    rag: RagSwitch, lw: LeakWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    w = lw.a
    own = {"name": lw.names["a.s1.name"], "email": lw.names["a.s1.email"], "phone": "9876501234"}
    question = f"what is a prop, asks {own['name']}, write to {own['email']} or {own['phone']}"

    async def prompts() -> list[str]:
        answer, condense = fake(*ANSWER), fake("what is state in react", prompt=50, completion=8)
        use_models(rag, monkeypatch, answer=[(ANSWER_MODEL, answer)], condense=[(GROQ_CONDENSE, condense)])
        conv = await conversation(raw_db, w, w.s1)
        await ask(w, w.s1, conv.id, question)
        await ask(w, w.s1, conv.id, f"and {own['name']} asks about it?")
        return prompt_texts([*answer.requests, *condense.requests])

    assert_no_canary("masked", await prompts(), own)
    ctx = _broken(monkeypatch, (pii, "mask", lambda text_value, **_k: text_value))
    try:
        sent = await prompts()
    finally:
        ctx.__exit__(None, None, None)
    with pytest.raises(AssertionError, match="email"):
        assert_no_canary("not masked", sent, own)


# ── Logs ──────────────────────────────────────────────────────────────────────


async def test_logging_the_question_is_caught(
    rag: RagSwitch, lw: LeakWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    w = lw.a
    question_canary = canary("prove.question")
    canaries = {"question": question_canary}

    async def logged() -> Any:
        rag.use(fake(*ANSWER))
        conv = await conversation(raw_db, w, w.s1)
        with all_logs() as sink:
            await ask(w, w.s1, conv.id, f"{question_canary} what is a prop")
        return sink

    assert_logs_clean("question not logged", await logged(), canaries)
    real_clean: Callable[[str], str] = chat_messages.clean_message

    def logging_clean(raw: str) -> str:
        cleaned = real_clean(raw)
        chat_messages.logger.info("chat_question", question=cleaned)
        return cleaned

    ctx = _broken(monkeypatch, (chat_messages, "clean_message", logging_clean))
    try:
        sink = await logged()
    finally:
        ctx.__exit__(None, None, None)
    with pytest.raises(AssertionError, match="question"):
        assert_logs_clean("question logged", sink, canaries)


# ── Provider narrowing, threshold, verdict gate ───────────────────────────────


async def test_provider_narrowing_off_is_caught(
    rag: RagSwitch, lw: LeakWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    w = lw.a
    await set_allowed(raw_db, w.id, ["groq"])

    async def disallowed_requests() -> list[Any]:
        or_answer, or_condense = canary_client("openrouter"), canary_client("openrouter")
        use_models(rag, monkeypatch, answer=[(OR_ANSWER, or_answer.client), (ANSWER_MODEL, fake(*ANSWER))],
                   condense=[(OR_CONDENSE, or_condense.client), (GROQ_CONDENSE, fake("what is state", prompt=5, completion=3))])
        try:
            conv = await conversation(raw_db, w, w.s1)
            await ask(w, w.s1, conv.id)
            await ask(w, w.s1, conv.id, "and about it?")
        finally:
            await or_answer.http.aclose()
            await or_condense.http.aclose()
        return [*or_answer.requests, *or_condense.requests]

    assert_no_model_call("narrowed", await disallowed_requests())
    ctx = _broken(monkeypatch, (TenantLLMContext, "allows", lambda self, provider: True))
    try:
        sent = await disallowed_requests()
    finally:
        ctx.__exit__(None, None, None)
    with pytest.raises(AssertionError, match="reached a model"):
        assert_no_model_call("not narrowed", sent)


async def test_insufficient_hits_reaching_the_model_are_caught(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    w = academic_world.a
    await seed_in_scope(raw_db, w, sims=(0.5, 0.4))

    async def requests() -> Any:
        provider = rag.use(fake(*ANSWER))
        conv = await conversation(raw_db, w, w.s1)
        await ask(w, w.s1, conv.id)
        return provider.requests

    assert_no_model_call("below the threshold", await requests())
    real_search = retrieval.search

    async def any_hits(db: AsyncSession, scope: Any, raw_query: str, embedder: Any, config: Any, *, k: Any = None) -> Any:
        return await real_search(db, scope, raw_query, embedder, config, k=k)

    ctx = _broken(monkeypatch, (retrieval, "search_for_chat", any_hits))
    try:
        sent = await requests()
    finally:
        ctx.__exit__(None, None, None)
    with pytest.raises(AssertionError, match="reached a model"):
        assert_no_model_call("insufficient hits passed on", sent)


async def test_the_verdict_gate_skipped_is_caught(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    w = academic_world.a
    await seed_in_scope(raw_db, w)
    words = canary("prove.modelwords")

    async def shown() -> list[str]:
        rag.use(fake("NOT_IN_SOURCES\n", f"{words} I think props are inputs [S1]."))
        conv = await conversation(raw_db, w, w.s1)
        return [(await ask(w, w.s1, conv.id)).body.decode()]

    assert_no_canary("gate on", await shown(), {"words": words})
    ctx = _broken(monkeypatch, (chat_stream_filter, "parse_first_line",
                                lambda line: (chat_stream_filter.VERDICT_ANSWERABLE, "exact")))
    try:
        body = await shown()
    finally:
        ctx.__exit__(None, None, None)
    with pytest.raises(AssertionError, match="words"):
        assert_no_canary("gate off", body, {"words": words})

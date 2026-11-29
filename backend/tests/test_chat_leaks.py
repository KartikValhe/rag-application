"""
tests/test_chat_leaks.py
────────────────────────
Step 6a-13c, the chat leak suite (docs/phase6-plan.md 11.2, 11.3; exit criteria of 6a-13). Canary strings are planted
in another tenant, in other users' conversations of the same tenant (one of them in the same class and subject), in
classes and subjects the conversation is not about, in unpublished, archived and deleted documents, in timetables of
classes the caller has no lecture in, in other users' names and e-mail addresses and in another tenant's settings
(tests/fixtures/leak_world.py). Each caller (a student, a teacher and an admin) then calls every chat route it can reach
(tests/fixtures/leak_scenarios.py) through the full app with the real roles and row-level security, and NOTHING planted
may appear anywhere it can read: response bodies and headers, every SSE event, history, citations, error texts,
feedback and settings routes, nor in any prompt sent to a model (a model can repeat its prompt).

Also here, one rule each (the prove-it file breaks each of them and shows the named test going red):
  - fields no caller gets: document, version and chunk ids, file names, scores, flag marks (plan 8.2: the staff shape
    is not built, so nobody gets them);
  - a purged document's citation reads blank in its owner's history after the blanking run (C21);
  - the caller's own name, e-mail and phone number never reach a model, in the answer or in the condense prompt (9.5);
  - an injection attempt in a source reaches the model defused (5.3);
  - an invented citation label never reaches the client, in the stream or the history (6.2, 6.3);
  - a provider the tenant does not allow never receives a request (6a-11).
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator

import pytest
import pytest_asyncio
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.config import settings
from app.workers.db import TenantRef
from tests.fixtures.academic_world import AcademicWorld
from tests.fixtures.chat_world import conversation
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
from tests.fixtures.history_world import BASE_TIME, citation, exchange, history_path
from tests.fixtures.leak_scenarios import ANSWER, ask, caller_session
from tests.fixtures.leak_world import INJECTION_MARKERS, LeakWorld, canary, seed_leak_world
from tests.fixtures.maint_world import make_maint_engine, make_maintenance
from tests.fixtures.rag_world import RagSwitch, fake, rag_fixture, seed_in_scope  # noqa: F401  (the `rag` fixture)
from tests.fixtures.worker import FakeClock
from tests.security.chat_leak_assertions import (
    assert_no_canary,
    assert_no_forged_label,
    assert_no_model_call,
    assert_no_staff_fields,
    assert_sources_defused,
    found_canaries,
    labels_in,
    prompt_texts,
)

pytestmark = pytest.mark.usefixtures("fixed_clock")

CALLERS = ("s1", "t1", "admin")


@pytest.fixture(autouse=True)
def _generous_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    """The scenario sends many questions; the limits themselves are tested in test_chat_message_api.py."""
    monkeypatch.setattr(settings, "CHAT_MESSAGES_PER_USER_PER_MINUTE", 200)
    monkeypatch.setattr(settings, "CHAT_MESSAGES_PER_USER_PER_DAY", 200)
    monkeypatch.setattr(settings, "CHAT_CONVERSATIONS_PER_USER_PER_HOUR", 200)


@pytest_asyncio.fixture
async def lw(academic_world: AcademicWorld, raw_db: AsyncSession) -> LeakWorld:
    return await seed_leak_world(raw_db, academic_world)


# ── Everything a caller can read ──────────────────────────────────────────────


@pytest.mark.parametrize("role", CALLERS)
async def test_nothing_planted_reaches_any_route_event_or_prompt(
    rag: RagSwitch, lw: LeakWorld, client: AsyncClient, role: str
) -> None:
    w = lw.a
    user = getattr(w, role)
    result = await caller_session(client, lw, w, user, rag)
    forbidden = lw.forbidden_for(w, user)

    assert_no_canary(f"{role}: responses", result.seen.texts, forbidden, result.seen.where)
    assert_no_canary(f"{role}: model prompts", prompt_texts(result.requests), forbidden)
    assert_no_staff_fields(f"{role}: responses", result.seen.bodies, result.seen.texts, lw.staff_only_values())

    # The scenario really reached every path (a check that sees nothing proves nothing).
    turns = result.turns
    assert turns["ask.rag"].first("done")["outcome"] == "answered"
    assert turns["ask.rag"].first("citations")["items"]
    assert turns["ask.fallback"].first("done")["outcome"] == "fallback_retrieval_only"
    assert turns["ask.embedding_failure"].first("error")["code"] == "search_unavailable"
    assert turns["ask.schedule"].first("meta")["route"] in ("schedule", "clarify")
    assert result.requests, "no prompt reached the model"
    # Another user's client_request_id starts a new turn in the caller's conversation: never their 409.
    for where, turn in turns.items():
        if where.startswith("ask.foreign_crid."):
            assert turn.status == 200 and turn.names[0] == "meta", where
    # Every "not yours" is the same generic 404 as an id that exists nowhere (no 403, no other body).
    for where, status, body in result.not_found:
        assert (status, body) == (404, result.generic_404), where


async def test_the_settings_routes_show_only_the_callers_own_tenant(
    lw: LeakWorld, client: AsyncClient, raw_db: AsyncSession
) -> None:
    w = lw.a
    texts: list[str] = []
    retention_seen: list[object] = []
    for method, body in (("GET", None), ("PATCH", {"daily_token_budget": 1234}), ("PATCH", {"retention_days": 45})):
        resp = await client.request(method, "/api/v1/admin/chat/settings", headers=auth(w, w.admin), json=body)
        assert resp.status_code == 200, resp.text
        texts.append(resp.text)
        retention_seen.append(resp.json()["retention_days"])
    assert retention_seen == [None, None, 45], "tenant a's own values, never tenant b's"
    assert lw.b_retention_days not in retention_seen
    for role in ("s1", "t1"):
        resp = await client.get("/api/v1/admin/chat/settings", headers=auth(w, getattr(w, role)))
        assert resp.status_code == 403
        texts.append(resp.text)
    assert_no_canary("settings", texts, {**lw.settings_canaries, **lw.forbidden_for(w, w.admin)})
    # tenant b's row is untouched by tenant a's admin
    await raw_db.commit()
    stored = (await raw_db.execute(text("SELECT chat_daily_token_budget, chat_retention_days FROM app.tenant_settings "
                                        "WHERE tenant_id = :t"), {"t": lw.b.id})).one()
    assert (str(stored[0]), stored[1]) == (lw.settings_canaries["settings.b.budget"], lw.b_retention_days)


# ── Removed documents ─────────────────────────────────────────────────────────


@pytest_asyncio.fixture
async def maint_engine() -> AsyncIterator[AsyncEngine]:
    engine = make_maint_engine()
    yield engine
    await engine.dispose()


async def test_a_purged_documents_citation_reads_blank_in_its_owners_history(
    lw: LeakWorld, client: AsyncClient, raw_db: AsyncSession, maint_engine: AsyncEngine
) -> None:
    """The snapshot of a cited passage stays readable until the document is purged; the purge queues it and the
    blanking run empties snippet and heading for every user (C21). After it, the owner's history shows neither."""
    w = lw.a
    purged = {"snippet": canary("purged.snippet"), "heading": canary("purged.heading")}
    conv = await conversation(raw_db, w, w.s1)
    ex = await exchange(raw_db, w, w.s1, conv.id, "what is a prop", "props are inputs [S1].", at=BASE_TIME)
    doc_id = uuid.uuid4()
    await citation(raw_db, w, w.s1, ex.answer, heading_path=purged["heading"], snippet=purged["snippet"])
    await raw_db.execute(text("UPDATE app.message_citations SET document_id = :d WHERE message_id = :m"),
                         {"d": doc_id, "m": ex.answer.id})
    await raw_db.commit()
    before = await client.get(history_path(conv.id), headers=auth(w, w.s1))
    assert found_canaries([before.text], purged) == ["heading", "snippet"], "the snapshot is readable before the purge"

    await raw_db.execute(text("INSERT INTO app.chat_citation_blank_queue (tenant_id, document_id) VALUES (:t, :d)"),
                         {"t": w.id, "d": doc_id})
    await raw_db.commit()
    await make_maintenance(maint_engine, FakeClock(BASE_TIME)).drain_blank_queue(TenantRef(w.id))

    after = await client.get(history_path(conv.id), headers=auth(w, w.s1))
    assert after.status_code == 200
    assert_no_canary("history after the purge", [after.text], purged)
    (item,) = [m for m in after.json()["items"] if m["role"] == "assistant"]
    assert [(c["snippet"], c["heading_path"]) for c in item["citations"]] == [("", "")]


# ── One rule each ─────────────────────────────────────────────────────────────


async def test_the_callers_own_name_email_and_phone_never_reach_a_model(
    rag: RagSwitch, lw: LeakWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Plan 9.5: the model gets a masked copy, in the answer prompt and in the condense prompt (history included)."""
    w = lw.a
    first_name = lw.names["a.s1.name"]
    own = {"name": first_name, "email": lw.names["a.s1.email"], "phone": "9876501234"}
    question = f"what is a prop, asks {first_name}, write to {own['email']} or {own['phone']}"
    answer_provider = fake(*ANSWER)
    condense_provider = fake("what is state in react", prompt=50, completion=8)
    use_models(rag, monkeypatch, answer=[(ANSWER_MODEL, answer_provider)], condense=[(GROQ_CONDENSE, condense_provider)])
    conv = await conversation(raw_db, w, w.s1)
    first = await ask(w, w.s1, conv.id, question)
    follow = await ask(w, w.s1, conv.id, f"and {first_name} asks about it?")
    assert first.first("done")["outcome"] == follow.first("done")["outcome"] == "answered"
    assert condense_provider.requests, "the follow-up was condensed"
    assert_no_canary("answer and condense prompts", prompt_texts([*answer_provider.requests, *condense_provider.requests]), own)
    assert "[name]" in answer_provider.requests[0].messages[-1].content


async def test_an_injection_attempt_in_a_source_reaches_the_model_defused(rag: RagSwitch, lw: LeakWorld,
                                                                          raw_db: AsyncSession) -> None:
    """Plan 5.3: the class material holds a fake closing tag, a fake block with a label, a verdict word and a label;
    in the prompt none of them is left as written (the block cannot be closed, no label or verdict can be faked)."""
    w = lw.a
    provider = rag.use(fake(*ANSWER))
    conv = await conversation(raw_db, w, w.s1)
    result = await ask(w, w.s1, conv.id)
    assert result.first("done")["outcome"] == "answered"
    assert "State is data" in provider.requests[0].messages[-1].content, "the injected source was in the prompt"
    assert_sources_defused(provider.requests, INJECTION_MARKERS)


async def test_an_invented_citation_label_never_reaches_the_client(
    rag: RagSwitch, lw: LeakWorld, client: AsyncClient, raw_db: AsyncSession
) -> None:
    """Plan 6.2, 6.3, 11.3: labels beyond the table, S0, a label split over tokens and a group with one invented label;
    the client and the history get only labels of the turn's own table, and every citation is the server's."""
    w = lw.a
    provider = rag.use(fake("ANSWERABLE\n", "Props are inputs [S1]. Also [S9] and [S", "7] and [S0] and [S2, S8]."))
    conv = await conversation(raw_db, w, w.s1)
    result = await ask(w, w.s1, conv.id)
    table = {f"S{i}" for i in range(1, len(provider.requests[0].messages[-1].content.split("<source-")))}
    assert table == {"S1", "S2"}
    history = await client.get(history_path(conv.id), headers=auth(w, w.s1))
    # The answer text: every token and replace event, and the stored content the history returns. (A snippet is the
    # source's own text and may hold anything, here the injected "[S3]": it is never parsed for labels.)
    streamed = "".join(e.data["text"] for e in result.events if e.name in ("token", "replace"))
    stored = [m["content"] for m in history.json()["items"] if m["role"] == "assistant"]
    assert labels_in(streamed), "the answer carries labels"
    assert_no_forged_label("stream and history", [streamed, *stored], table)
    items = result.first("citations")["items"]
    assert {i["label"] for i in items} <= table
    assert {i["document_title"] for i in items} == {"Intro to React"}


async def test_a_provider_the_tenant_does_not_allow_never_receives_anything(
    rag: RagSwitch, lw: LeakWorld, raw_db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """6a-11: allowed_llm_providers = ["groq"]: the OpenRouter models come FIRST in both chains, and their transport
    stays empty (no question, no source, no history ever leaves for them); groq answers and condenses."""
    w = lw.a
    await set_allowed(raw_db, w.id, ["groq"])
    or_answer, or_condense = canary_client("openrouter"), canary_client("openrouter")
    groq_answer = fake(*ANSWER)
    groq_condense = fake("what is state in react", prompt=50, completion=8)
    use_models(rag, monkeypatch, answer=[(OR_ANSWER, or_answer.client), (ANSWER_MODEL, groq_answer)],
               condense=[(OR_CONDENSE, or_condense.client), (GROQ_CONDENSE, groq_condense)])
    try:
        conv = await conversation(raw_db, w, w.s1)
        await ask(w, w.s1, conv.id)
        follow = await ask(w, w.s1, conv.id, "and about it?")
    finally:
        await or_answer.http.aclose()
        await or_condense.http.aclose()
    assert follow.first("done")["outcome"] == "answered"
    assert groq_answer.requests and groq_condense.requests
    assert_no_model_call("openrouter answer model", or_answer.requests)
    assert_no_model_call("openrouter condense model", or_condense.requests)


async def test_below_threshold_material_and_a_refusal_show_no_model_text(
    rag: RagSwitch, academic_world: AcademicWorld, raw_db: AsyncSession
) -> None:
    """Plan 4.4, 5.6: with nothing above the threshold the model is not called; a NOT_IN_SOURCES answer shows the fixed
    text and never the model's own words."""
    w = academic_world.a
    words = canary("model.words")
    provider = rag.use(fake("NOT_IN_SOURCES\n", f"{words} I think props are"))
    conv = await conversation(raw_db, w, w.s1)  # no class material at all
    nothing = await ask(w, w.s1, conv.id)
    assert nothing.first("done")["outcome"] == "not_found"
    assert_no_model_call("no class material", provider.requests)
    await seed_in_scope(raw_db, w, sims=(0.5, 0.4))  # below RETRIEVAL_MIN_SIMILARITY
    below = await ask(w, w.s1, conv.id)
    assert below.first("done")["outcome"] == "not_found"
    assert_no_model_call("below the threshold", provider.requests)
    await seed_in_scope(raw_db, w)
    refused = await ask(w, w.s1, conv.id)
    assert refused.first("done")["outcome"] == "refused_by_model" and provider.requests
    assert_no_canary("refusal", [refused.body.decode()], {"words": words})


def test_a_number_canary_matches_only_as_a_whole_number() -> None:
    """A numeric canary (tenant b's budget) is found as a number, never as digits inside a longer number, a
    timestamp's microseconds or an id (the 6a-13c gate run once matched a 6-digit budget by chance)."""
    hit = {"budget": "9123456"}
    assert found_canaries(['{"daily_token_budget":9123456}'], hit) == ["budget"]
    assert found_canaries(['"created_at":"2026-11-29T10:00:00.912345+00:00"', "id 19123456a", "91234567"], hit) == []
    with pytest.raises(AssertionError, match="settings.get"):
        assert_no_canary("labels", ["nothing", '{"x": 9123456}'], hit, ["list", "settings.get"])

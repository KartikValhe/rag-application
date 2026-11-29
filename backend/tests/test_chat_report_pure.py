"""
tests/test_chat_report_pure.py
──────────────────────────────
The safety rules of app/scripts/chat_report.py (step 6a-13d) that need no database. The database half (planted text
never printed, read-only connection, the numbers themselves) is tests/test_chat_report.py.

  1. development only: refused before any connection is built;
  2. the superuser URL, never the API URL;
  3. read only: every statement is a SELECT with no write keyword;
  4. no text column: every text-typed column of the chat tables is either a fixed vocabulary or on the deny list, and no
     statement names a denied column;
  5. the report types hold numbers, ids and fixed words only;
  6. the engine hides SQL parameters and opens read-only.
"""

from __future__ import annotations

import argparse
import dataclasses
import re
import typing
from datetime import UTC, datetime

import pytest
from sqlalchemy import String, Text
from sqlalchemy.dialects.postgresql import ARRAY

from app.core.config import Settings
from app.db.models.chat import (
    ChatCitationBlankQueue,
    Conversation,
    Message,
    MessageCitation,
    MessageFeedback,
)
from app.db.models.llm_usage import LLMUsageEvent
from app.scripts import chat_report

# ── 1 and 2: where and with what it runs ──────────────────────────────────────


def _settings(environment: str) -> Settings:
    base = Settings(ENVIRONMENT="development")
    return base.model_copy(update={"ENVIRONMENT": environment})


@pytest.mark.parametrize("environment", ["production", "staging", "test", ""])
def test_the_report_refuses_outside_development(environment: str) -> None:
    problems = chat_report.refusals(_settings(environment))
    assert problems and "development" in problems[0]


def test_the_report_may_run_in_development() -> None:
    assert chat_report.refusals(_settings("development")) == []


async def test_a_refusal_happens_before_any_connection_is_built(monkeypatch: pytest.MonkeyPatch) -> None:
    def forbidden(url: str) -> object:
        raise AssertionError("the engine was built although the environment is not development")

    monkeypatch.setattr(chat_report, "build_engine", forbidden)
    args = chat_report.parse_args([])
    assert await chat_report.run(args, s=_settings("production")) == 2


async def test_the_report_connects_with_the_migration_url_and_never_the_api_url(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[str] = []

    class FakeEngine:
        async def dispose(self) -> None:
            return None

    def build(url: str) -> object:
        seen.append(url)
        return FakeEngine()

    async def collect(engine: object, opts: chat_report.Options) -> chat_report.Report:
        return chat_report.Report("a", "b", 0, 0, 0, None, [])

    monkeypatch.setattr(chat_report, "build_engine", build)
    monkeypatch.setattr(chat_report, "collect", collect)
    s = _settings("development").model_copy(update={
        "MIGRATION_DATABASE_URL": "postgresql+asyncpg://migration-user@host/db_test",
        "DATABASE_URL": "postgresql+asyncpg://api-user@host/db_test",
    })
    assert await chat_report.run(chat_report.parse_args([]), s=s) == 0
    assert seen == ["postgresql+asyncpg://migration-user@host/db_test"]


def test_the_engine_opens_read_only_and_hides_parameters() -> None:
    engine = chat_report.build_engine("postgresql+asyncpg://u:p@localhost:1/x_test")
    assert engine.sync_engine.hide_parameters is True
    assert chat_report.READ_ONLY_SERVER_SETTINGS["default_transaction_read_only"] == "on"
    assert "statement_timeout" in chat_report.READ_ONLY_SERVER_SETTINGS


# ── 3 and 4: the statements ───────────────────────────────────────────────────


def test_every_statement_passes_its_own_rules() -> None:
    for sql in chat_report.ALL_QUERIES:
        for tenants in ("", chat_report._TENANTS):
            chat_report.check_statement(sql.format(tenants=tenants))
    assert len(chat_report.ALL_QUERIES) == 8


@pytest.mark.parametrize("sql", [
    "INSERT INTO app.messages (id) VALUES (1)",
    "UPDATE app.messages SET outcome = 'answered'",
    "DELETE FROM app.messages",
    "WITH x AS (DELETE FROM app.messages RETURNING 1) SELECT 1",
    "SELECT 1; DROP TABLE app.messages",
    "SELECT 1; truncate app.messages",
    "  select tenant_id from app.messages; update app.messages set partial = false",
    "COPY app.messages TO STDOUT",
])
def test_a_statement_that_could_write_is_refused(sql: str) -> None:
    with pytest.raises(ValueError):
        chat_report.check_statement(sql)


@pytest.mark.parametrize("column", chat_report.FORBIDDEN_COLUMNS)
def test_a_statement_that_names_a_text_column_is_refused(column: str) -> None:
    with pytest.raises(ValueError):
        chat_report.check_statement(f"SELECT tenant_id, {column} FROM app.messages")
    with pytest.raises(ValueError):
        chat_report.check_statement(f"SELECT count(*) FROM app.messages WHERE {column} IS NOT NULL")


def _text_columns() -> set[str]:
    names: set[str] = set()
    for model in (Conversation, Message, MessageCitation, MessageFeedback, ChatCitationBlankQueue, LLMUsageEvent):
        for column in model.__table__.columns:
            kind = column.type
            if isinstance(kind, String | Text) or (isinstance(kind, ARRAY) and isinstance(kind.item_type, String | Text)):
                names.add(column.name)
    return names


def test_every_text_column_of_the_chat_tables_is_either_a_fixed_vocabulary_or_denied() -> None:
    """A new text column cannot slip into a statement unnoticed: it must be added to FORBIDDEN_COLUMNS (or, if its
    values are a checked vocabulary, to VOCABULARY_COLUMNS) by a person who decided."""
    undecided = _text_columns() - set(chat_report.FORBIDDEN_COLUMNS) - set(chat_report.VOCABULARY_COLUMNS)
    # these are fixed vocabularies or labels that the report never selects (decided in 6a-13d)
    never_selected = {"router_confidence", "label", "file_kind", "location_kind", "prompt_version", "intent"}
    assert undecided <= never_selected, f"text columns with no decision in chat_report: {sorted(undecided - never_selected)}"
    for sql in chat_report.ALL_QUERIES:
        assert not (set(re.findall(r"[a-z_]+", sql.lower())) & never_selected)


def test_the_statements_read_only_vocabulary_text_columns() -> None:
    text_columns = _text_columns()
    for sql in chat_report.ALL_QUERIES:
        words = set(re.findall(r"[a-z_]+", sql.lower()))
        assert (words & text_columns) <= set(chat_report.VOCABULARY_COLUMNS), sorted(words & text_columns)


# ── 5: the report holds numbers, ids and fixed words ──────────────────────────

_ALLOWED_FIELD_TYPES = {
    "int", "float", "float | None", "int | None", "str", "dict[str, int]", "dict[str, LanguageStats]",
    "list[TenantReport]",
}
_ID_OR_DATE_STRINGS = {("TenantReport", "tenant_id"), ("Report", "since"), ("Report", "until")}


def test_the_report_types_hold_only_numbers_ids_and_fixed_words() -> None:
    for cls in (chat_report.LanguageStats, chat_report.TenantReport, chat_report.Report):
        hints = typing.get_type_hints(cls)
        for field in dataclasses.fields(cls):
            shown = str(field.type)
            assert shown in _ALLOWED_FIELD_TYPES, f"{cls.__name__}.{field.name}: {shown}"
            if shown == "str":
                assert (cls.__name__, field.name) in _ID_OR_DATE_STRINGS, f"a free-text field: {cls.__name__}.{field.name}"
            assert field.name in hints


def test_no_field_of_the_report_is_named_like_a_text_column() -> None:
    names = {f.name for cls in (chat_report.LanguageStats, chat_report.TenantReport, chat_report.Report)
             for f in dataclasses.fields(cls)}
    assert not names & set(chat_report.FORBIDDEN_COLUMNS)


# ── The arithmetic ────────────────────────────────────────────────────────────


def test_rates_use_the_documented_denominators() -> None:
    t = chat_report.TenantReport(tenant_id="t")
    chat_report._fill_turns(t, [
        ("rag", "answered", "en", 6), ("rag", "not_found", "en", 2), ("rag", "no_valid_citations", "en", 1),
        ("rag", "refused_by_model", "mr", 1), ("rag", "fallback_retrieval_only", "mr", 1),
        ("schedule", "schedule_answered", "en", 5), ("rag", "cancelled", "en", 1), ("rag", "interrupted", "en", 1),
        ("rag", "pending", "en", 4),
    ])
    assert t.turns == 18 and t.pending_in_range == 4  # pending rows are counted apart
    assert t.languages["en"].rag_turns == 11 and t.languages["en"].refusals == 3
    assert t.languages["en"].refusal_rate == round(3 / 11, 4) and t.languages["en"].replace_per_100 == round(100 / 11, 2)
    assert t.languages["mr"].rag_turns == 2 and t.languages["mr"].replaces == 1 and t.languages["mr"].replace_per_100 == 50.0
    assert t.refusal_rate == round(4 / 13, 4) and t.replace_per_100 == round(100 * 2 / 13, 2)
    assert t.fallback_rate == round(1 / 18, 4) and t.cancelled_rate == round(1 / 18, 4)
    assert t.by_route_outcome["schedule/schedule_answered"] == 5


def test_a_ratio_without_a_denominator_is_none_not_zero() -> None:
    assert chat_report.ratio(0, 0) is None and chat_report.ratio(1, 4) == 0.25
    t = chat_report.TenantReport(tenant_id="t")
    chat_report._fill_turns(t, [])
    assert t.refusal_rate is None and t.fallback_rate is None and t.languages == {}


def test_options_default_to_the_last_seven_days() -> None:
    args = chat_report.parse_args([])
    now = datetime(2026, 11, 29, 12, 0, tzinfo=UTC)
    opts = chat_report.options_from(args, now)
    assert opts.until == now and (opts.until - opts.since).days == 7 and opts.tenants == () and opts.top == 20


def test_options_read_days_tenants_and_a_range() -> None:
    args = chat_report.parse_args(["--since", "2026-11-01", "--until", "2026-11-08", "--tenant",
                                   "11111111-1111-4111-8111-111111111111", "--top", "3", "--json"])
    opts = chat_report.options_from(args)
    assert opts.since.isoformat().startswith("2026-11-01") and opts.until.isoformat().startswith("2026-11-08")
    assert [str(t) for t in opts.tenants] == ["11111111-1111-4111-8111-111111111111"] and opts.top == 3 and args.json
    for bad in (["--days", "0"], ["--tenant", "not-a-uuid"], ["--since", "yesterday"], ["--top", "x"]):
        with pytest.raises((SystemExit, argparse.ArgumentTypeError)):
            chat_report.parse_args(bad)

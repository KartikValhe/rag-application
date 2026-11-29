"""
app/scripts/chat_report.py
──────────────────────────
Numbers about the chat, per tenant, for a date range (docs/phase6-plan.md 10.2, R20; step 6a-13d). For the owner and
developers: counts, ratios, latency percentiles, token sums, the depth of the citation-blank queue and the age of its
oldest row. NEVER any text.

    python -m app.scripts.chat_report [--days 7 | --since 2026-11-01 --until 2026-11-08] [--tenant <uuid> ...]
                                      [--top 20] [--json]

The safety rules (each one has a test in tests/test_chat_report.py, and a break of each is red):

  1. Development only. Like eval_*, the script refuses when ENVIRONMENT is not development, before it opens a connection.
  2. The superuser URL (MIGRATION_DATABASE_URL), because the API role cannot count other users' rows (the owner policy)
     and the maintenance role has no grant on the usage table. A production operator cannot use this: a read-only
     reporting role is backlog B112 (before the pilot).
  3. Read only, twice: the connection opens with default_transaction_read_only = on, and every statement of this module
     is a SELECT (the tests read the SQL text).
  4. No text column is ever selected: no message content, title, snippet, heading, document title, retrieval query,
     feedback comment, file name, e-mail or name. A deny list of those column names is checked against every statement.
     Tenants are printed by id only (a slug or a name is not needed to read the numbers). Provider and model names are
     not printed either: the usage numbers are grouped by purpose and outcome.
  5. Every value in a report is a number, a boolean, an id or a fixed word of this module (route, outcome, language,
     purpose: the vocabularies of the CHECK constraints). The report types hold nothing else.
  6. The engine hides SQL parameters in errors (hide_parameters) like every engine under app/.

Replace events (plan 12, review 6-0b) are not stored; a retraction shows as the outcome `no_valid_citations` or
`refused_by_model`, so "replace per 100 answers" counts those two outcomes among the RAG answers.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import sys
import uuid
from collections.abc import Sequence
from dataclasses import asdict, dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final

from sqlalchemy import ARRAY, bindparam, text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from app.core.config import Settings, settings

# What counts as a refusal and as a retraction (plan 10.2, 12)
REFUSAL_OUTCOMES: Final = ("not_found", "refused_by_model", "no_valid_citations")
REPLACE_OUTCOMES: Final = ("refused_by_model", "no_valid_citations")
FALLBACK_OUTCOMES: Final = ("fallback_retrieval_only", "budget_retrieval_only")

# Column names no statement of this module may mention (rule 4). Checked by the tests against every SQL text.
FORBIDDEN_COLUMNS: Final = (
    "content", "title", "snippet", "heading_path", "document_title", "retrieval_query", "comment", "retrieval",
    "guardrail", "rule_ids", "email", "full_name", "name", "slug", "phone", "file_name", "filename", "storage_key",
    "client_request_id", "provider", "model_key",
)

# The only text-typed columns the statements may read: every value is a word of a CHECK constraint (fixed vocabularies),
# never user text. The tests check that every OTHER text column of the chat tables is in FORBIDDEN_COLUMNS.
VOCABULARY_COLUMNS: Final = ("role", "route", "outcome", "language", "purpose")

_TENANTS = "AND tenant_id = ANY(:tenants)"

# Every statement is a SELECT. `{tenants}` is replaced by the fixed clause above or by nothing: no value is ever
# formatted into a statement; the values are bound parameters.
Q_TURNS: Final = """
SELECT tenant_id, route, outcome, language, count(*) AS n
FROM app.messages
WHERE role = 'assistant' AND outcome IS NOT NULL AND created_at >= :since AND created_at < :until {tenants}
GROUP BY tenant_id, route, outcome, language
"""
Q_QUALITY: Final = """
SELECT tenant_id,
       count(*) FILTER (WHERE route = 'rag') AS rag_turns,
       coalesce(sum(invalid_citation_count) FILTER (WHERE route = 'rag'), 0) AS invalid_citations,
       count(*) FILTER (WHERE needs_review) AS needs_review,
       count(*) FILTER (WHERE partial) AS partial_turns
FROM app.messages
WHERE role = 'assistant' AND outcome IS NOT NULL AND outcome <> 'pending'
  AND created_at >= :since AND created_at < :until {tenants}
GROUP BY tenant_id
"""
Q_LATENCY: Final = """
SELECT tenant_id,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY (latency_ms ->> 'first_token')::numeric)
           FILTER (WHERE latency_ms ? 'first_token') AS first_token_p50,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY (latency_ms ->> 'first_token')::numeric)
           FILTER (WHERE latency_ms ? 'first_token') AS first_token_p95,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY (latency_ms ->> 'total')::numeric)
           FILTER (WHERE latency_ms ? 'total') AS total_p50,
       percentile_cont(0.95) WITHIN GROUP (ORDER BY (latency_ms ->> 'total')::numeric)
           FILTER (WHERE latency_ms ? 'total') AS total_p95
FROM app.messages
WHERE role = 'assistant' AND outcome IS NOT NULL AND outcome <> 'pending'
  AND created_at >= :since AND created_at < :until {tenants}
GROUP BY tenant_id
"""
Q_TOKENS: Final = """
SELECT tenant_id, (created_at AT TIME ZONE 'UTC')::date AS day,
       coalesce(sum(prompt_tokens + completion_tokens), 0) AS tokens, count(*) AS calls
FROM app.llm_usage_events
WHERE created_at >= :since AND created_at < :until {tenants}
GROUP BY tenant_id, day
"""
Q_USAGE_OUTCOMES: Final = """
SELECT tenant_id, purpose, outcome, count(*) AS n
FROM app.llm_usage_events
WHERE created_at >= :since AND created_at < :until {tenants}
GROUP BY tenant_id, purpose, outcome
"""
Q_FEEDBACK: Final = """
SELECT tenant_id,
       count(*) FILTER (WHERE rating = 1) AS up,
       count(*) FILTER (WHERE rating = -1) AS down
FROM app.message_feedback
WHERE updated_at >= :since AND updated_at < :until {tenants}
GROUP BY tenant_id
"""
# Not limited to the date range: a pending answer that is stale NOW is a problem now.
Q_STALE: Final = """
SELECT tenant_id, count(*) AS n
FROM app.messages
WHERE role = 'assistant' AND outcome = 'pending'
  AND created_at < now() - make_interval(secs => :stale_seconds) {tenants}
GROUP BY tenant_id
"""
# The queue is read as it is now (depth and the age of the oldest row), whatever the date range is.
Q_QUEUE: Final = """
SELECT tenant_id, count(*) AS depth,
       extract(epoch FROM (now() - min(created_at)))::bigint AS oldest_age_seconds
FROM app.chat_citation_blank_queue
WHERE true {tenants}
GROUP BY tenant_id
"""
ALL_QUERIES: Final = (Q_TURNS, Q_QUALITY, Q_LATENCY, Q_TOKENS, Q_USAGE_OUTCOMES, Q_FEEDBACK, Q_STALE, Q_QUEUE)

READ_ONLY_SERVER_SETTINGS: Final = {"default_transaction_read_only": "on", "statement_timeout": "30000"}


# ── The report: numbers, ids and fixed words only (rule 5) ───────────────────────────────────────────────────


@dataclass
class LanguageStats:
    rag_turns: int = 0
    refusals: int = 0
    refusal_rate: float | None = None
    replaces: int = 0
    replace_per_100: float | None = None


@dataclass
class TenantReport:
    tenant_id: str
    turns: int = 0
    pending_in_range: int = 0
    by_route_outcome: dict[str, int] = field(default_factory=dict)  # "rag/answered": 12 (fixed vocabularies)
    languages: dict[str, LanguageStats] = field(default_factory=dict)
    rag_turns: int = 0
    refusal_rate: float | None = None
    replace_per_100: float | None = None
    invalid_citations: int = 0
    invalid_citation_per_rag_turn: float | None = None
    needs_review: int = 0
    fallback_rate: float | None = None
    cancelled_rate: float | None = None
    interrupted_rate: float | None = None
    partial_turns: int = 0
    first_token_ms_p50: float | None = None
    first_token_ms_p95: float | None = None
    total_ms_p50: float | None = None
    total_ms_p95: float | None = None
    tokens_by_day: dict[str, int] = field(default_factory=dict)
    llm_calls: int = 0
    llm_calls_not_ok: int = 0
    llm_not_ok_rate: float | None = None
    llm_outcomes: dict[str, int] = field(default_factory=dict)  # "answer/ok": 40
    feedback_up: int = 0
    feedback_down: int = 0
    feedback_up_ratio: float | None = None
    stale_pending: int = 0
    blank_queue_depth: int = 0
    blank_queue_oldest_age_seconds: int | None = None


@dataclass
class Report:
    since: str
    until: str
    tenants_shown: int
    tenants_with_activity: int
    blank_queue_depth_total: int
    blank_queue_oldest_age_seconds: int | None
    tenants: list[TenantReport]


def ratio(part: int | float, whole: int | float, digits: int = 4) -> float | None:
    return round(part / whole, digits) if whole else None


def num(value: Any) -> float | None:
    return None if value is None else round(float(value), 1)


# ── Refusals and the connection (rules 1, 2, 3, 6) ───────────────────────────────────────────────────────────


def refusals(s: Settings) -> list[str]:
    """Why the report may not run (empty: it may). Nothing is opened here."""
    if not s.is_development:
        return ["ENVIRONMENT must be development. chat_report reads with the superuser URL; a read-only reporting "
                "role for operators is backlog B112."]
    if not s.MIGRATION_DATABASE_URL:
        return ["MIGRATION_DATABASE_URL is not set."]
    return []


def build_engine(url: str) -> AsyncEngine:
    """One small read-only connection. The server refuses a write on it; the statement timeout stops a slow query."""
    return create_async_engine(
        url, pool_size=1, max_overflow=0, pool_pre_ping=True, query_cache_size=0,
        connect_args={"statement_cache_size": 0, "command_timeout": 60, "server_settings": dict(READ_ONLY_SERVER_SETTINGS)},
        hide_parameters=True,
    )


def check_statement(sql: str) -> None:
    """Rules 3 and 4 on one statement: a SELECT, no write keyword, no forbidden column name. Raises ValueError."""
    lowered = sql.lower()
    if not lowered.lstrip().startswith("select"):
        raise ValueError("a statement of chat_report must start with SELECT")
    words = set(re.findall(r"[a-z_]+", lowered))
    for write in ("insert", "update", "delete", "truncate", "drop", "alter", "create", "grant", "revoke", "copy", "call"):
        if write in words:
            raise ValueError(f"a statement of chat_report must not contain {write!r}")
    for column in FORBIDDEN_COLUMNS:
        if column in words:
            raise ValueError(f"a statement of chat_report must not name the column {column!r}")


# ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Options:
    since: datetime
    until: datetime
    tenants: tuple[uuid.UUID, ...] = ()
    top: int = 20
    stale_seconds: int = 120


async def _rows(conn: Any, template: str, opts: Options, **extra: Any) -> list[Any]:
    sql = template.format(tenants=_TENANTS if opts.tenants else "")
    check_statement(sql)
    stmt = text(sql)
    params: dict[str, Any] = dict(extra)
    if "since" in sql:
        params["since"], params["until"] = opts.since, opts.until
    if opts.tenants:
        stmt = stmt.bindparams(bindparam("tenants", type_=ARRAY(PG_UUID(as_uuid=True))))
        params["tenants"] = list(opts.tenants)
    return list((await conn.execute(stmt, params)).all())


async def collect(engine: AsyncEngine, opts: Options) -> Report:
    """Run the statements (one read-only transaction) and build the report."""
    by_tenant: dict[uuid.UUID, TenantReport] = {}
    raw_turns: dict[uuid.UUID, list[tuple[str | None, str, str | None, int]]] = {}

    def tenant(tid: uuid.UUID) -> TenantReport:
        if tid not in by_tenant:
            by_tenant[tid] = TenantReport(tenant_id=str(tid))
        return by_tenant[tid]

    async with engine.connect() as conn:
        await conn.execute(text("SET TRANSACTION READ ONLY"))
        for tid, route, outcome, language, n in await _rows(conn, Q_TURNS, opts):
            raw_turns.setdefault(tid, []).append((route, outcome, language, int(n)))
        for tid, rag, invalid, review, partial in await _rows(conn, Q_QUALITY, opts):
            t = tenant(tid)
            t.rag_turns, t.invalid_citations, t.needs_review, t.partial_turns = int(rag), int(invalid), int(review), int(partial)
        for tid, f50, f95, t50, t95 in await _rows(conn, Q_LATENCY, opts):
            t = tenant(tid)
            t.first_token_ms_p50, t.first_token_ms_p95, t.total_ms_p50, t.total_ms_p95 = num(f50), num(f95), num(t50), num(t95)
        for tid, day, tokens, calls in await _rows(conn, Q_TOKENS, opts):
            t = tenant(tid)
            t.tokens_by_day[day.isoformat()] = int(tokens)
            t.llm_calls += int(calls)
        for tid, purpose, outcome, n in await _rows(conn, Q_USAGE_OUTCOMES, opts):
            t = tenant(tid)
            t.llm_outcomes[f"{purpose}/{outcome}"] = int(n)
            if outcome != "ok":
                t.llm_calls_not_ok += int(n)
        for tid, up, down in await _rows(conn, Q_FEEDBACK, opts):
            t = tenant(tid)
            t.feedback_up, t.feedback_down = int(up), int(down)
        for tid, n in await _rows(conn, Q_STALE, opts, stale_seconds=opts.stale_seconds):
            tenant(tid).stale_pending = int(n)
        queue_total, queue_oldest = 0, None
        for tid, depth, age in await _rows(conn, Q_QUEUE, opts):
            t = tenant(tid)
            t.blank_queue_depth, t.blank_queue_oldest_age_seconds = int(depth), int(age)
            queue_total += int(depth)
            queue_oldest = int(age) if queue_oldest is None else max(queue_oldest, int(age))

    for tid, items in raw_turns.items():
        _fill_turns(tenant(tid), items)
    for t in by_tenant.values():
        t.invalid_citation_per_rag_turn = ratio(t.invalid_citations, t.rag_turns)
        t.llm_not_ok_rate = ratio(t.llm_calls_not_ok, t.llm_calls)
        t.feedback_up_ratio = ratio(t.feedback_up, t.feedback_up + t.feedback_down)
    ordered = sorted(by_tenant.values(), key=lambda t: (-t.turns, t.tenant_id))
    shown = ordered[: opts.top]
    return Report(
        since=opts.since.isoformat(), until=opts.until.isoformat(), tenants_shown=len(shown),
        tenants_with_activity=len(ordered), blank_queue_depth_total=queue_total,
        blank_queue_oldest_age_seconds=queue_oldest, tenants=shown,
    )


def _fill_turns(t: TenantReport, items: Sequence[tuple[str | None, str, str | None, int]]) -> None:
    """Counts and rates of the finished turns (a pending row is counted apart)."""
    finished = [(r, o, lang, n) for r, o, lang, n in items if o != "pending"]
    t.pending_in_range = sum(n for _, o, _, n in items if o == "pending")
    t.turns = sum(n for *_, n in finished)
    for route, outcome, _, n in finished:
        key = f"{route or 'none'}/{outcome}"
        t.by_route_outcome[key] = t.by_route_outcome.get(key, 0) + n
    rag = [(o, lang or "none", n) for r, o, lang, n in finished if r == "rag"]
    for outcome, language, n in rag:
        stats = t.languages.setdefault(language, LanguageStats())
        stats.rag_turns += n
        stats.refusals += n if outcome in REFUSAL_OUTCOMES else 0
        stats.replaces += n if outcome in REPLACE_OUTCOMES else 0
    for stats in t.languages.values():
        stats.refusal_rate = ratio(stats.refusals, stats.rag_turns)
        stats.replace_per_100 = ratio(100 * stats.replaces, stats.rag_turns, 2)
    rag_total = sum(s.rag_turns for s in t.languages.values())
    t.refusal_rate = ratio(sum(s.refusals for s in t.languages.values()), rag_total)
    t.replace_per_100 = ratio(100 * sum(s.replaces for s in t.languages.values()), rag_total, 2)
    t.fallback_rate = ratio(sum(n for _, o, _, n in finished if o in FALLBACK_OUTCOMES), t.turns)
    t.cancelled_rate = ratio(sum(n for _, o, _, n in finished if o == "cancelled"), t.turns)
    t.interrupted_rate = ratio(sum(n for _, o, _, n in finished if o == "interrupted"), t.turns)


# ── Output ───────────────────────────────────────────────────────────────────────────────────────────────


def _pct(value: float | None) -> str:
    return "n/a" if value is None else f"{value * 100:.1f}%"


def _n(value: float | int | None) -> str:
    return "n/a" if value is None else str(value)


def render_text(report: Report) -> str:
    lines = [
        f"chat report {report.since} .. {report.until} (UTC)",
        f"tenants with activity: {report.tenants_with_activity} (showing {report.tenants_shown})",
        f"citation-blank queue now: depth {report.blank_queue_depth_total}, "
        f"oldest row {_n(report.blank_queue_oldest_age_seconds)} s old",
    ]
    for t in report.tenants:
        lines += [
            "",
            f"tenant {t.tenant_id}",
            f"  turns {t.turns} (pending in range {t.pending_in_range}, stale pending now {t.stale_pending}); "
            f"rag turns {t.rag_turns}",
            f"  refusal rate {_pct(t.refusal_rate)}; replace per 100 rag answers {_n(t.replace_per_100)}; "
            f"invalid citations per rag turn {_n(t.invalid_citation_per_rag_turn)}; needs review {t.needs_review}",
            f"  fallback {_pct(t.fallback_rate)}; cancelled {_pct(t.cancelled_rate)}; interrupted {_pct(t.interrupted_rate)}; "
            f"partial turns {t.partial_turns}",
            f"  first token ms p50 {_n(t.first_token_ms_p50)} p95 {_n(t.first_token_ms_p95)}; "
            f"total ms p50 {_n(t.total_ms_p50)} p95 {_n(t.total_ms_p95)}",
            f"  llm calls {t.llm_calls} (not ok {t.llm_calls_not_ok}, {_pct(t.llm_not_ok_rate)}); "
            f"tokens {sum(t.tokens_by_day.values())}",
            f"  feedback up {t.feedback_up} down {t.feedback_down} (up ratio {_pct(t.feedback_up_ratio)})",
            f"  blank queue depth {t.blank_queue_depth}, oldest {_n(t.blank_queue_oldest_age_seconds)} s",
        ]
        for key in sorted(t.by_route_outcome):
            lines.append(f"    {key}: {t.by_route_outcome[key]}")
        for lang in sorted(t.languages):
            s = t.languages[lang]
            lines.append(f"    language {lang}: rag {s.rag_turns}, refusal {_pct(s.refusal_rate)}, "
                         f"replace per 100 {_n(s.replace_per_100)}")
        for day in sorted(t.tokens_by_day):
            lines.append(f"    tokens {day}: {t.tokens_by_day[day]}")
        for key in sorted(t.llm_outcomes):
            lines.append(f"    llm {key}: {t.llm_outcomes[key]}")
    return "\n".join(lines) + "\n"


def render_json(report: Report) -> str:
    return json.dumps(asdict(report), indent=2, sort_keys=True) + "\n"


# ── Command line ─────────────────────────────────────────────────────────────────────────────────────────


def _day(value: str) -> datetime:
    try:
        return datetime.combine(date.fromisoformat(value), datetime.min.time(), tzinfo=UTC)
    except ValueError:
        raise argparse.ArgumentTypeError("a date as YYYY-MM-DD") from None


def _tenant_id(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError:
        raise argparse.ArgumentTypeError("a tenant id (uuid)") from None


def _positive(value: str) -> int:
    if not value.isdigit() or int(value) < 1:
        raise argparse.ArgumentTypeError("must be 1 or more")
    return int(value)


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="chat_report", description="Chat numbers per tenant. Development only; never text.")
    p.add_argument("--days", type=_positive, default=7, help="the last N days up to now (default 7)")
    p.add_argument("--since", type=_day, help="start day (UTC), instead of --days")
    p.add_argument("--until", type=_day, help="end day (UTC, exclusive); default: now")
    p.add_argument("--tenant", type=_tenant_id, action="append", default=[], help="a tenant id; repeat for more")
    p.add_argument("--top", type=_positive, default=20, help="show at most N tenants, busiest first (default 20)")
    p.add_argument("--json", action="store_true", help="print JSON instead of text")
    return p.parse_args(argv)


def options_from(args: argparse.Namespace, now: datetime | None = None) -> Options:
    now = now or datetime.now(UTC)
    until: datetime = args.until or now
    since: datetime = args.since or (until - timedelta(days=args.days))
    return Options(since=since, until=until, tenants=tuple(args.tenant), top=args.top,
                   stale_seconds=settings.CHAT_PENDING_STALE_SECONDS)


async def run(args: argparse.Namespace, *, s: Settings = settings, engine: AsyncEngine | None = None) -> int:
    problems = refusals(s)
    if problems:
        for problem in problems:
            print(f"chat_report: {problem}", file=sys.stderr)
        return 2
    own = engine is None
    eng = engine or build_engine(s.MIGRATION_DATABASE_URL)
    try:
        report = await collect(eng, options_from(args))
    finally:
        if own:
            await eng.dispose()
    sys.stdout.write(render_json(report) if args.json else render_text(report))
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    return asyncio.run(run(parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main())

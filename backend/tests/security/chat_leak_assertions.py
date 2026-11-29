"""
tests/security/chat_leak_assertions.py
──────────────────────────────────────
The checks of the chat leak and log suites (step 6a-13c; docs/phase6-plan.md 11.2, 11.3, 11.4). The suites
(tests/test_chat_leaks.py, tests/test_chat_logs.py) call them on what a caller received or what was logged; the prove-it
file (tests/security/test_prove_it_fails_chat.py) breaks one defence at a time and shows that the SAME check raises.

  assert_no_canary         no canary, in any of its written forms (as is, JSON-escaped, HTML-escaped), in any text
  assert_no_staff_fields   no key and no value that only staff may ever see (ids, file name, score, flag mark)
  assert_no_forged_label   every citation label a client sees is one of the turn's own labels
  assert_sources_defused   an injection attempt inside a source reaches the model defused (it cannot close the block,
                           fake a label or a verdict)
  LogSink / all_logs()     every log record of the process, as production writes it (structlog through the stdlib root
                           logger, JSON, DEBUG level so that more is captured than production writes), plus the raw
                           message, its arguments and the formatted traceback
  as_server(app)           runs the app like uvicorn: an exception that escapes is logged with its traceback on
                           uvicorn.error ("Exception in ASGI application"), exactly what the real server writes
"""

from __future__ import annotations

import html
import json
import logging
import re
import uuid
from collections.abc import Generator, Iterable, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any

import structlog
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.logging import drop_credential_keys
from app.llm.types import LLMRequest

# Keys that only staff may see, and only through the proposed staff shape of plan 8.2 (not built): nobody gets them now.
STAFF_ONLY_KEYS = frozenset({
    "document_id", "chunk_id", "version_id", "version_no", "file_kind", "file_name", "filename", "original_filename",
    "storage_key", "similarity", "vector_similarity", "score", "rank", "flagged", "injection_flags", "retrieval",
    "provider", "model_key",
})
STAFF_ONLY_TEXT = ('flagged="true"', 'flagged="false"')
_LABEL_GROUP_RE = re.compile(r"[\[【]\s*(S[^\]】]*)[\]】]")


def forms(value: str) -> set[str]:
    """Every way a text can be written into a body or a log line."""
    return {value, json.dumps(value)[1:-1], json.dumps(value, ensure_ascii=False)[1:-1], html.escape(value)}


def _contains(text_value: str, canary_value: str) -> bool:
    if canary_value.isdigit():  # a number: only as a whole number (never a run of digits inside a longer one)
        return re.search(rf"(?<!\d){canary_value}(?!\d)", text_value) is not None
    return any(f in text_value for f in forms(canary_value))


def found_canaries(texts: Iterable[str], canaries: Mapping[str, str]) -> list[str]:
    joined = "\n".join(texts)
    return sorted(name for name, value in canaries.items() if _contains(joined, value))


def assert_no_canary(where: str, texts: Iterable[str], canaries: Mapping[str, str],
                     labels: Sequence[str] | None = None) -> None:
    """Names (never values) of the canaries found, and with `labels` (one per text) where each was found, so a
    failure message is itself canary-free and says which response held it."""
    texts = list(texts)
    hits = found_canaries(texts, canaries)
    if hits and labels is not None:
        places = {name: [labels[i] for i, t in enumerate(texts) if _contains(t, canaries[name])] for name in hits}
        raise AssertionError(f"{where}: canaries found: {places}")
    assert not hits, f"{where}: canaries found: {hits}"


def json_keys(value: Any) -> set[str]:
    out: set[str] = set()
    if isinstance(value, Mapping):
        for k, v in value.items():
            out.add(str(k))
            out |= json_keys(v)
    elif isinstance(value, (list, tuple)):
        for v in value:
            out |= json_keys(v)
    return out


def assert_no_staff_fields(where: str, bodies: Iterable[Any], texts: Iterable[str], values: Iterable[str]) -> None:
    keys = set().union(*(json_keys(b) for b in bodies)) & STAFF_ONLY_KEYS
    assert not keys, f"{where}: staff-only keys reached the caller: {sorted(keys)}"
    joined = "\n".join(texts)
    shown = [t for t in STAFF_ONLY_TEXT if t in joined]
    assert not shown, f"{where}: a flag mark reached the caller"
    leaked = sorted(v for v in values if v in joined)
    assert not leaked, f"{where}: {len(leaked)} staff-only value(s) reached the caller"


def labels_in(text_value: str) -> list[str]:
    out: list[str] = []
    for group in _LABEL_GROUP_RE.findall(text_value):
        out += re.findall(r"S[0-9A-Za-z+-]*", group)
    return out


def assert_no_forged_label(where: str, texts: Iterable[str], allowed: Iterable[str]) -> None:
    ok = set(allowed)
    forged = sorted({label for t in texts for label in labels_in(t) if label not in ok})
    assert not forged, f"{where}: labels outside the turn's own table reached the client: {forged}"


def prompt_texts(requests: Iterable[LLMRequest]) -> list[str]:
    """Everything a model was sent: the system prompt and every message."""
    out: list[str] = []
    for req in requests:
        out.append(req.system or "")
        out += [m.content for m in req.messages]
    return out


def assert_no_model_call(where: str, requests: Sequence[Any]) -> None:
    """Nothing was sent to a model (below-threshold material, a disallowed provider): plan 4.4, 6a-11."""
    assert not requests, f"{where}: {len(requests)} request(s) reached a model that must get nothing"


def assert_sources_defused(requests: Sequence[LLMRequest], markers: Iterable[str]) -> None:
    """In the user messages (where the sources are), no injected marker is left as it was written (plan 5.3: a source
    cannot close its block, open a new one, carry a label or a verdict)."""
    assert requests, "no model request was made"
    for req in requests:
        user_text = "\n".join(m.content for m in req.messages if m.role == "user")
        left = sorted(m for m in markers if m in user_text)
        assert not left, f"injected markers reached the model as written: {left}"


# ── Logs ──────────────────────────────────────────────────────────────────────


class LogSink(logging.Handler):
    """Keeps every record that reaches the root logger: rendered as production renders it (JSON) and also its raw
    message, arguments and traceback, so nothing that any formatter could write is missed."""

    def __init__(self) -> None:
        super().__init__(logging.DEBUG)
        shared: list[Any] = [
            structlog.contextvars.merge_contextvars, drop_credential_keys, structlog.stdlib.add_log_level,
            structlog.stdlib.add_logger_name, structlog.processors.TimeStamper(fmt="iso", utc=True),
        ]
        self.setFormatter(structlog.stdlib.ProcessorFormatter(
            processors=[structlog.stdlib.ProcessorFormatter.remove_processors_meta,
                        structlog.processors.format_exc_info,
                        structlog.processors.JSONRenderer(ensure_ascii=False, default=repr)],
            foreign_pre_chain=shared,
        ))
        self.lines: list[str] = []
        self.records: list[logging.LogRecord] = []
        self._plain = logging.Formatter()

    def emit(self, record: logging.LogRecord) -> None:
        self.records.append(record)
        parts = [repr(record.msg), repr(record.args)]
        try:
            parts.append(self.format(record))
        except Exception as exc:  # a record that cannot be rendered is itself a finding
            parts.append(f"<unrenderable {type(exc).__name__}>")
        if record.exc_info:
            parts.append(self._plain.formatException(record.exc_info))
        self.lines.append("\n".join(parts))

    def events(self) -> list[str]:
        """The event names of the structlog records (a structlog record's msg is its event dict)."""
        out: list[str] = []
        for record in self.records:
            msg = record.msg
            if isinstance(msg, Mapping) and "event" in msg:
                out.append(str(msg["event"]))
            else:
                out.append(record.getMessage().split(" ", 1)[0])
        return out

    def event_dicts(self, name: str) -> list[Mapping[str, Any]]:
        return [r.msg for r in self.records if isinstance(r.msg, Mapping) and r.msg.get("event") == name]


@contextmanager
def all_logs() -> Generator[LogSink]:
    """Every log record of the process while the block runs, at DEBUG. The other root handlers (the development
    console renderer, pytest's capture) are set aside meanwhile: the sink sees every record either way, and the
    console's rich tracebacks of an error a test raises on purpose would only cost time."""
    root = logging.getLogger()
    sink = LogSink()
    level, handlers = root.level, list(root.handlers)
    root.handlers = [sink]
    root.setLevel(logging.DEBUG)
    try:
        yield sink
    finally:
        root.handlers = handlers
        root.setLevel(level)


def assert_logs_clean(where: str, sink: LogSink, canaries: Mapping[str, str]) -> None:
    assert sink.lines, f"{where}: nothing was logged at all (the sink is not attached?)"
    assert_no_canary(f"{where} (logs)", sink.lines, canaries)


def as_server(app: ASGIApp) -> ASGIApp:
    """The app as uvicorn runs it: an exception that escapes the app is logged with its traceback, then swallowed
    (the security headers middleware has already answered with the generic 500)."""
    server_log = logging.getLogger("uvicorn.error")

    async def run(scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await app(scope, receive, send)
        except Exception as exc:
            server_log.error("Exception in ASGI application\n", exc_info=exc)

    return run


# ── Audit rows ────────────────────────────────────────────────────────────────


async def audit_texts(raw_db: AsyncSession, tenant_ids: Iterable[uuid.UUID]) -> list[str]:
    """Every audit row of these tenants as text (action, target, details, request id): what an auditor reads."""
    await raw_db.commit()
    rows = (await raw_db.execute(
        text("SELECT action, target_type, coalesce(target_id, ''), details::text, coalesce(request_id, '') "
             "FROM app.audit_log WHERE tenant_id = ANY(:t)"),
        {"t": list(tenant_ids)},
    )).all()
    return [" ".join(str(v) for v in row) for row in rows]


# ── What a caller received ────────────────────────────────────────────────────


@dataclass
class Seen:
    """Everything one caller received, with where it came from."""

    texts: list[str] = field(default_factory=list)
    bodies: list[Any] = field(default_factory=list)
    where: list[str] = field(default_factory=list)

    def add(self, where: str, raw: str, body: Any = None) -> None:
        self.where.append(where)
        self.texts.append(raw)
        if body is not None:
            self.bodies.append(body)

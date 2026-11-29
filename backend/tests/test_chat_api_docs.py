"""
tests/test_chat_api_docs.py
───────────────────────────
Drift guard of docs/api/phase6.md (step 6a-13d). Fast: no database, no Redis.

  - the route table of the document and the chat routes of the application are the SAME set, and fail in both
    directions: a chat route with no documentation, and a documented route that does not exist. The permission column
    must match the permission the route declares;
  - the checker itself is tested on a copy of the document with a row removed and a row invented, so a parser that
    quietly finds nothing cannot pass;
  - every error code the code can send is in the error tables and every code in the tables exists in the code; the fixed
    messages of the tables are the messages of the code;
  - every JSON example of the document validates against its Pydantic model (extra keys are an error), every model with
    an example is listed, and the streams printed in the document follow the order rules and validate event by event;
  - the numbers of the limits table are the configured defaults;
  - the "must not assume" section still says what the plan requires of it.
"""

from __future__ import annotations

import json
import re

import pytest

from app.core.body_limit import CHAT_LIMIT
from app.core.config import Settings
from app.services import chat_conversations, chat_feedback, chat_messages, chat_settings
from tests.fixtures.chat_contract import (
    EXAMPLE_MODELS,
    DocRoute,
    app_routes,
    assert_stream_contract,
    compare_routes,
    doc_blocks,
    doc_routes,
    doc_text,
)
from tests.fixtures.sse_client import parse_sse

# ── Routes: drift in both directions ──────────────────────────────────────────


def test_the_application_has_chat_routes_to_compare() -> None:
    """The comparison is only meaningful if the application side really finds the routes."""
    routes = app_routes()
    assert len(routes) >= 10
    assert {("POST", "/api/v1/chat/conversations/{conversation_id}/messages"),
            ("PATCH", "/api/v1/admin/chat/settings")} <= {(r.method, r.path) for r in routes}


def test_every_chat_route_is_documented_and_every_documented_route_exists() -> None:
    drift = compare_routes(app_routes(), doc_routes())
    assert not drift.undocumented, f"chat routes with no documentation in docs/api/phase6.md: {sorted(drift.undocumented)}"
    assert not drift.nonexistent, f"documented routes that do not exist: {sorted(drift.nonexistent)}"
    assert not drift.wrong_permission, f"documented permission differs from the route's: {sorted(drift.wrong_permission)}"


def test_the_drift_check_fails_on_a_route_without_documentation() -> None:
    """The real parser on a copy of the document without one row: the route must show up as undocumented."""
    text = doc_text()
    row = next(line for line in text.splitlines() if line.startswith("| `DELETE /api/v1/chat/conversations/{conversation_id}` |"))
    drift = compare_routes(app_routes(), doc_routes(text.replace(row + "\n", "")))
    assert drift.undocumented == {("DELETE", "/api/v1/chat/conversations/{conversation_id}")}
    assert not drift.nonexistent and not drift.clean


def test_the_drift_check_fails_on_a_documented_route_that_does_not_exist() -> None:
    text = doc_text() + "\n| `GET /api/v1/chat/does-not-exist` | `chat:use` | | | |\n"
    drift = compare_routes(app_routes(), doc_routes(text))
    assert drift.nonexistent == {("GET", "/api/v1/chat/does-not-exist")}
    assert not drift.undocumented and not drift.clean


def test_the_drift_check_fails_on_a_changed_method_path_or_permission() -> None:
    code = {DocRoute("GET", "/api/v1/chat/a", "chat:use"), DocRoute("PUT", "/api/v1/chat/b", "chat:use")}
    assert compare_routes(code, set(code)).clean
    renamed = {DocRoute("GET", "/api/v1/chat/a2", "chat:use"), DocRoute("PUT", "/api/v1/chat/b", "chat:use")}
    drift = compare_routes(code, renamed)
    assert drift.undocumented == {("GET", "/api/v1/chat/a")} and drift.nonexistent == {("GET", "/api/v1/chat/a2")}
    other_method = {DocRoute("POST", "/api/v1/chat/a", "chat:use"), DocRoute("PUT", "/api/v1/chat/b", "chat:use")}
    assert not compare_routes(code, other_method).clean
    other_permission = {DocRoute("GET", "/api/v1/chat/a", "settings:manage"), DocRoute("PUT", "/api/v1/chat/b", "chat:use")}
    assert compare_routes(code, other_permission).wrong_permission == {("GET", "/api/v1/chat/a")}


# ── Error codes ───────────────────────────────────────────────────────────────

_CODE_ROW = re.compile(r"^\| `([a-z_]+)` \| (\d{3}) \| ([^|]+) \| (?:`([^`]*)`|\([^|]*\)) \|[^|\n]*\|$", re.MULTILINE)
_STREAM_ROW = re.compile(r"^\| `([a-z_]+)` \| `(true|false)`[^|]*\| [^|]+ \| `([^`]+)` \|$", re.MULTILINE)
# Codes of the other layers that a chat route can answer; their messages are not chat texts
_SHARED_CODES = {"permission_denied": 403, "not_found": 404, "missing_token": 401, "invalid_token": 401,
                 "file_too_large": 413}
_NO_FIXED_MESSAGE = {"permission_denied", "invalid_token"}


def _http_rows() -> dict[str, tuple[int, str | None]]:
    return {m.group(1): (int(m.group(2)), m.group(4)) for m in _CODE_ROW.finditer(doc_text())}


def _stream_rows() -> dict[str, tuple[str, str]]:
    return {m.group(1): (m.group(2), m.group(3)) for m in _STREAM_ROW.finditer(doc_text())}


def _code_messages() -> dict[str, str]:
    """Every fixed message of the chat codes, as the code sends it (before the stream)."""
    messages = {**chat_messages.ERROR_MESSAGES, **chat_conversations.ERROR_MESSAGES, **chat_feedback.ERROR_MESSAGES,
                **chat_settings.ERROR_MESSAGES}
    messages["service_unavailable"] = chat_conversations.UNAVAILABLE_MESSAGE
    return messages


def test_every_error_code_of_the_code_is_in_the_document_and_the_other_way_round() -> None:
    rows = _http_rows()
    messages = _code_messages()
    assert set(rows) == set(messages) | set(_SHARED_CODES), (
        f"only in the code: {sorted((set(messages) | set(_SHARED_CODES)) - set(rows))}; "
        f"only in the document: {sorted(set(rows) - set(messages) - set(_SHARED_CODES))}")
    for code, status in _SHARED_CODES.items():
        assert rows[code][0] == status, code


def test_the_fixed_messages_of_the_document_are_the_messages_of_the_code() -> None:
    rows = _http_rows()
    for code, text in _code_messages().items():
        assert rows[code][1] == text, f"the message of {code!r} in the document differs from the code"
    assert rows["not_found"][1] == "Resource not found."
    assert rows["missing_token"][1] == "Authentication required."
    assert rows["file_too_large"][1] == "The request body exceeds the maximum allowed size."
    for code in _NO_FIXED_MESSAGE:
        assert code in rows


def test_the_http_status_of_every_code_is_the_one_the_code_uses() -> None:
    expected = {
        "invalid_message": 422, "message_too_long": 422, "duplicate_request": 409, "chat_rate_limit_exceeded": 429,
        "chat_daily_limit_reached": 429, "chat_stream_in_progress": 429, "chat_busy": 429,
        "conversation_rate_limit_exceeded": 429, "chat_disabled": 503, "service_unavailable": 503,
        "invalid_cursor": 422, "comment_too_long": 422, "invalid_setting": 422, "provider_not_allowed": 422,
        "token_budget_invalid": 422, "token_budget_above_platform_ceiling": 422,
    }
    rows = _http_rows()
    for code, status in expected.items():
        assert rows[code][0] == status, code
    # internal_error has two homes: HTTP 500 and the error event; its message is the same in both
    assert chat_messages.ERROR_MESSAGES["internal_error"] == chat_messages.STREAM_ERROR_MESSAGES["en"]["internal_error"]


def test_every_stream_error_code_of_the_code_is_in_the_document() -> None:
    stream_codes = set(chat_messages.STREAM_ERROR_MESSAGES["en"])
    rows = _stream_rows()
    assert set(rows) == stream_codes, f"stream error codes: code {sorted(stream_codes)}, document {sorted(rows)}"
    assert set(chat_messages.STREAM_ERROR_MESSAGES["mr"]) == stream_codes
    for code, (_, message) in rows.items():
        assert message == chat_messages.STREAM_ERROR_MESSAGES["en"][code], code
    assert rows["stream_interrupted"][0] == "true"  # the stream always keeps what was sent


def test_every_http_error_example_is_a_known_code_with_its_fixed_message() -> None:
    examples = doc_blocks("http-error")
    assert set(examples) == {"duplicate_request", "invalid_message", "message_too_long", "not_found",
                             "chat_rate_limit_exceeded"}
    rows = _http_rows()
    for code, block in examples.items():
        status_line, body = block.split("\n", 1)
        assert status_line == f"HTTP {rows[code][0]}", code
        detail = json.loads(body)["detail"]
        assert detail["code"] == code and detail["message"] == rows[code][1]


# ── Examples validate against the Pydantic models ─────────────────────────────


def test_every_json_example_validates_against_its_model() -> None:
    examples = doc_blocks("example")
    assert set(examples) == set(EXAMPLE_MODELS), (
        f"examples without a model or models without an example: {sorted(set(examples) ^ set(EXAMPLE_MODELS))}")
    for name, block in examples.items():
        EXAMPLE_MODELS[name].model_validate(json.loads(block))  # extra="forbid": an undocumented key fails


def test_a_stale_example_would_fail() -> None:
    """The check above is real: a key the model does not have, or a missing one, is refused."""
    from pydantic import ValidationError

    good = json.loads(doc_blocks("example")["FeedbackResponse"])
    EXAMPLE_MODELS["FeedbackResponse"].model_validate(good)
    for bad in ({**good, "provider": "groq"}, {k: v for k, v in good.items() if k != "comment"}):
        with pytest.raises(ValidationError):
            EXAMPLE_MODELS["FeedbackResponse"].model_validate(bad)


def test_the_streams_printed_in_the_document_follow_the_contract() -> None:
    streams = doc_blocks("stream")
    assert set(streams) == {"answered", "replace", "error"}
    shown: set[str] = set()
    for wire in streams.values():
        events = [(e.name, e.data) for e in parse_sse(wire.encode("utf-8")) if e.name != "ping"]
        assert_stream_contract(events)
        shown |= {n for n, _ in events}
    assert shown == {"meta", "token", "replace", "citations", "done", "error"}


def test_the_stream_order_rules_reject_a_broken_stream() -> None:
    from pydantic import ValidationError

    meta = ("meta", {"message_id": "11111111-1111-4111-8111-111111111111",
                     "user_message_id": "22222222-2222-4222-8222-222222222222", "route": "rag", "language": "en"})
    done = ("done", {"outcome": "answered", "partial": False,
                     "usage": {"prompt_tokens": 1, "completion_tokens": 1, "estimated": False},
                     "latency_ms": {"first_token": 1, "total": 2}})
    error = ("error", {"code": "internal_error", "message": "x", "partial": False})
    assert_stream_contract([meta, ("token", {"text": "a"}), done])
    for broken in ([("token", {"text": "a"}), done], [meta, ("token", {"text": "a"})], [meta, done, error],
                   [meta, ("token", {"text": "a", "extra": 1}), done], [meta, ("nope", {}), done],
                   [meta, ("citations", {"items": []}), ("token", {"text": "a"}), done]):
        with pytest.raises((AssertionError, ValidationError)):
            assert_stream_contract(broken)


# ── Numbers and promises ──────────────────────────────────────────────────────


def _default(name: str) -> object:
    return Settings.model_fields[name].default


def test_the_limits_table_shows_the_configured_defaults() -> None:
    text = doc_text()
    rows = {
        "| Questions per minute | {} |": _default("CHAT_MESSAGES_PER_USER_PER_MINUTE"),
        "| Questions per rolling 24 hours | {} |": _default("CHAT_MESSAGES_PER_USER_PER_DAY"),
        "| Answers streaming at the same moment | {} per user |": _default("CHAT_STREAMS_PER_USER"),
        "| Answers streaming at the same moment | {} per tenant |": _default("CHAT_STREAMS_PER_TENANT"),
        "| New conversations per hour | {} |": _default("CHAT_CONVERSATIONS_PER_USER_PER_HOUR"),
        "| Characters of a question (after cleaning) | {} (4,000 schema ceiling) |": _default("CHAT_MAX_INPUT_CHARS"),
        "| Length of one stream | {} s |": int(_default("CHAT_STREAM_MAX_SECONDS")),  # type: ignore[call-overload]
    }
    for template, value in rows.items():
        assert template.format(value) in text, template.format(value)
    assert f"| Body of any chat request | {CHAT_LIMIT.max_body_bytes // 1024} KB |" in text
    assert f"older than `CHAT_PENDING_STALE_SECONDS` ({_default('CHAT_PENDING_STALE_SECONDS')})" in text
    assert f"after every {int(_default('CHAT_STREAM_HEARTBEAT_SECONDS'))} seconds of quiet" in text  # type: ignore[call-overload]


def test_the_section_of_things_a_client_must_not_assume_keeps_its_promises() -> None:
    text = doc_text()
    section = text[text.index("## 11. What the frontend must NOT assume"):text.index("## 12.")]
    required = [
        "Students never get document ids, file names, scores or flag marks",
        "`provider` and `model_key` are staff-only",
        "Never parse a citation `snippet` for `[S#]` labels",
        "snippet is raw source text",
        "A `replace` event can arrive, and the client must show its text",
        "A history route can answer 404",
    ]
    for phrase in required:
        assert phrase in section, f"section 11 lost: {phrase!r}"
    for topic in ("idempotency", "Cancelling", "120 seconds"):
        assert topic.lower() in text.lower()

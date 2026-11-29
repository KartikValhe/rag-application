"""
tests/fixtures/chat_contract.py
───────────────────────────────
Shared helpers of the two chat contract tests (step 6a-13d): the reader of docs/api/phase6.md (marked blocks, the route
table, the error table), the models the documented events and bodies must validate against, and the order rules of
one stream. Pure: no database, no network.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pydantic import BaseModel

from app.schemas import chat as schemas

DOC = Path(__file__).resolve().parents[3] / "docs" / "api" / "phase6.md"

EVENT_MODELS: dict[str, type[BaseModel]] = {
    "meta": schemas.SseMetaEvent, "token": schemas.SseTokenEvent, "replace": schemas.SseReplaceEvent,
    "citations": schemas.SseCitationsEvent, "done": schemas.SseDoneEvent, "error": schemas.SseErrorEvent,
}

# `<!-- example: NAME -->` blocks of the document: the model each one must validate against
EXAMPLE_MODELS: dict[str, type[BaseModel]] = {
    "ConversationCreateRequest": schemas.ConversationCreateRequest,
    "ConversationResponse": schemas.ConversationResponse,
    "ConversationListResponse": schemas.ConversationListResponse,
    "MessageCreateRequest": schemas.MessageCreateRequest,
    "MessageListResponse": schemas.MessageListResponse,
    "FeedbackRequest": schemas.FeedbackRequest,
    "FeedbackResponse": schemas.FeedbackResponse,
    "ChatSettingsResponse": schemas.ChatSettingsResponse,
    "ChatSettingsUpdateRequest": schemas.ChatSettingsUpdateRequest,
}

_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
_LATENCY = re.compile(r'"latency_ms":\{"first_token":\d+,"total":\d+\}')


def normalise(wire: str) -> str:
    """Ids and latency numbers differ on every run: both sides of a comparison use placeholders."""
    wire = _UUID.sub("<id>", wire.replace("\r\n", "\n"))
    return _LATENCY.sub('"latency_ms":{"first_token":0,"total":0}', wire).strip()


def doc_text() -> str:
    return DOC.read_text(encoding="utf-8")


def doc_blocks(marker: str, text: str | None = None) -> dict[str, str]:
    """The fenced blocks that follow `<!-- <marker>: NAME -->`, by NAME."""
    pattern = re.compile(rf"<!-- {marker}: ([A-Za-z0-9_:]+) -->\s*```[a-z]*\n(.*?)```", re.DOTALL)
    return {m.group(1): m.group(2) for m in pattern.finditer(doc_text() if text is None else text)}


@dataclass(frozen=True)
class DocRoute:
    method: str
    path: str
    permission: str


_ROUTE_ROW = re.compile(r"^\| `(GET|POST|PUT|PATCH|DELETE) (/api/v1/\S+)` \| `([a-z:]+)` \|", re.MULTILINE)


def doc_routes(text: str | None = None) -> set[DocRoute]:
    return {DocRoute(m.group(1), m.group(2), m.group(3)) for m in _ROUTE_ROW.finditer(doc_text() if text is None else text)}


def app_routes() -> set[DocRoute]:
    """Every chat route the application declares (the same shape as the document's table)."""
    from app.core.authz import get_route_declared_permission
    from app.main import app
    from tests.test_document_store import (
        all_app_routes,  # flattens the included routers FastAPI hides behind one object
    )

    found: set[DocRoute] = set()
    for route in all_app_routes(app):
        path = getattr(route, "path", "")
        if not re.match(r"^/api/v1/(admin/)?chat(/|$)", path):
            continue
        for method in (getattr(route, "methods", None) or set()) - {"HEAD", "OPTIONS"}:
            found.add(DocRoute(method, path, get_route_declared_permission(route) or "none"))
    return found


@dataclass(frozen=True)
class Drift:
    undocumented: frozenset[tuple[str, str]]  # a route of the application the document does not list
    nonexistent: frozenset[tuple[str, str]]  # a route the document lists that the application does not have
    wrong_permission: frozenset[tuple[str, str]]  # listed on both sides with different permissions

    @property
    def clean(self) -> bool:
        return not (self.undocumented or self.nonexistent or self.wrong_permission)


def compare_routes(code: set[DocRoute], doc: set[DocRoute]) -> Drift:
    in_code = {(r.method, r.path): r.permission for r in code}
    in_doc = {(r.method, r.path): r.permission for r in doc}
    return Drift(
        undocumented=frozenset(in_code.keys() - in_doc.keys()),
        nonexistent=frozenset(in_doc.keys() - in_code.keys()),
        wrong_permission=frozenset(k for k in in_code.keys() & in_doc.keys() if in_code[k] != in_doc[k]),
    )


def assert_stream_contract(events: Sequence[tuple[str, Any]]) -> None:
    """The order and shape rules of docs/api/phase6.md 4.2, on the (name, data) events of one stream (pings removed)."""
    names = [name for name, _ in events]
    for name, data in events:
        assert name in EVENT_MODELS, f"unknown event {name!r}"
        EVENT_MODELS[name].model_validate(data)
    assert names and names[0] == "meta" and names.count("meta") == 1, names
    assert names.count("replace") <= 1 and names.count("citations") <= 1, names
    assert names[-1] in ("done", "error") and names.count("done") + names.count("error") == 1, names
    if "citations" in names:
        assert names[-1] == "done" and names.index("citations") == len(names) - 2, names
    if "replace" in names:
        assert names.index("replace") > names.index("meta") and "error" not in names, names

"""
app/scripts/chat_e2e.py
───────────────────────
Operator command (step 6a-14; docs/dev-e2e-chat.md is the runbook): an end-to-end check of the REAL chat stack. It talks
to a RUNNING API over HTTP, as a seeded dev student would, and reports what came back. The owner runs it by hand; the
tests never do (httpx MockTransport and the recorded streams of docs/api/phase6.md).

    python -m app.scripts.chat_e2e --email student@acme.edu --tenant acme [--base-url http://localhost:8000]
        [--lang en|mr|both] [--pause 20] [--only answerable,unrelated] [--class NAME] [--subject NAME] [--show-text]

The password is read from the environment (CHAT_E2E_PASSWORD) and nowhere else: a command line ends up in the shell
history. The e-mail and the tenant may also come from CHAT_E2E_EMAIL and CHAT_E2E_TENANT.

What it does: logs in, asks /me/classes for a class and subject the student may read, starts one conversation per
language and asks a small built-in question set (answerable, follow-up, near-topic, unrelated, timetable, and one
question exactly at the length limit) through POST .../messages, reading the SSE stream with the models of
app/schemas/chat.py. Per question it prints the outcome, the first-token and total time, the tokens of `done.usage`,
the number of citations, whether a `replace` event came, and the error code if any.

Safety rules (each one has a test):
  * development only: refuses before any connection, and only for an API on this machine (localhost, 127.0.0.1, ::1);
  * no key, token or password is printed, logged or put in a URL; no answer text unless --show-text, and then no
    snippet (it is source text) and no control character (the text is untrusted);
  * it paces itself (--pause, default 20 s), waits out a 429 for its Retry-After and asks the same question again with
    the same client_request_id, and stops at the first 5xx, at a wait that is a daily limit, or when the API is not
    there;
  * it imports no model adapter, no database code and reads no provider key: the API holds the key, not this script.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
import time
import unicodedata
import uuid
from collections import Counter
from collections.abc import AsyncIterable, Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Final
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel, ValidationError

from app.core import config
from app.schemas import chat as schemas

DEFAULT_BASE_URL: Final = "http://localhost:8000"
DEFAULT_PAUSE_S: Final = 20.0  # six questions a minute is the server's limit; this stays far below it
MAX_RATE_LIMIT_WAITS: Final = 3  # per question; then the run stops
MAX_WAIT_S: Final = 300.0  # a Retry-After above this is a daily limit: not waited, the run ends
WAIT_MARGIN_S: Final = 1.0
FALLBACK_WAIT_S: Final = 5.0  # a 429 with no Retry-After and a tiny --pause
STREAM_DEADLINE_S: Final = 90.0  # the server ends a stream after 60 s
CREDENTIAL_VARIABLES: Final = ("CHAT_E2E_EMAIL", "CHAT_E2E_PASSWORD", "CHAT_E2E_TENANT")
LOCAL_HOSTS: Final = frozenset({"localhost", "127.0.0.1", "::1"})
LANGS: Final = ("en", "mr")

EVENT_MODELS: Final[dict[str, type[BaseModel]]] = {
    "meta": schemas.SseMetaEvent, "token": schemas.SseTokenEvent, "replace": schemas.SseReplaceEvent,
    "citations": schemas.SseCitationsEvent, "done": schemas.SseDoneEvent, "error": schemas.SseErrorEvent,
}
_SAFE_CODE = re.compile(r"[a-z][a-z0-9_]{0,63}")


# ── the question set ─────────────────────────────────────────────────────────────────────────────────
# Written for the sample document of docs/dev-e2e-chat.md (quadratic equations, Mathematics, class 10-A). The Marathi
# was written by the model and has not been reviewed by a native speaker (plan 4.4): the owner reads it. A Marathi question
# needs one word of the language detector's function-word list (chat_language.MARATHI_WORDS, here "मला", "काय", "आहे") or
# the detector falls back to the tenant's default language: a test pins that every question here is detected as its own.


@dataclass(frozen=True, slots=True)
class Question:
    kind: str
    text: str
    expect: str  # a hint for the reader of the table, never a verdict


KINDS: Final = ("answerable", "follow_up", "near_topic", "unrelated", "timetable", "limit")

_LIMIT_BASE: Final = {
    "en": "What is the quadratic formula and what does the discriminant tell me about the roots?",
    "mr": "वर्गसमीकरण सोडवण्याचे सूत्र काय आहे आणि विवेचक मुळांबद्दल काय सांगतो?",
}
# No word of the filler is a "referring" word (it, this, that): this question must not look like a follow-up.
_LIMIT_FILLER: Final = {
    "en": "Please explain every step in simple words and show a worked example with numbers.",
    "mr": "कृपया सोप्या शब्दांत प्रत्येक पायरी समजावून सांगा आणि अंकांसह एक सोडवलेले उदाहरण दाखवा.",
}


def limit_question(lang: str, length: int) -> str:
    """A real question of exactly `length` characters: no leading or trailing space and no double space (the server
    cleans those away before it counts), ending in a question mark."""
    text = _LIMIT_BASE[lang]
    while len(text) < length:
        text += " " + _LIMIT_FILLER[lang]
    text = text[: length - 1].rstrip()
    return text.ljust(length - 1, ".") + "?"


def build_questions(limit: int) -> dict[str, tuple[Question, ...]]:
    return {
        "en": (
            Question("answerable", "What is the quadratic formula and what does the discriminant tell me?",
                     "answered, with citations"),
            Question("follow_up", "Can you give an example of that?", "answered (the step before it rewrites the question)"),
            Question("near_topic", "How do I solve a cubic equation with three real roots?",
                     "refused: the material has no cubic equations"),
            Question("unrelated", "Who won the football World Cup final in 2018?", "not_found (no model call)"),
            Question("timetable", "When is my next lecture?", "schedule_answered, route schedule (no model call)"),
            Question("limit", limit_question("en", limit), "answered; the question is exactly at the length limit"),
        ),
        "mr": (
            Question("answerable", "वर्गसमीकरण सोडवण्याचे सूत्र काय आहे आणि विवेचक काय सांगतो?", "answered, with citations"),
            Question("follow_up", "मला त्याचे एक उदाहरण द्या.", "answered (the step before it rewrites the question)"),
            Question("near_topic", "तीन वास्तव मुळे असलेले घनसमीकरण कसे सोडवायचे?", "refused: the material has no cubic equations"),
            Question("unrelated", "२०१८ च्या फुटबॉल विश्वचषकाचा अंतिम सामना कोणी जिंकला?", "not_found (no model call)"),
            Question("timetable", "माझे पुढचे लेक्चर कोणते आहे?", "schedule_answered, route schedule (no model call)"),
            Question("limit", limit_question("mr", limit), "answered; the question is exactly at the length limit"),
        ),
    }


QUESTIONS: Final = build_questions(config.settings.CHAT_MAX_INPUT_CHARS)


# ── arguments ────────────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True, slots=True)
class E2EArgs:
    base_url: str
    lang: str
    pause: float
    show_text: bool
    email: str | None
    tenant: str | None
    class_filter: str | None
    subject_filter: str | None
    only: tuple[str, ...]


def _pause(text: str) -> float:
    value = float(text)
    if not 0 <= value < float("inf"):
        raise argparse.ArgumentTypeError("must be 0 or more")
    return value


def _kinds(text: str) -> tuple[str, ...]:
    kinds = tuple(part.strip() for part in text.split(",") if part.strip())
    bad = [kind for kind in kinds if kind not in KINDS]
    if bad or not kinds:
        raise argparse.ArgumentTypeError(f"choose from: {', '.join(KINDS)}")
    return kinds


def parse_args(argv: Sequence[str] | None = None) -> E2EArgs:
    parser = argparse.ArgumentParser(prog="chat_e2e", description="Ask a running chat API a small question set (dev only).")
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL, help=f"default {DEFAULT_BASE_URL}; this machine only")
    parser.add_argument("--lang", choices=[*LANGS, "both"], default="both")
    parser.add_argument("--pause", type=_pause, default=DEFAULT_PAUSE_S, help="seconds between questions (default 20)")
    parser.add_argument("--show-text", action="store_true", help="also print the question, the answer and the sources' titles")
    parser.add_argument("--email", default=None, help="default: CHAT_E2E_EMAIL")
    parser.add_argument("--tenant", default=None, help="default: CHAT_E2E_TENANT (the tenant slug)")
    parser.add_argument("--class", dest="class_filter", default=None, help="part of the class name to use")
    parser.add_argument("--subject", dest="subject_filter", default=None, help="part of the subject name to use")
    parser.add_argument("--only", type=_kinds, default=KINDS, help=f"question kinds to ask: {', '.join(KINDS)}")
    ns = parser.parse_args(argv)
    return E2EArgs(base_url=ns.base_url, lang=ns.lang, pause=ns.pause, show_text=ns.show_text, email=ns.email,
                   tenant=ns.tenant, class_filter=ns.class_filter, subject_filter=ns.subject_filter, only=tuple(ns.only))


# ── output ───────────────────────────────────────────────────────────────────────────────────────────


def say(text: str, *, error: bool = False) -> None:
    """Plain ASCII: a Windows console may not print Devanagari."""
    print(text.encode("ascii", "replace").decode("ascii"), file=sys.stderr if error else sys.stdout, flush=True)


def printable(text: str) -> str:
    """Untrusted text for a terminal: no control, format or private-use character (an escape sequence, a bidi mark)
    except the line break."""
    return "".join(ch for ch in text if ch == "\n" or unicodedata.category(ch)[0] != "C")


def say_text(text: str) -> None:
    """Text for --show-text: real characters when the console can print them, `\\uXXXX` when it cannot."""
    encoding = getattr(sys.stdout, "encoding", None) or "ascii"
    print(printable(text).encode(encoding, "backslashreplace").decode(encoding), flush=True)


def safe_code(value: object) -> str:
    """A code from the server, shown only when it looks like one (lower-case words): anything else could hold a secret."""
    return value if isinstance(value, str) and _SAFE_CODE.fullmatch(value) else "unparsed"


# ── reading one stream ───────────────────────────────────────────────────────────────────────────────


@dataclass
class StreamResult:
    route: str | None = None
    language: str | None = None
    text: str = ""
    replaced: bool = False
    outcome: str = "no_terminal_event"
    citations: list[schemas.CitationResponse] = field(default_factory=list)
    prompt_tokens: int = 0
    completion_tokens: int = 0
    estimated: bool = False
    error_code: str | None = None
    first_token_ms: int | None = None
    total_ms: int = 0
    server_first_token_ms: int | None = None
    server_total_ms: int | None = None
    finished: bool = False  # a `done` or an `error` arrived
    problem: str | None = None  # what the stream did that the contract (docs/api/phase6.md section 4.2) does not allow


async def read_stream(lines: AsyncIterable[str], *, clock: Callable[[], float], started: float) -> StreamResult:
    """Read the lines of one answer. Parses by the `event:` name, ignores comment lines and unknown events, validates
    every known event with its model and checks the order rules. Never raises on what the server sent."""
    result = StreamResult()
    name: str | None = None
    data: list[str] = []
    seen_meta = False
    async for line in lines:
        if line == "":
            if name is not None:
                if result.finished and result.problem is None and name in EVENT_MODELS:
                    result.problem = "an event came after done or error"
                if not _apply(result, name, data, seen_meta, clock, started):
                    break
                seen_meta = seen_meta or name == "meta"
            name, data = None, []
            continue
        if line.startswith(":"):
            continue
        key, _, value = line.partition(":")
        value = value.removeprefix(" ")
        if key == "event":
            name = value
        elif key == "data":
            data.append(value)
    if result.problem is None and not result.finished:
        result.problem = "the stream ended without done or error"
    result.total_ms = _ms(clock() - started)
    return result


def _ms(seconds: float) -> int:
    return max(0, int(seconds * 1000))


def _apply(result: StreamResult, name: str, data: list[str], seen_meta: bool, clock: Callable[[], float],
           started: float) -> bool:
    """One event. False: the stream is broken and reading stops."""
    model = EVENT_MODELS.get(name)
    if model is None:  # an unknown event name is ignored (docs/api/phase6.md 4.1)
        return True
    if name != "meta" and not seen_meta:
        return _broken(result, f"the stream did not start with meta (first event: {name})")
    try:
        event = model.model_validate(json.loads("\n".join(data)))
    except (ValueError, ValidationError):  # json errors are ValueErrors; the reason is never printed (it holds the data)
        return _broken(result, f"a {name} event does not match its model")
    if isinstance(event, schemas.SseMetaEvent):
        if seen_meta:
            return _broken(result, "a second meta event")
        result.route, result.language = event.route, event.language
    elif isinstance(event, schemas.SseTokenEvent):
        if result.first_token_ms is None:
            result.first_token_ms = _ms(clock() - started)
        result.text += event.text
    elif isinstance(event, schemas.SseReplaceEvent):
        result.replaced, result.text = True, event.text
    elif isinstance(event, schemas.SseCitationsEvent):
        result.citations = list(event.items)
    elif isinstance(event, schemas.SseDoneEvent):
        result.finished, result.outcome = True, safe_code(event.outcome)
        result.prompt_tokens, result.completion_tokens = event.usage.prompt_tokens, event.usage.completion_tokens
        result.estimated = event.usage.estimated
        result.server_first_token_ms, result.server_total_ms = event.latency_ms.first_token, event.latency_ms.total
    elif isinstance(event, schemas.SseErrorEvent):
        result.finished, result.outcome, result.error_code = True, "error", safe_code(event.code)
    return True


def _broken(result: StreamResult, problem: str) -> bool:
    result.problem, result.outcome = problem, "malformed_stream"
    return False


# ── one row of the table ─────────────────────────────────────────────────────────────────────────────


@dataclass
class Row:
    lang: str
    index: int
    total: int
    question: Question
    outcome: str
    route: str | None = None
    first_token_ms: int | None = None
    total_ms: int | None = None
    prompt_tokens: int = 0
    completion_tokens: int = 0
    estimated: bool = False
    citations: list[schemas.CitationResponse] = field(default_factory=list)
    replaced: bool = False
    error: str | None = None
    text: str = ""
    finished: bool = False
    problem: str | None = None

    def line(self) -> str:
        first = "-" if self.first_token_ms is None else f"{self.first_token_ms}ms"
        total = "-" if self.total_ms is None else f"{self.total_ms}ms"
        tokens = f"{'~' if self.estimated else ''}{self.prompt_tokens}+{self.completion_tokens}"
        return (f"{self.lang} {self.index}/{self.total} {self.question.kind:<10} route={self.route or '-'} "
                f"outcome={self.outcome} first={first} total={total} tokens={tokens} citations={len(self.citations)} "
                f"replace={'yes' if self.replaced else 'no'} error={self.error or '-'}")


def row_from_stream(base: Row, result: StreamResult) -> Row:
    base.outcome, base.route = result.outcome, result.route
    base.first_token_ms, base.total_ms = result.first_token_ms, result.total_ms
    base.prompt_tokens, base.completion_tokens, base.estimated = result.prompt_tokens, result.completion_tokens, result.estimated
    base.citations, base.replaced, base.error = result.citations, result.replaced, result.error_code
    base.text, base.finished, base.problem = result.text, result.finished, result.problem
    return base


class RunStopped(Exception):
    """The run ends here. The reason is a fixed text with at most a safe code in it."""


def error_code_of(body: bytes) -> str:
    try:
        detail = json.loads(body).get("detail")
    except (ValueError, AttributeError):
        return "unparsed"
    if isinstance(detail, list):
        return "validation"
    return safe_code(detail.get("code")) if isinstance(detail, dict) else "unparsed"


def retry_after_of(response: httpx.Response, body: bytes) -> float | None:
    """Seconds to wait: the Retry-After header, else `retry_after_seconds` of the body, else None."""
    candidates: list[object] = [response.headers.get("retry-after")]
    try:
        detail = json.loads(body).get("detail")
        candidates.append(detail.get("retry_after_seconds") if isinstance(detail, dict) else None)
    except (ValueError, AttributeError):
        pass
    for candidate in candidates:
        if isinstance(candidate, bool) or not isinstance(candidate, (str, int, float)):
            continue
        try:
            value = float(candidate)
        except ValueError:
            continue
        if 0 <= value < float("inf"):
            return value
    return None


# ── preflight ────────────────────────────────────────────────────────────────────────────────────────


def is_local_url(url: str) -> bool:
    try:
        parts = urlsplit(url)
        _ = parts.port  # a bad port raises
    except ValueError:
        return False
    return (parts.scheme in ("http", "https") and parts.hostname in LOCAL_HOSTS
            and parts.username is None and parts.password is None)


@dataclass(frozen=True, slots=True)
class Credentials:
    email: str
    password: str
    tenant: str


def credentials_of(args: E2EArgs, env: Mapping[str, str]) -> tuple[Credentials | None, list[str]]:
    email = args.email or env.get("CHAT_E2E_EMAIL", "")
    tenant = args.tenant or env.get("CHAT_E2E_TENANT", "")
    password = env.get("CHAT_E2E_PASSWORD", "")
    missing = [name for name, value in (("CHAT_E2E_EMAIL (or --email)", email), ("CHAT_E2E_PASSWORD", password),
                                        ("CHAT_E2E_TENANT (or --tenant)", tenant)) if not value]
    if missing:
        return None, [f"set {name}." for name in missing]
    return Credentials(email, password, tenant), []


def preflight(args: E2EArgs, env: Mapping[str, str]) -> tuple[Credentials | None, list[str]]:
    """Why this run may not start. Nothing is created or sent here."""
    if not config.settings.is_development:
        return None, ["ENVIRONMENT must be development."]
    if not is_local_url(args.base_url):
        return None, ["--base-url must be an API on this machine (http or https, host localhost, 127.0.0.1 or ::1)."]
    return credentials_of(args, env)


# ── the run ──────────────────────────────────────────────────────────────────────────────────────────

Sleep = Callable[[float], Awaitable[None]]


class Run:
    def __init__(self, client: httpx.AsyncClient, args: E2EArgs, creds: Credentials, *, sleep: Sleep,
                 clock: Callable[[], float]) -> None:
        self.client, self.args, self.creds, self.sleep, self.clock = client, args, creds, sleep, clock
        self.token = ""
        self.rows: list[Row] = []
        self.stopped: str | None = None
        self.rate_limit_waits = 0

    # -- plain JSON calls --------------------------------------------------------------------------

    async def call(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        try:
            return await self.client.request(method, path, headers=headers, **kwargs)
        except httpx.TransportError:  # the text of the exception can hold a URL or a header: only a fixed line goes out
            raise RunStopped(f"cannot reach the API at {self.args.base_url.rstrip('/')}: is it running?") from None

    @staticmethod
    def describe(what: str, response: httpx.Response) -> str:
        text = f"{what}: HTTP {response.status_code} code={error_code_of(response.content)}"
        retry = retry_after_of(response, response.content)
        return text if retry is None else f"{text} retry_after={retry:.0f}s"

    async def login(self) -> None:
        response = await self.call("POST", "/api/v1/auth/login", json={
            "email": self.creds.email, "password": self.creds.password, "tenant_slug": self.creds.tenant})
        if response.status_code != 200:
            raise RunStopped(self.describe("login failed", response))
        try:
            token = response.json()["access_token"]
        except (ValueError, KeyError, TypeError):
            token = None
        if not isinstance(token, str) or not token:
            raise RunStopped("login failed: the answer is not the expected JSON")
        self.token = token
        say(f"Logged in (tenant {self.creds.tenant}).")

    async def pick_pair(self) -> tuple[str, str, str, str]:
        response = await self.call("GET", "/api/v1/me/classes")
        if response.status_code != 200:
            raise RunStopped(self.describe("cannot list the classes", response))
        try:
            classes = response.json()
            assert isinstance(classes, list)
        except (ValueError, AssertionError):
            raise RunStopped("cannot list the classes: the answer is not the expected JSON") from None
        want_class = (self.args.class_filter or "").casefold()
        want_subject = (self.args.subject_filter or "").casefold()
        for item in classes:
            if not isinstance(item, dict) or want_class not in str(item.get("name", "")).casefold():
                continue
            for subject in item.get("subjects") or []:
                if isinstance(subject, dict) and want_subject in str(subject.get("name", "")).casefold():
                    return str(item.get("id")), str(item.get("name")), str(subject.get("id")), str(subject.get("name"))
        raise RunStopped("this student has no class with a subject to ask about (see the enrolment and --class, --subject).")

    async def start_conversation(self, class_id: str, subject_id: str, lang: str) -> str | None:
        response = await self.call("POST", "/api/v1/chat/conversations", json={"class_id": class_id, "subject_id": subject_id})
        if response.status_code == 201:
            try:
                return str(uuid.UUID(str(response.json()["id"])))
            except (ValueError, KeyError, TypeError):
                raise RunStopped("cannot start a conversation: the answer is not the expected JSON") from None
        text = self.describe(f"cannot start a {lang} conversation", response)
        if response.status_code >= 500 or response.status_code == 429:
            raise RunStopped(text)
        say(text)
        return None

    # -- one question ------------------------------------------------------------------------------

    async def ask(self, conversation_id: str, base: Row) -> tuple[Row, str | None]:
        """The row of this question, and why the run must stop now (or None)."""
        body = {"content": base.question.text, "client_request_id": str(uuid.uuid4())}
        path = f"/api/v1/chat/conversations/{conversation_id}/messages"
        waits = 0
        while True:
            started = self.clock()
            try:
                async with asyncio.timeout(STREAM_DEADLINE_S):
                    async with self.client.stream("POST", path, json=body, headers={
                            "Authorization": f"Bearer {self.token}", "Accept": "text/event-stream"}) as response:
                        content_type = response.headers.get("content-type", "")
                        if response.status_code == 200 and "text/event-stream" in content_type:
                            result = await read_stream(response.aiter_lines(), clock=self.clock, started=started)
                            return row_from_stream(base, result), None
                        content = await response.aread()
                        status = response.status_code
                        code = error_code_of(content)
                        retry = retry_after_of(response, content)
            except (TimeoutError, httpx.ReadTimeout, httpx.WriteTimeout, httpx.PoolTimeout):
                base.outcome, base.problem = "client_timeout", "no complete answer in time"
                return base, None
            except httpx.TransportError:
                raise RunStopped(f"cannot reach the API at {self.args.base_url.rstrip('/')}: is it running?") from None
            if status == 200:
                base.outcome, base.problem = "unexpected_response", "a 200 that is not an event stream"
                return base, None
            base.outcome, base.error = f"http_{status}", code
            if status >= 500:
                return base, f"HTTP {status} code={code} on a question (a 5xx stops the run)"
            if status != 429:
                return base, None
            if retry is not None and retry > MAX_WAIT_S:
                return base, f"HTTP 429 code={code} asks for a wait of {retry:.0f} s (a daily limit): not waited"
            if waits >= MAX_RATE_LIMIT_WAITS:
                return base, f"HTTP 429 code={code} again after {waits} waits"
            wait = retry + WAIT_MARGIN_S if retry is not None else max(self.args.pause, FALLBACK_WAIT_S)
            waits += 1
            self.rate_limit_waits += 1
            say(f"  429 {code}: waiting {wait:.0f} s, then asking the same question again")
            await self.sleep(wait)

    # -- the whole run -----------------------------------------------------------------------------

    async def execute(self) -> None:
        await self.login()
        class_id, class_name, subject_id, subject_name = await self.pick_pair()
        say(f"Using class '{class_name}', subject '{subject_name}'. Pause {self.args.pause:g} s between questions.")
        langs = LANGS if self.args.lang == "both" else (self.args.lang,)
        first = True
        for lang in langs:
            questions = [q for q in QUESTIONS[lang] if q.kind in self.args.only]
            conversation_id = await self.start_conversation(class_id, subject_id, lang)
            if conversation_id is None:
                continue
            for index, question in enumerate(questions, 1):
                if not first and self.args.pause > 0:
                    await self.sleep(self.args.pause)
                first = False
                row, stop = await self.ask(conversation_id, Row(lang, index, len(questions), question, "pending"))
                self.rows.append(row)
                self.report(row)
                if stop is not None:
                    raise RunStopped(stop)

    def report(self, row: Row) -> None:
        say(row.line())
        if row.problem:
            say(f"    contract problem: {row.problem}")
        if self.args.show_text:
            say_text(f"    expect: {row.question.expect}")
            say_text(f"    Q: {row.question.text}")
            say_text(f"    A: {row.text}")
            for citation in row.citations:
                place = f"page {citation.page_start}" if citation.location_kind == "page" else citation.location_kind
                say_text(f"    source {citation.label}: {citation.document_title} ({place})")

    def summary(self) -> str:
        rows = self.rows
        outcomes = Counter(row.outcome for row in rows)
        errors = Counter(row.error for row in rows if row.error)
        problems = sum(1 for row in rows if row.problem)
        lines = [
            "",
            f"Summary: asked {len(rows)}, finished {sum(1 for row in rows if row.finished)}, stopped early: "
            f"{'yes (' + self.stopped + ')' if self.stopped else 'no'}",
            "  outcomes: " + (", ".join(f"{name} {count}" for name, count in sorted(outcomes.items(), key=lambda kv: (-kv[1], kv[0])))
                              or "none"),
            f"  replace events: {sum(1 for row in rows if row.replaced)}",
            f"  tokens (done.usage): prompt {sum(row.prompt_tokens for row in rows)}, "
            f"completion {sum(row.completion_tokens for row in rows)}",
            "  errors: " + (", ".join(f"{name} {count}" for name, count in sorted(errors.items())) or "none"),
            f"  contract problems: {problems}",
            f"  waits for a 429: {self.rate_limit_waits}",
        ]
        return "\n".join(lines)


async def run_e2e(
    args: E2EArgs,
    *,
    env: Mapping[str, str] | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    sleep: Sleep = asyncio.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> int:
    creds, problems = preflight(args, os.environ if env is None else env)
    if creds is None:
        for problem in problems:
            say(f"chat_e2e refuses: {problem}", error=True)
        return 2
    # trust_env=False: a proxy variable must not send the password anywhere; no redirect is followed for the same reason.
    async with httpx.AsyncClient(
        base_url=args.base_url.rstrip("/"), transport=transport, timeout=httpx.Timeout(10.0, read=30.0),
        follow_redirects=False, trust_env=False, headers={"User-Agent": "chat_e2e"},
    ) as client:
        run = Run(client, args, creds, sleep=sleep, clock=clock)
        try:
            await run.execute()
        except RunStopped as stop:
            run.stopped = str(stop)
            say(f"Stopping: {stop}")
    say(run.summary())
    return 1 if run.stopped or any(row.problem for row in run.rows) else 0


def main(argv: Sequence[str] | None = None) -> int:
    return asyncio.run(run_e2e(parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main())

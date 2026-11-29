"""
Step 6a-14: app/scripts/chat_e2e.py, the owner-run end-to-end check of the real chat stack.

The script talks to a RUNNING API over HTTP. These tests never open a socket: every answer comes from an httpx
MockTransport, and the streams are the RECORDED wire output of docs/api/phase6.md (the same blocks the contract tests
compare with a fresh recording). The "secrets" are canaries that must never reach any output.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import AsyncIterator, Callable, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest

from app.core.config import settings
from app.scripts import chat_e2e as ce
from app.services import chat_condense, chat_language, chat_router
from app.services.chat_messages import clean_message
from tests.fixtures.chat_contract import doc_blocks

PASSWORD = "pw-canary-7d1c9e03-never-in-any-output"
TOKEN = "tok-canary-5b8a21f4-never-in-any-output"
EMAIL = "student@acme.edu"
TENANT = "acme"
ENV = {"CHAT_E2E_EMAIL": EMAIL, "CHAT_E2E_PASSWORD": PASSWORD, "CHAT_E2E_TENANT": TENANT}

CLASS_ID = "d64c4fcf-6a6b-4e8d-81ed-a9005d53fb73"
MATH_ID = "a2213644-6662-4db9-8d0a-637096f300eb"
PHYS_ID = "b3324755-7773-4eca-9e1b-748107a411fc"
EMPTY_CLASS_ID = "0aa1c9a2-1111-4c2d-9b7e-2f1e4c5d6a7b"
CONVERSATION_ID = "6f84fb23-8299-4628-a686-20fbb42514cd"

STREAMS = doc_blocks("stream")
ANSWERED = STREAMS["answered"]
REPLACE = STREAMS["replace"]
ERRORED = STREAMS["error"]

CLASSES = [
    {"id": EMPTY_CLASS_ID, "name": "Class 09-Z", "kind": "section", "subjects": []},
    {"id": CLASS_ID, "name": "Class 10-A", "kind": "section",
     "subjects": [{"id": MATH_ID, "name": "Mathematics", "code": "MATH101"},
                  {"id": PHYS_ID, "name": "Physics", "code": "PHYS101"}]},
]


def sse(body: str) -> httpx.Response:
    return httpx.Response(200, headers={"content-type": "text/event-stream; charset=utf-8"}, content=body.encode())


def error(status: int, code: str, message: str = "x", **extra: Any) -> Callable[[httpx.Request], httpx.Response]:
    def make(_: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"detail": {"code": code, "message": message, **extra}})

    return make


def too_many(retry_after: int | None, *, code: str = "chat_rate_limit_exceeded", body: bool = True) -> Callable[[httpx.Request], httpx.Response]:
    def make(_: httpx.Request) -> httpx.Response:
        headers = {"Retry-After": str(retry_after)} if retry_after is not None else {}
        detail: dict[str, Any] = {"code": code, "message": "slow down"}
        if body and retry_after is not None:
            detail["retry_after_seconds"] = retry_after
        return httpx.Response(429, headers=headers, json={"detail": detail})

    return make


class Api:
    """A fake API. `messages` is a queue for POST .../messages: a str is a 200 stream body, a callable builds any
    response; when the queue is empty every question gets `default`."""

    def __init__(self, messages: list[Any] | None = None, *, default: str = ANSWERED,
                 classes: list[dict[str, Any]] | None = None, login: Any = None, classes_answer: Any = None,
                 conversation_answer: Any = None) -> None:
        self.messages = list(messages or [])
        self.default = default
        self.classes = CLASSES if classes is None else classes
        self.login_answer = login
        self.classes_answer = classes_answer
        self.conversation_answer = conversation_answer
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if path == "/api/v1/auth/login":
            if self.login_answer is not None:
                return self._answer(self.login_answer, request)
            return httpx.Response(200, json={"access_token": TOKEN, "token_type": "bearer", "user_id": "u", "is_admin": False})
        if path == "/api/v1/me/classes":
            if self.classes_answer is not None:
                return self._answer(self.classes_answer, request)
            return httpx.Response(200, json=self.classes)
        if path == "/api/v1/chat/conversations":
            if self.conversation_answer is not None:
                return self._answer(self.conversation_answer, request)
            return httpx.Response(201, json={"id": CONVERSATION_ID, "title": None})
        if path.endswith("/messages"):
            item = self.messages.pop(0) if self.messages else self.default
            return self._answer(item, request)
        return httpx.Response(404, json={"detail": {"code": "not_found", "message": "Resource not found."}})

    @staticmethod
    def _answer(item: Any, request: httpx.Request) -> httpx.Response:
        if isinstance(item, str):
            return sse(item)
        return item(request)  # type: ignore[no-any-return]

    def of(self, suffix: str) -> list[httpx.Request]:
        return [r for r in self.requests if r.url.path.endswith(suffix)]

    @property
    def message_requests(self) -> list[httpx.Request]:
        return [r for r in self.requests if r.url.path.endswith("/messages")]

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self)


class Clock:
    """Time moves 50 ms per reading and by the pause on a sleep, so latencies are fixed numbers."""

    def __init__(self) -> None:
        self.now = 100.0
        self.sleeps: list[float] = []

    def __call__(self) -> float:
        self.now += 0.05
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


@pytest.fixture(autouse=True)
def _development(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "development")


def args_for(*extra: str) -> ce.E2EArgs:
    return ce.parse_args(["--lang", "en", *extra])


async def go(api: Api, *extra: str, env: Mapping[str, str] | None = None, lang: str = "en") -> tuple[int, Clock]:
    clock = Clock()
    args = ce.parse_args(["--lang", lang, *extra])
    code = await ce.run_e2e(args, env=ENV if env is None else env, transport=api.transport, sleep=clock.sleep, clock=clock)
    return code, clock


def lines_of(out: str, prefix: str = "en ") -> list[str]:
    return [line for line in out.splitlines() if re.match(rf"{prefix}\d+/\d+ ", line)]


# ── the refusals, before any connection ──────────────────────────────────────────────────────────────


@pytest.mark.parametrize("environment", ["production", "staging", "test", ""])
async def test_it_refuses_outside_development_before_any_request(environment: str, monkeypatch: pytest.MonkeyPatch,
                                                                capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", environment)
    api = Api()
    code, clock = await go(api)
    assert code == 2
    assert api.requests == [] and clock.sleeps == []
    assert "ENVIRONMENT must be development" in capsys.readouterr().err


def test_main_refuses_outside_development_before_building_a_client(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")

    def no_client(*_: Any, **__: Any) -> None:
        raise AssertionError("an HTTP client was built outside development")

    monkeypatch.setattr(httpx, "AsyncClient", no_client)
    for name in ce.CREDENTIAL_VARIABLES:
        monkeypatch.setenv(name, "x")
    assert ce.main([]) == 2


@pytest.mark.parametrize("url", [
    "https://api.example.com", "http://10.0.0.5:8000", "http://localhost.evil.example", "http://evil.example/localhost",
    "http://127.0.0.1.evil.example:8000", "http://192.168.1.20:8000", "ftp://localhost", "localhost:8000", "",
    "http://user:secret-in-url@localhost:8000", "http://localhost:notaport",
])
async def test_only_a_local_api_is_ever_called(url: str, capsys: pytest.CaptureFixture[str]) -> None:
    api = Api()
    code, _ = await go(api, "--base-url", url)
    out = capsys.readouterr()
    assert code == 2 and api.requests == []
    assert "base-url" in out.err and "secret-in-url" not in out.out + out.err  # the URL is not echoed back


@pytest.mark.parametrize("url", ["http://localhost:8000", "http://127.0.0.1:8000", "http://[::1]:8000", "http://localhost",
                                 "http://localhost:8000/"])
async def test_a_local_api_is_accepted(url: str) -> None:
    api = Api()
    code, _ = await go(api, "--base-url", url)
    assert code == 0 and api.requests


@pytest.mark.parametrize("missing", ["CHAT_E2E_EMAIL", "CHAT_E2E_PASSWORD", "CHAT_E2E_TENANT"])
async def test_missing_credentials_are_refused_by_name_without_a_request(missing: str, capsys: pytest.CaptureFixture[str]) -> None:
    env = {k: v for k, v in ENV.items() if k != missing}
    api = Api()
    code, _ = await go(api, env=env)
    out = capsys.readouterr()
    assert code == 2 and api.requests == []
    assert missing in out.err
    assert PASSWORD not in out.out + out.err


async def test_arguments_override_the_environment_but_the_password_is_environment_only() -> None:
    api = Api()
    env = {"CHAT_E2E_PASSWORD": PASSWORD}
    code, _ = await go(api, "--email", "other@acme.edu", "--tenant", "default", env=env)
    assert code == 0
    body = api.of("/login")[0].content
    assert b"other@acme.edu" in body and b'"default"' in body
    with pytest.raises(SystemExit):
        ce.parse_args(["--password", "x"])


# ── the requests it makes ────────────────────────────────────────────────────────────────────────────


async def test_the_login_the_conversation_and_the_questions() -> None:
    api = Api()
    code, _ = await go(api)
    assert code == 0
    assert [r.url.path for r in api.requests[:3]] == ["/api/v1/auth/login", "/api/v1/me/classes", "/api/v1/chat/conversations"]
    import json
    assert json.loads(api.of("/login")[0].content) == {"email": EMAIL, "password": PASSWORD, "tenant_slug": TENANT}
    assert "authorization" not in api.of("/login")[0].headers
    for request in api.requests[1:]:
        assert request.headers["authorization"] == f"Bearer {TOKEN}"
    assert json.loads(api.of("/conversations")[0].content) == {"class_id": CLASS_ID, "subject_id": MATH_ID}
    ids = []
    for request, question in zip(api.message_requests, ce.QUESTIONS["en"], strict=True):
        body = json.loads(request.content)
        assert set(body) == {"content", "client_request_id"}
        assert body["content"] == question.text
        ids.append(str(uuid.UUID(body["client_request_id"])))
        assert request.url.path == f"/api/v1/chat/conversations/{CONVERSATION_ID}/messages"
        assert "text/event-stream" in request.headers["accept"]
    assert len(set(ids)) == len(ids) == 6
    assert PASSWORD not in "".join(str(r.url) for r in api.requests)


async def test_it_picks_the_first_class_with_a_subject_and_honours_the_filters() -> None:
    import json
    api = Api()
    await go(api)
    assert json.loads(api.of("/conversations")[0].content)["class_id"] == CLASS_ID
    api = Api()
    await go(api, "--subject", "phys", "--class", "10-a")
    assert json.loads(api.of("/conversations")[0].content) == {"class_id": CLASS_ID, "subject_id": PHYS_ID}


async def test_a_student_with_no_class_and_subject_stops_cleanly(capsys: pytest.CaptureFixture[str]) -> None:
    api = Api(classes=[CLASSES[0]])
    code, _ = await go(api)
    assert code == 1 and api.of("/conversations") == []
    assert "no class with a subject" in capsys.readouterr().out.lower()


async def test_both_languages_use_one_conversation_each_and_both_sets_are_asked() -> None:
    api = Api()
    code, clock = await go(api, lang="both")
    assert code == 0
    assert len(api.of("/conversations")) == 2 and len(api.message_requests) == 12
    assert clock.sleeps == [20.0] * 11


async def test_only_picks_question_kinds() -> None:
    import json
    api = Api()
    await go(api, "--only", "unrelated,answerable")
    sent = [json.loads(r.content)["content"] for r in api.message_requests]
    assert sent == [q.text for q in ce.QUESTIONS["en"] if q.kind in {"answerable", "unrelated"}]
    with pytest.raises(SystemExit):
        ce.parse_args(["--only", "nonsense"])


# ── reading the stream ───────────────────────────────────────────────────────────────────────────────


async def test_an_answer_with_citations(capsys: pytest.CaptureFixture[str]) -> None:
    code, _ = await go(Api(), "--only", "answerable")
    out = capsys.readouterr().out
    assert code == 0
    (line,) = lines_of(out)
    assert "outcome=answered" in line and "tokens=900+120" in line and "citations=2" in line
    assert "replace=no" in line and "error=-" in line and "route=rag" in line
    assert re.search(r"first=\d+ms total=\d+ms", line)


async def test_a_replace_event(capsys: pytest.CaptureFixture[str]) -> None:
    await go(Api(default=REPLACE), "--only", "answerable")
    (line,) = lines_of(capsys.readouterr().out)
    assert "replace=yes" in line and "outcome=no_valid_citations" in line and "citations=0" in line and "error=-" in line


async def test_an_error_after_some_text(capsys: pytest.CaptureFixture[str]) -> None:
    code, _ = await go(Api(default=ERRORED), "--only", "answerable")
    (line,) = lines_of(capsys.readouterr().out)
    assert code == 0  # an error EVENT is an answer to report, not a reason to stop (only an HTTP 5xx stops)
    assert "outcome=error" in line and "error=stream_interrupted" in line and "tokens=0+0" in line and "replace=no" in line


class _Chunks(httpx.AsyncByteStream):
    def __init__(self, chunks: tuple[bytes, ...]) -> None:
        self.chunks = chunks

    async def __aiter__(self) -> AsyncIterator[bytes]:
        for chunk in self.chunks:
            yield chunk


def stream_reader(*chunks: bytes) -> Callable[[], AsyncIterator[str]]:
    """The lines httpx gives for a body that arrives in these pieces (exactly what the script reads)."""

    async def lines() -> AsyncIterator[str]:
        response = httpx.Response(200, stream=_Chunks(chunks))
        async for line in response.aiter_lines():
            yield line

    return lines


async def test_the_reader_handles_events_cut_at_any_byte_including_inside_a_character() -> None:
    wire = ('event: meta\ndata: {"message_id":"68d57458-1a36-4854-a971-6e3b805168b9","user_message_id":"f764aa9f-7526-400c-aed6-65e32c0abcd7",'
            '"route":"rag","language":"mr"}\n\n: ping\n\nevent: token\ndata: {"text":"वर्ग"}\n\n'
            'event: mystery\ndata: {"x":1}\n\n'
            'event: done\ndata: {"outcome":"answered","partial":false,"usage":{"prompt_tokens":5,"completion_tokens":6,"estimated":true},'
            '"latency_ms":{"first_token":7,"total":8}}\n\n').encode()
    cuts = [wire[i:i + 3] for i in range(0, len(wire), 3)]  # three bytes: Devanagari characters are split
    result = await ce.read_stream(stream_reader(*cuts)(), clock=Clock(), started=0.0)
    assert result.problem is None
    assert result.outcome == "answered" and result.text == "वर्ग" and result.language == "mr"
    assert (result.prompt_tokens, result.completion_tokens, result.estimated) == (5, 6, True)
    assert (result.server_first_token_ms, result.server_total_ms) == (7, 8)


async def test_the_final_text_after_a_replace_is_the_replace_text() -> None:
    result = await ce.read_stream(stream_reader(REPLACE.encode())(), clock=Clock(), started=0.0)
    assert result.replaced and result.text.startswith("I couldn't find this")
    assert "Nothing cited" not in result.text


@pytest.mark.parametrize("wire", [
    'event: meta\ndata: {"message_id":"68d57458-1a36-4854-a971-6e3b805168b9","user_message_id":"f764aa9f-7526-400c-aed6-65e32c0abcd7","route":"rag","language":"en"}\n\n'
    'event: token\ndata: {"text":"partial"}\n\n',  # the connection ends with neither done nor error
])
async def test_a_stream_with_no_end_is_reported_not_trusted(wire: str) -> None:
    result = await ce.read_stream(stream_reader(wire.encode())(), clock=Clock(), started=0.0)
    assert result.outcome == "no_terminal_event" and result.problem


META = ('event: meta\ndata: {"message_id":"68d57458-1a36-4854-a971-6e3b805168b9","user_message_id":"f764aa9f-7526-400c-aed6-65e32c0abcd7",'
        '"route":"rag","language":"en"}\n\n')


@pytest.mark.parametrize(("wire", "problem"), [
    (META + "event: token\ndata: not json\n\n", "a token event does not match its model"),
    (META + 'event: token\ndata: {"text":"x","extra":1}\n\n', "a token event does not match its model"),  # unknown key
    (META + 'event: done\ndata: {"outcome":"answered"}\n\n', "a done event does not match its model"),
    (META + 'event: token\ndata: {"text":1}\n\n', "a token event does not match its model"),
    (META + META, "a second meta event"),
    ('event: token\ndata: {"text":"x"}\n\n', "did not start with meta"),
    ('event: done\ndata: {"outcome":"answered"}\n\n', "did not start with meta"),
])
async def test_a_malformed_stream_is_a_finding_not_a_crash(wire: str, problem: str) -> None:
    result = await ce.read_stream(stream_reader(wire.encode())(), clock=Clock(), started=0.0)
    assert result.outcome == "malformed_stream" and result.problem and problem in result.problem


async def test_events_after_the_end_are_a_finding() -> None:
    done = ('event: done\ndata: {"outcome":"answered","partial":false,"usage":{"prompt_tokens":1,"completion_tokens":2,"estimated":false},'
            '"latency_ms":{"first_token":3,"total":4}}\n\n')
    result = await ce.read_stream(stream_reader((META + done + 'event: token\ndata: {"text":"late"}\n\n').encode())(),
                                  clock=Clock(), started=0.0)
    assert result.outcome == "answered" and result.problem and "after done or error" in result.problem


async def test_a_200_that_is_not_a_stream_is_reported(capsys: pytest.CaptureFixture[str]) -> None:
    api = Api(default="")
    api.messages = [lambda _: httpx.Response(200, json={"ok": True})]
    await go(api, "--only", "answerable")
    (line,) = lines_of(capsys.readouterr().out)
    assert "outcome=unexpected_response" in line


# ── 5xx stops, 429 waits ─────────────────────────────────────────────────────────────────────────────


async def test_the_first_5xx_on_a_message_stops_the_run(capsys: pytest.CaptureFixture[str]) -> None:
    api = Api([ANSWERED, error(503, "chat_disabled"), ANSWERED, ANSWERED])
    code, clock = await go(api)
    out = capsys.readouterr().out
    assert code == 1
    assert len(api.message_requests) == 2  # the third question is never sent
    assert clock.sleeps == [20.0]  # one pause, after the first answer; none after the 503
    assert "http_503" in lines_of(out)[1] and "error=chat_disabled" in lines_of(out)[1]
    assert "stopped early" in out.lower()


async def test_a_500_stops_the_run_too() -> None:
    api = Api([error(500, "internal_error")])
    code, _ = await go(api)
    assert code == 1 and len(api.message_requests) == 1


@pytest.mark.parametrize("where", ["login", "classes", "conversation"])
async def test_a_5xx_before_the_questions_stops_the_run(where: str) -> None:
    kwargs = {"login": {"login": error(502, "bad_gateway")}, "classes": {"classes_answer": error(500, "internal_error")},
              "conversation": {"conversation_answer": error(503, "service_unavailable")}}[where]
    api = Api(**kwargs)
    code, clock = await go(api, lang="both")
    assert code == 1 and api.message_requests == [] and clock.sleeps == []
    assert len(api.of("/conversations")) <= 1  # the second language is not tried after a 503


async def test_a_4xx_is_recorded_and_the_run_goes_on(capsys: pytest.CaptureFixture[str]) -> None:
    api = Api([error(422, "invalid_message"), error(404, "not_found")])
    code, _ = await go(api)
    out = capsys.readouterr().out
    assert code == 0 and len(api.message_requests) == 6
    first, second = lines_of(out)[:2]
    assert "outcome=http_422" in first and "error=invalid_message" in first
    assert "outcome=http_404" in second and "error=not_found" in second


async def test_the_pause_between_questions_and_none_after_the_last() -> None:
    _, clock = await go(Api())
    assert clock.sleeps == [20.0] * 5
    _, clock = await go(Api(), "--pause", "3.5")
    assert clock.sleeps == [3.5] * 5
    _, clock = await go(Api(), "--pause", "0")
    assert clock.sleeps == []


async def test_a_429_waits_for_retry_after_and_asks_the_same_question_again() -> None:
    import json
    api = Api([too_many(7)])
    code, clock = await go(api, "--only", "answerable,follow_up")
    assert code == 0
    first, again, second = api.message_requests
    assert json.loads(first.content) == json.loads(again.content)  # same text, same client_request_id
    assert json.loads(second.content)["client_request_id"] != json.loads(first.content)["client_request_id"]
    assert clock.sleeps == [8.0, 20.0]  # Retry-After 7 plus the margin, then the normal pause


async def test_retry_after_is_read_from_the_header_first_then_the_body_then_a_fallback() -> None:
    api = Api([too_many(9, body=False)])  # header only
    _, clock = await go(api, "--only", "answerable")
    assert clock.sleeps == [10.0]

    def body_only(_: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"detail": {"code": "chat_busy", "message": "m", "retry_after_seconds": 12}})

    _, clock = await go(Api([body_only]), "--only", "answerable")
    assert clock.sleeps == [13.0]

    def neither(_: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"detail": {"code": "chat_busy", "message": "m"}})

    _, clock = await go(Api([neither]), "--only", "answerable", "--pause", "30")
    assert clock.sleeps == [30.0]


async def test_a_wait_that_is_a_daily_limit_is_not_waited_and_ends_the_run(capsys: pytest.CaptureFixture[str]) -> None:
    api = Api([too_many(7200, code="chat_daily_limit_reached")])
    code, clock = await go(api)
    out = capsys.readouterr().out
    assert code == 1 and clock.sleeps == [] and len(api.message_requests) == 1
    assert "chat_daily_limit_reached" in out and "stopped early" in out.lower()


async def test_a_429_that_never_ends_stops_after_a_few_waits() -> None:
    api = Api([too_many(1)] * 20)
    code, clock = await go(api)
    assert code == 1
    assert len(api.message_requests) == 1 + ce.MAX_RATE_LIMIT_WAITS
    assert clock.sleeps == [2.0] * ce.MAX_RATE_LIMIT_WAITS


async def test_a_dead_api_is_one_clear_line_and_exit_1(capsys: pytest.CaptureFixture[str]) -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"refused for {TOKEN} {PASSWORD}", request=request)

    clock = Clock()
    code = await ce.run_e2e(args_for(), env=ENV, transport=httpx.MockTransport(refuse), sleep=clock.sleep, clock=clock)
    out = capsys.readouterr()
    assert code == 1
    assert "cannot reach the API" in out.out
    assert TOKEN not in out.out + out.err and PASSWORD not in out.out + out.err
    assert "Traceback" not in out.out + out.err


async def test_a_login_that_is_refused_or_garbled(capsys: pytest.CaptureFixture[str]) -> None:
    api = Api(login=error(401, "invalid_credentials", message=f"bad password {PASSWORD}"))
    code, _ = await go(api)
    out = capsys.readouterr()
    assert code == 1 and api.of("/classes") == []
    assert "invalid_credentials" in out.out
    api = Api(login=lambda _: httpx.Response(200, text="<html>not json</html>"))
    code, _ = await go(api)
    assert code == 1 and api.of("/classes") == []


# ── what is never printed ────────────────────────────────────────────────────────────────────────────


def _scenarios() -> dict[str, Callable[[], Api]]:
    leak = f"echo {TOKEN} {PASSWORD}"
    return {
        "ok": lambda: Api(),
        "login_refused": lambda: Api(login=error(401, "invalid_credentials", message=leak)),
        "login_5xx": lambda: Api(login=error(503, "service_unavailable", message=leak)),
        "message_5xx": lambda: Api([error(503, "chat_disabled", message=leak)]),
        "message_4xx": lambda: Api([error(422, "invalid_message", message=leak)] * 6),
        "bad_code": lambda: Api([error(422, f"code {TOKEN}", message=leak)] * 6),
        "429": lambda: Api([too_many(2)]),
        "stream_error": lambda: Api(default=ERRORED.replace("The answer was interrupted", leak)),
        "malformed": lambda: Api(default=f"event: token\ndata: {leak}\n\n"),
        "no_classes": lambda: Api(classes=[]),
    }


@pytest.mark.parametrize("scenario", sorted(_scenarios()))
@pytest.mark.parametrize("show_text", [False, True])
async def test_no_password_or_token_is_in_any_output(scenario: str, show_text: bool, capsys: pytest.CaptureFixture[str]) -> None:
    api = _scenarios()[scenario]()
    await go(api, *(["--show-text"] if show_text else []), lang="both")
    out = capsys.readouterr()
    assert PASSWORD not in out.out + out.err and TOKEN not in out.out + out.err
    assert "Bearer" not in out.out + out.err
    assert "pw-canary" not in out.out + out.err and "tok-canary" not in out.out + out.err
    if scenario == "ok":  # the check is not vacuous: the token really was sent
        assert api.requests[-1].headers["authorization"] == f"Bearer {TOKEN}"


MARKER = "PROP-MARKER-7731"
SNIPPET_MARKER = "SNIPPET-MARKER-5512"


def marked_answer() -> str:
    marked = ANSWERED.replace('{"text":"A prop is an input"}', f'{{"text":"A prop is an input {MARKER}"}}')
    marked = marked.replace('"snippet":"A prop is an input', f'"snippet":"{SNIPPET_MARKER} A prop is an input')
    assert MARKER in marked and SNIPPET_MARKER in marked
    return marked


async def test_the_answer_text_is_printed_only_with_show_text(capsys: pytest.CaptureFixture[str]) -> None:
    await go(Api(default=marked_answer()), "--only", "answerable")
    quiet = capsys.readouterr().out
    assert MARKER not in quiet and "Intro to React" not in quiet
    assert ce.QUESTIONS["en"][0].text not in quiet  # not even the question: the line names its kind
    await go(Api(default=marked_answer()), "--only", "answerable", "--show-text")
    loud = capsys.readouterr().out
    assert MARKER in loud and ce.QUESTIONS["en"][0].text in loud
    assert "S1" in loud and "Intro to React" in loud  # citation label and document title
    assert SNIPPET_MARKER not in loud  # the snippet is source text: never printed


async def test_a_replace_shows_the_replace_text_with_show_text(capsys: pytest.CaptureFixture[str]) -> None:
    await go(Api(default=REPLACE), "--only", "answerable", "--show-text")
    out = capsys.readouterr().out
    assert "I couldn't find this in your class material" in out and "Nothing cited" not in out


async def test_a_control_character_in_an_answer_never_reaches_the_terminal(capsys: pytest.CaptureFixture[str]) -> None:
    # JSON escapes on the wire: the model's text really holds an escape sequence, a bidi override and a bell
    evil = ANSWERED.replace('{"text":"A prop is an input"}', r'{"text":"\u001b[31mRED ‮flipped \u0007bell"}')
    assert r"\u001b" in evil
    await go(Api(default=evil), "--only", "answerable", "--show-text")
    out = capsys.readouterr().out
    assert "RED" in out and "\x1b" not in out and "‮" not in out and "\x07" not in out


async def test_the_default_output_is_plain_ascii_in_both_languages(capsys: pytest.CaptureFixture[str]) -> None:
    await go(Api(), lang="both")
    out = capsys.readouterr().out
    assert out.isascii() and len(lines_of(out, "mr ")) == 6


async def test_show_text_never_crashes_on_a_console_that_cannot_print_marathi(monkeypatch: pytest.MonkeyPatch) -> None:
    import io
    import sys
    raw = io.BytesIO()
    monkeypatch.setattr(sys, "stdout", io.TextIOWrapper(raw, encoding="cp1252", errors="strict", write_through=True))
    code, _ = await go(Api(), "--show-text", lang="mr")
    assert code == 0 and raw.getvalue()


# ── the summary ──────────────────────────────────────────────────────────────────────────────────────


async def test_the_summary(capsys: pytest.CaptureFixture[str]) -> None:
    api = Api([ANSWERED, REPLACE, ERRORED])
    code, _ = await go(api)
    out = capsys.readouterr().out
    assert code == 0
    assert "asked 6, finished 6, stopped early: no" in out
    assert "outcomes: answered 4, error 1, no_valid_citations 1" in out
    assert "replace events: 1" in out
    assert "tokens (done.usage): prompt 4500, completion 600" in out
    assert "errors: stream_interrupted 1" in out


# ── the question set, checked against the REAL code ──────────────────────────────────────────────────

KINDS = ("answerable", "follow_up", "near_topic", "unrelated", "timetable", "limit")


def schedule_context() -> chat_router.RouterContext:
    def ref(name: str) -> chat_router.NamedRef:
        return chat_router.NamedRef(uuid.uuid5(uuid.NAMESPACE_DNS, name), name)

    return chat_router.RouterContext(role="student", classes=(ref("Class 10-A"),), subjects=(ref("Mathematics"), ref("Physics")),
                                     timezone=ZoneInfo("Asia/Kolkata"), now=datetime(2026, 11, 23, 4, 30, tzinfo=UTC))


@pytest.mark.parametrize("lang", ["en", "mr"])
def test_the_question_set_has_every_kind_once_in_order(lang: str) -> None:
    assert tuple(q.kind for q in ce.QUESTIONS[lang]) == KINDS
    assert len({q.text for q in ce.QUESTIONS[lang]}) == 6
    assert all(q.expect for q in ce.QUESTIONS[lang])


@pytest.mark.parametrize("lang", ["en", "mr"])
def test_every_question_survives_the_servers_cleaning_unchanged(lang: str) -> None:
    for question in ce.QUESTIONS[lang]:
        assert clean_message(question.text) == question.text, question.kind


@pytest.mark.parametrize("lang", ["en", "mr"])
def test_the_limit_question_is_exactly_at_the_configured_limit(lang: str) -> None:
    limit = next(q for q in ce.QUESTIONS[lang] if q.kind == "limit").text
    assert len(limit) == settings.CHAT_MAX_INPUT_CHARS
    assert clean_message(limit) == limit
    over = ce.limit_question(lang, settings.CHAT_MAX_INPUT_CHARS + 1)
    assert len(over) == settings.CHAT_MAX_INPUT_CHARS + 1 and len(ce.limit_question(lang, 120)) == 120
    with pytest.raises(Exception, match="message_too_long"):
        clean_message(over)  # one more and the server refuses it


@pytest.mark.parametrize("lang", ["en", "mr"])
def test_the_language_of_each_question_is_the_one_it_is_asked_in(lang: str) -> None:
    for question in ce.QUESTIONS[lang]:
        assert chat_language.detect(question.text, "en") == lang, question.kind


@pytest.mark.parametrize("lang", ["en", "mr"])
def test_the_router_sends_only_the_timetable_question_to_the_schedule(lang: str) -> None:
    for question in ce.QUESTIONS[lang]:
        decision = chat_router.route(question.text, schedule_context())
        assert decision.route == ("schedule" if question.kind == "timetable" else "rag"), (question.kind, decision)


@pytest.mark.parametrize("lang", ["en", "mr"])
def test_only_the_follow_up_looks_like_one_to_the_condense_step(lang: str) -> None:
    flags = {q.kind: chat_condense.looks_like_follow_up(q.text) for q in ce.QUESTIONS[lang]}
    assert flags["follow_up"] is True
    for kind in ("answerable", "near_topic", "unrelated", "limit"):
        assert flags[kind] is False, kind


# ── rules of the source ──────────────────────────────────────────────────────────────────────────────

SOURCE = Path(ce.__file__).read_text(encoding="utf-8")


@pytest.mark.parametrize("forbidden", ["GROQ", "get_secret_value", "app.llm", "from app.db", "sqlalchemy", "LLM_RECORD"])
def test_the_script_has_no_provider_key_no_database_and_no_model_code(forbidden: str) -> None:
    assert forbidden not in SOURCE


async def test_the_http_client_ignores_proxy_variables_and_redirects(monkeypatch: pytest.MonkeyPatch) -> None:
    built: list[dict[str, Any]] = []
    real = httpx.AsyncClient

    def spy(*args: Any, **kwargs: Any) -> httpx.AsyncClient:
        built.append(kwargs)
        return real(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", spy)
    code, _ = await go(Api(), "--only", "answerable")
    assert code == 0 and len(built) == 1
    assert built[0]["trust_env"] is False and built[0]["follow_redirects"] is False  # a proxy or redirect must not see the password


def test_the_two_default_pauses_are_what_the_runbook_says() -> None:
    assert ce.DEFAULT_PAUSE_S == 20.0
    assert args_for().pause == 20.0 and args_for().base_url == "http://localhost:8000"


# ── the runbook says what the script does ────────────────────────────────────────────────────────────

RUNBOOK = Path(__file__).resolve().parents[2] / "docs" / "dev-e2e-chat.md"
SAMPLE = Path(__file__).resolve().parents[2] / "docs" / "dev-e2e-sample-material.md"


def runbook_text() -> str:
    return RUNBOOK.read_text(encoding="utf-8")


def runbook_commands() -> list[list[str]]:
    import shlex
    commands = []
    for line in runbook_text().splitlines():
        line = line.strip()
        if line.startswith("python -m app.scripts.chat_e2e"):
            commands.append(shlex.split(line.split("#")[0].replace("python -m app.scripts.chat_e2e", "", 1)))
    return commands


def test_every_chat_e2e_command_of_the_runbook_is_accepted_by_the_script() -> None:
    commands = runbook_commands()
    assert len(commands) >= 3
    for argv in commands:
        ce.parse_args(argv)


@pytest.mark.parametrize("needle", [
    "SECRET_KEY", "PLATFORM_SECRET_KEY", "GROQ_API_KEY", "CHAT_RAG_ENABLED", "LLM_CONDENSE_CHAIN", "LLM_ANSWER_CHAIN",
    "groq:openai/gpt-oss-120b", "CHAT_MAINT_DATABASE_URL", "LLM_ZDR_CONFIRMED", "2026-11-26", "0013", "0014",
    "pg_dump", "pg_restore", "alembic upgrade head", "CHAT_E2E_PASSWORD", "docker exec rag-postgres",
])
def test_the_runbook_names_what_the_owner_must_set_and_run(needle: str) -> None:
    assert needle in runbook_text()


def test_the_runbook_holds_no_secret_and_no_demo_password() -> None:
    text = runbook_text() + SAMPLE.read_text(encoding="utf-8")
    for forbidden in ("gsk_", "Student123", "Teacher123", "Admin123", "SuperAdmin123", PASSWORD, TOKEN):
        assert forbidden not in text
    assert not re.search(r"(?i)(secret_key|api_key|password)\s*=\s*[\"']?[A-Za-z0-9+/]{16,}", text)
    assert not re.search(r"[0-9a-f]{32,}", text)  # no key-like hex string


def test_the_runbook_keeps_the_zdr_flag_false_and_the_maintenance_url_unset() -> None:
    text = runbook_text()
    assert "LLM_ZDR_CONFIRMED` | **Leave it `false`" in text
    assert "CHAT_MAINT_DATABASE_URL` | **Leave it unset" in text


def test_the_sample_document_has_what_the_questions_need_and_nothing_they_must_not_find() -> None:
    text = SAMPLE.read_text(encoding="utf-8").lower()
    for needed in ("quadratic formula", "discriminant", "वर्गसमीकरण", "विवेचक"):
        assert needed.lower() in text
    for absent in ("cubic", "football", "world cup", "timetable", "lecture"):
        assert absent not in text, absent

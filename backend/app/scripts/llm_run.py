"""
app/scripts/llm_run.py
──────────────────────
What the two real-model commands share (step 6a-13a): app/scripts/llm_smoke.py (6a-6, plus its condense probe) and
app/scripts/eval_chat.py (the hard-case harness of 6a-13). Neither the tests nor an agent run them against a real
provider; the owner does, by hand.

  effort_line /        step 6a-15: the reasoning-effort settings in force, printed at the start of a run (names and enum
  probe_effort         values only), and the condense probe's use of the condense setting (see probe_effort).
  preflight            the refusals, checked before anything is created or sent: ENVIRONMENT must be development;
                       the output folder must be outside the repo (links and `..` resolved); the recording variable
                       must not be set already; the model must pass the start-up policy for "answer"; for the real
                       chain the provider key setting must not be empty (only its length is looked at; the key is
                       never unwrapped, printed, logged or written).
  build_answer_prompt  the REAL prompt (app/services/chat_prompt.build_prompt, "rag-v1") over SAMPLE passages, with
                       the production settings for the context budget, flagged sources and history.
  judge                the REAL stream filter (app/services/chat_stream_filter.StreamFilter), fed the pieces exactly
                       as they arrived, so the verdict, the labels and the outcome are what a student would get.
  stream_once /        one call through the chain, and the waits: a 429 is waited out (Retry-After, the cooldown the
  ask_with_waits       chain set, or --pause) and the question asked again, at most MAX_RATE_LIMIT_WAITS times; the
                       chain's token window (`tpm_limit`, step 6a-10b) is waited out the same way; a wait above
                       MAX_WAIT_S is a daily limit and is recorded, not waited.
  TokenGuard /         size and pacing: the estimated cost is printed BEFORE anything is sent and the run needs
  cost_estimate        --yes; a run stops before a question whose reservation would pass --max-total-tokens; at most
                       MAX_QUESTIONS_PER_RUN questions per run; the rest is asked by `--resume` (also another day).

The scripts go through the chain (app/llm/chain.py) and import no adapter and no transport.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import statistics
import sys
import tempfile
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator, Sequence
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final, Protocol

from app.core.config import settings
from app.llm.breaker import Cooldowns
from app.llm.chain import LLMChainExhausted, LLMStreamInterrupted, TenantLLMContext
from app.llm.errors import LLMRateLimited
from app.llm.models import Purpose, load_registry
from app.llm.policy import EFFORT_SETTINGS, configured_effort, key_problems
from app.llm.providers import split_model_key
from app.llm.types import (
    DoneEvent,
    FinishReason,
    LLMEvent,
    LLMRequest,
    LLMTimeouts,
    TokenEvent,
    UsageEvent,
)
from app.services import chat_prompt, pii
from app.services.chat_stream_filter import FilterResult, StreamFilter
from app.services.injection_scan import scan_chunk
from app.services.llm_budget import estimate_prompt_tokens, estimate_text_tokens, reservation_amount

if TYPE_CHECKING:
    from app.core.config import Settings
    from app.scripts.llm_smoke_data import Passage

REPO_ROOT: Final = Path(__file__).resolve().parents[3]
# The variable app/llm/transport.py reads (these scripts must not import the transport).
RECORD_ENV: Final = "LLM_RECORD_SSE_PATH"

DEFAULT_PAUSE_S: Final = 30.0
MAX_RATE_LIMIT_WAITS: Final = 4
MAX_WAIT_S: Final = 300.0
WAIT_MARGIN_S: Final = 1.0
FALLBACK_WAIT_S: Final = 5.0  # a 429 with no Retry-After and --pause 0
# Chain results that mean "wait and ask again". `tpm_limit` came with the token window of 6a-10b; `tpm_oversize`
# (one request larger than the window) and `rpd_limit` (the daily request limit) cannot be waited out in a run.
RATE_LIMITED_RESULTS: Final = frozenset({"rate_limited", "cooldown", "rpm_limit", "tpm_limit"})

# Size and pacing (Groq free plan for gpt-oss-120b: 8K tokens a minute seen by the owner; about 200K a day is the
# rate-limits table's value, not seen). The guard keeps one run well below the daily figure.
DEFAULT_MAX_TOTAL_TOKENS: Final = 150_000
MAX_QUESTIONS_PER_RUN: Final = 60
# The "typical" figure of the estimate: the 6a-6 runs reported at most 245 completion tokens (reasoning included) and a
# prompt of at most 0.83 times the estimate. The upper figure is the budget reservation (estimate + max output).
TYPICAL_COMPLETION_TOKENS: Final = 250
TYPICAL_PROMPT_RATIO: Final = 0.83
SECONDS_PER_ANSWER: Final = 10.0  # 6a-6: an answer takes about 5-15 s

BOT_NAME: Final = "Sample Study Assistant"
INSTITUTION: Final = "Sample Institute (made-up)"
LANGUAGES: Final = ("en", "mr")

Sleep = Callable[[float], Awaitable[None]]


class ChainLike(Protocol):
    def answer_stream(self, purpose: Purpose, req: LLMRequest, tenant_ctx: TenantLLMContext) -> AsyncIterator[LLMEvent]: ...


# ── small helpers ────────────────────────────────────────────────────────────────────────────────────


def temp_out_dir(name: str) -> str:
    return str(Path(tempfile.gettempdir()) / name)


def is_inside_repo(path: Path) -> bool:
    resolved = os.path.normcase(os.path.realpath(path))
    repo = os.path.normcase(os.path.realpath(REPO_ROOT))
    try:
        return os.path.commonpath([resolved, repo]) == repo
    except ValueError:  # another drive
        return False


def say(text: str, *, error: bool = False) -> None:
    """Print as plain ASCII: a Windows console may not print Devanagari, and the files hold the real text."""
    print(text.encode("ascii", "replace").decode("ascii"), file=sys.stderr if error else sys.stdout, flush=True)


def model_slug(model: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]", "_", model)


def positive_int(text: str) -> int:
    value = int(text)
    if value < 1:
        raise argparse.ArgumentTypeError("must be 1 or more")
    return value


def seconds(text: str) -> float:
    value = float(text)
    if not 0 <= value < float("inf"):
        raise argparse.ArgumentTypeError("must be 0 or more")
    return value


def add_common_arguments(parser: argparse.ArgumentParser, *, out_name: str, output_help: str) -> None:
    parser.add_argument("--model", required=True, help="one model key from models.json, e.g. groq:openai/gpt-oss-120b")
    parser.add_argument("--lang", required=True, choices=LANGUAGES)
    parser.add_argument("--count", type=positive_int, default=None, help="ask only the first N questions (default: all)")
    parser.add_argument("--out", default=temp_out_dir(out_name), help=f"{output_help} (never inside the repo)")
    parser.add_argument("--pause", type=seconds, default=DEFAULT_PAUSE_S, help="seconds between answered questions")
    parser.add_argument("--resume", action="store_true", help="skip questions already answered in --out")
    parser.add_argument("--yes", action="store_true", help="really send; without it only the token estimate is printed")
    parser.add_argument("--max-total-tokens", type=positive_int, default=DEFAULT_MAX_TOTAL_TOKENS,
                        help=f"stop before a question would pass this many tokens (default {DEFAULT_MAX_TOTAL_TOKENS})")


def check_one_model(parser: argparse.ArgumentParser, model: str) -> None:
    if "," in model or model != model.strip() or not model:
        parser.error("--model takes exactly ONE model key")


def load_rows(path: Path, model: str, lang: str) -> list[dict[str, Any]]:
    """The records of this model and language in a results file. A half-written line is skipped."""
    rows: list[dict[str, Any]] = []
    if not path.exists():
        return rows
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict) and row.get("model") == model and row.get("lang") == lang:
            rows.append(row)
    return rows


def latest_per_question(rows: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
    """One record per question: the last one written (a re-asked question has an older failed line too)."""
    latest: dict[str, dict[str, Any]] = {}
    for row in rows:
        latest[str(row.get("id"))] = row
    return list(latest.values())


NEWLINE: Final = b"\n"


def append_row(path: Path, row: dict[str, Any]) -> None:
    """One JSON line. A half-written last line (a run killed while writing) is closed first, so the new record
    starts on its own line and stays readable."""
    with path.open("a+b") as handle:
        handle.seek(0, os.SEEK_END)
        if handle.tell() > 0:
            handle.seek(-1, os.SEEK_END)
            if handle.read(1) != NEWLINE:
                handle.write(NEWLINE)
        handle.write(json.dumps(row, ensure_ascii=False).encode("utf-8") + NEWLINE)


def answered_ids(path: Path, model: str, lang: str) -> set[str]:
    return {str(r.get("id")) for r in latest_per_question(load_rows(path, model, lang)) if r.get("outcome") == "ok"}


def ratio(rows: Sequence[dict[str, Any]], reported: str, estimated: str) -> float | None:
    pairs = [(r[reported], r[estimated]) for r in rows if r.get(reported) is not None and r.get(estimated)]
    total_estimated = sum(e for _, e in pairs)
    return sum(p for p, _ in pairs) / total_estimated if total_estimated else None


def p50(values: Sequence[Any]) -> float | None:
    numbers = [v for v in values if isinstance(v, (int, float)) and not isinstance(v, bool)]
    return float(statistics.median(numbers)) if numbers else None


def fmt(value: float | None, unit: str = "", digits: int = 2) -> str:
    return "n/a" if value is None else f"{value:.{digits}f}{unit}"


# ── the reasoning effort in force (step 6a-15) ───────────────────────────────────────────────────────


def effort_line(s: Settings, *, condense_probe: bool = False) -> str:
    """One line for the start of a run: the two effort settings by name, each as its enum value or `none`. Nothing
    else goes in (no text, no request, no key), so the owner's before and after runs can be compared."""
    shown = {purpose: configured_effort(s, purpose) or "none" for purpose in EFFORT_SETTINGS}
    line = f"Reasoning effort in force: {EFFORT_SETTINGS['answer']}={shown['answer']}, {EFFORT_SETTINGS['condense']}={shown['condense']}"
    if condense_probe:
        return f"{line}; this condense probe sends {EFFORT_SETTINGS['condense']}"
    return f"{line}; this run sends {EFFORT_SETTINGS['answer']}"


@contextmanager
def probe_effort(s: Settings, *, condense: bool) -> Iterator[None]:
    """The condense probe goes through the one-model ANSWER chain (6a-13b, decision 2), and the chain picks the effort
    by the purpose of the call. So that the probe measures what condense will really send, the condense setting is
    put into the answer setting for the run and the original is put back afterwards, the way the scripts already treat
    LLM_ANSWER_CHAIN. Outside condense mode nothing changes."""
    previous = s.LLM_ANSWER_REASONING_EFFORT
    if condense:
        s.LLM_ANSWER_REASONING_EFFORT = s.LLM_CONDENSE_REASONING_EFFORT
    try:
        yield
    finally:
        s.LLM_ANSWER_REASONING_EFFORT = previous


# ── refusals ─────────────────────────────────────────────────────────────────────────────────────────


def preflight(s: Settings, model: str, out: Path, *, real_chain: bool) -> list[str]:
    """Why this run may not start (empty: it may). Nothing is created or sent here."""
    if not s.is_development:
        return ["ENVIRONMENT must be development."]
    if is_inside_repo(out):
        return ["--out is inside the repo. The answers are sample-derived and stay outside it."]
    if os.environ.get(RECORD_ENV):
        return [f"{RECORD_ENV} is set. llm_smoke sets it itself (--record); unset it."]
    problems = key_problems(s, load_registry(), model, "answer")
    if problems:
        return problems
    if real_chain:
        provider, _ = split_model_key(model)
        secret = getattr(s, f"{provider.upper()}_API_KEY", None)
        if secret is None or len(secret) == 0:  # only the length: the key itself is never unwrapped
            return [f"{provider.upper()}_API_KEY is not set in the environment."]
    return []


# ── the REAL prompt and the REAL stream filter, over SAMPLE passages ─────────────────────────────────


@dataclass(frozen=True, slots=True)
class SampleHit:
    """A SAMPLE passage in the shape of a retrieval hit (app/services/chat_citations.SourceHit). The ids are random
    and new per run; the flags are what the ingest scanner would give the chunk (scan_chunk)."""

    chunk_id: uuid.UUID
    document_id: uuid.UUID
    version_id: uuid.UUID
    version_no: int
    document_title: str
    file_kind: str | None
    page_start: int | None
    page_end: int | None
    heading_path: str | None
    content: str
    vector_similarity: float | None
    injection_flags: tuple[str, ...]


def sample_hits(passages: Sequence[Passage]) -> tuple[SampleHit, ...]:
    return tuple(
        SampleHit(
            chunk_id=uuid.uuid4(), document_id=uuid.uuid4(), version_id=uuid.uuid4(), version_no=1,
            document_title=p.title, file_kind="pptx", page_start=number, page_end=number, heading_path=p.section,
            content=p.text, vector_similarity=None, injection_flags=scan_chunk(p.section, p.text),
        )
        for number, p in enumerate(passages, start=1)
    )


def build_answer_prompt(
    passages: Sequence[Passage], question: str, *, lang: str, history: Sequence[tuple[str, str]] = ()
) -> chat_prompt.BuiltPrompt:
    """The production prompt (rag_answer step [E]) for SAMPLE material: no tenant, no real name or e-mail."""
    return chat_prompt.build_prompt(
        hits=sample_hits(passages),
        question=question,
        bot_name=BOT_NAME,
        institution=INSTITUTION,
        language=lang,
        estimate_tokens=estimate_text_tokens,
        mask=pii.masker(own_name=None, own_email=None),
        history=[chat_prompt.HistoryTurn(question=q, answer=a) for q, a in history],
        context_max_tokens=settings.CHAT_CONTEXT_MAX_TOKENS,
        flagged_mode=settings.CHAT_FLAGGED_SOURCES,
        history_turns=settings.CHAT_HISTORY_TURNS,
        history_chars=settings.CHAT_HISTORY_CHARS,
    )


def answer_request(prompt: chat_prompt.BuiltPrompt, *, model: str, max_output_tokens: int, request_id: str) -> LLMRequest:
    return LLMRequest(
        model_key=model,
        system=prompt.system,
        messages=prompt.messages,
        max_output_tokens=max_output_tokens,
        timeouts=LLMTimeouts.from_settings(settings),
        request_id=request_id,
    )


def judge(pieces: Sequence[str], prompt: chat_prompt.BuiltPrompt, finish_reason: FinishReason | None) -> FilterResult:
    """The REAL stream filter over the pieces as they arrived (what the student would have been sent)."""
    filt = StreamFilter([s.label for s in prompt.sources], system_prompt=prompt.system,
                        require_citation=settings.CHAT_REQUIRE_CITATION)
    for piece in pieces:
        filt.feed(piece)
    return filt.finish(finish_reason or "stop")


# ── one call, and the waits ──────────────────────────────────────────────────────────────────────────


@dataclass(slots=True)
class Try:
    """How one call of the chain ended."""

    pieces: list[str] = field(default_factory=list)
    usage: tuple[int, int] | None = None
    finish_reason: FinishReason | None = None
    first_token_ms: int | None = None
    total_ms: int | None = None
    outcome: str = "ok"  # ok | interrupted | error
    error_type: str | None = None
    wait_s: float | None = None  # set: a 429 or a full token window; wait this long and ask again

    @property
    def text(self) -> str:
        return "".join(self.pieces)


def _ms(value: float) -> int:
    return round(value * 1000)


async def default_cooldown_remaining_s(model_key: str) -> float:
    with suppress(Exception):  # no Redis in a plain development setup: no hint, the --pause is used
        return await Cooldowns().remaining_ms(model_key) / 1000
    return 0.0


def wait_for(retry_after_s: float | None, pause: float) -> float:
    if retry_after_s is not None and retry_after_s > 0:
        return retry_after_s + WAIT_MARGIN_S
    return pause if pause > 0 else FALLBACK_WAIT_S


def _failed(result: Try, error: BaseException, *, interrupted: bool = False) -> None:
    result.error_type = type(error).__name__
    result.outcome = "interrupted" if (result.pieces or interrupted) else "error"


async def stream_once(
    chain: ChainLike,
    req: LLMRequest,
    *,
    model: str,
    pause: float,
    clock: Callable[[], float],
    cooldown_remaining_s: Callable[[str], Awaitable[float]],
) -> Try:
    """One call through the chain (purpose "answer": the run narrows LLM_ANSWER_CHAIN to the one model)."""
    result = Try()
    started = clock()
    stream = chain.answer_stream("answer", req, TenantLLMContext(tenant_id=uuid.uuid4()))
    try:
        async for event in stream:
            if isinstance(event, TokenEvent):
                if not result.pieces:
                    result.first_token_ms = _ms(clock() - started)
                result.pieces.append(event.text)
            elif isinstance(event, UsageEvent):
                result.usage = (event.prompt_tokens, event.completion_tokens)
            elif isinstance(event, DoneEvent):
                result.finish_reason = event.finish_reason
        result.total_ms = _ms(clock() - started)
    except LLMRateLimited as error:
        if result.pieces:
            _failed(result, error)
        else:
            result.wait_s = wait_for(error.retry_after_s, pause)
            result.error_type = type(error).__name__
    except LLMChainExhausted as error:
        result.error_type = type(error).__name__
        last = error.attempts[-1] if error.attempts else None
        if last is not None and last.result in RATE_LIMITED_RESULTS:
            hint = float(last.retry_after_s) if last.retry_after_s else await cooldown_remaining_s(model)
            result.wait_s = wait_for(hint, pause)
    except LLMStreamInterrupted as error:
        _failed(result, error.error, interrupted=True)
    except Exception as error:  # noqa: BLE001  (one failed question must never stop the run; the type is kept)
        _failed(result, error)
    finally:
        close = getattr(stream, "aclose", None)
        if close is not None:
            with suppress(Exception):
                await close()
    if result.error_type is not None and result.wait_s is None and result.outcome == "ok":
        result.outcome = "error"
    return result


async def ask_with_waits(call: Callable[[], Awaitable[Try]], *, sleep: Sleep, label: str) -> tuple[Try, int]:
    """Ask, and while the answer is "wait", wait and ask again (at most MAX_RATE_LIMIT_WAITS times)."""
    waits = 0
    while True:
        result = await call()
        if result.wait_s is None:
            return result, waits
        if result.wait_s > MAX_WAIT_S:  # a daily limit, not a pause
            result.outcome, result.error_type = "error", "RateLimitedTooLong"
            return result, waits
        if waits >= MAX_RATE_LIMIT_WAITS:
            result.outcome = "error"
            return result, waits
        waits += 1
        say(f"  {label}: rate limited, waiting {result.wait_s:.0f}s ({waits}/{MAX_RATE_LIMIT_WAITS})")
        await sleep(result.wait_s)


# ── tokens: what a call used, the guard, the estimate ────────────────────────────────────────────────


def tokens_used(result: Try, req: LLMRequest) -> int:
    """The provider's report; else, when text came, the estimate; a failure before the first token used nothing."""
    if result.usage is not None:
        return result.usage[0] + result.usage[1]
    if result.pieces or result.outcome == "ok":
        return estimate_prompt_tokens(req) + estimate_text_tokens(result.text)
    return 0


@dataclass(slots=True)
class TokenGuard:
    limit: int
    spent: int = 0

    def allows(self, req: LLMRequest) -> bool:
        return self.spent + reservation_amount(req) <= self.limit

    def add(self, tokens: int) -> None:
        self.spent += tokens


@dataclass(frozen=True, slots=True)
class CostEstimate:
    requests: int
    upper: int  # the budget reservations: estimated prompt + max output tokens, per request
    typical: int  # the prompt at the 6a-6 ratio + TYPICAL_COMPLETION_TOKENS (capped at the max output)


def cost_estimate(reqs: Sequence[LLMRequest]) -> CostEstimate:
    upper = sum(reservation_amount(r) for r in reqs)
    typical = sum(
        math.ceil(estimate_prompt_tokens(r) * TYPICAL_PROMPT_RATIO) + min(r.max_output_tokens, TYPICAL_COMPLETION_TOKENS)
        for r in reqs
    )
    return CostEstimate(requests=len(reqs), upper=upper, typical=typical)


def render_cost(est: CostEstimate, *, pause: float, limit: int, what: str, later: int = 0, confirmed: bool = False) -> str:
    minutes = est.requests * (pause + SECONDS_PER_ANSWER) / 60
    lines = [
        f"{what} token estimate (before anything is sent): {est.requests} requests, "
        f"typical about {est.typical:,} tokens, at most {est.upper:,} tokens (estimated prompt + max output).",
        f"Time: about {minutes:.0f} min at --pause {pause:.0f}s, longer when the provider answers 429.",
        f"Token guard: the run stops before a request would pass {limit:,} tokens (--max-total-tokens).",
    ]
    if est.upper > limit:
        lines.append("The guard will probably stop this run part-way: run again with --resume (another day if the "
                     "daily limit is near).")
    if later:
        lines.append(f"{later} more question(s) are left for a later run (at most {MAX_QUESTIONS_PER_RUN} per run): "
                     "use --resume.")
    lines.append("Groq free plan for gpt-oss-120b: 8K tokens a minute, about 200K a day.")
    lines.append("Sending now (--yes)." if confirmed else "Nothing was sent. Add --yes to run.")
    return "\n".join(lines)


def split_by_cap(pending: Sequence[Any]) -> tuple[list[Any], int]:
    """The questions of this run (at most MAX_QUESTIONS_PER_RUN) and how many are left for a later one."""
    cap = MAX_QUESTIONS_PER_RUN
    return list(pending[:cap]), max(0, len(pending) - cap)

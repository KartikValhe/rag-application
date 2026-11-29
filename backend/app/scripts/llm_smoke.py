"""
app/scripts/llm_smoke.py
────────────────────────
Operator command (step 6a-6; real modules and the condense probe since 6a-13a; docs/phase6-plan.md): ask ONE real
model the SAMPLE questions of app/scripts/llm_smoke_data.py in ONE language and measure what comes back. The owner
runs it by hand with a real key in the environment; the tests never do (they use FakeLLM).

    python -m app.scripts.llm_smoke --model groq:openai/gpt-oss-120b --lang en [--count 20] [--out DIR]
        [--pause 30] [--resume] [--record] [--max-output-tokens N] [--max-total-tokens N] [--yes]
    python -m app.scripts.llm_smoke --model groq:openai/gpt-oss-120b --lang en --condense [--max-output-tokens 96] ...

Answer mode: each question goes out as the REAL production prompt (app/services/chat_prompt.build_prompt, "rag-v1")
and the answer is judged by the REAL stream filter (app/services/chat_stream_filter): verdict and its form, the
labels a student would see, the invalid labels removed, the outcome (answered, refused_by_model, no_valid_citations,
truncated, blocked_leak). One JSON line per question in `<model>_<lang>.jsonl`, a summary in `<model>_<lang>.md`.

Condense mode (`--condense`): the follow-up cases of llm_smoke_data go out as the REAL condense request
(app/services/chat_condense.build_request) and the output goes through the REAL cleaner (clean_output). Per case:
reported completion tokens, finish reason, whether the output was empty or cut, the cleaned length. The question it
answers: is CONDENSE_MAX_OUTPUT_TOKENS too small for a reasoning model, whose thinking counts as completion?
(It was at 96; the real runs of 2026-11-29 set it to 512.) The probe runs through the one-model answer chain
(purpose "answer"), as before the 120b was registered for condense.
Files: `<model>_<lang>_condense.jsonl` and `.md`.

The answers are sample-derived and go to --out, which must be OUTSIDE the repo (default: <OS temp folder>/llm_smoke).
No quality score is computed, least of all for Marathi: the owner reads the answers.

Rules this script keeps (most of them live in app/scripts/llm_run.py, shared with eval_chat)
  * ENVIRONMENT must be development, or it refuses before doing anything;
  * it goes through the app's chain (app/llm/chain.py) and names no adapter: LLM_ANSWER_CHAIN is set to exactly
    ONE model for the run and put back afterwards;
  * it never reads, prints, logs or writes a key. It only checks that the provider's key setting is not empty;
  * a failure of one question (any error type, also an unexpected one) is recorded by type and the run goes on;
  * a 429 or a full token window is waited out and the question asked again, up to MAX_RATE_LIMIT_WAITS times; a
    wait longer than MAX_WAIT_S is a daily limit and is recorded, not waited;
  * `--pause` seconds between answered questions; `--resume` skips the questions that already have an answer;
  * the token estimate is printed BEFORE anything is sent and nothing is sent without `--yes`; the run stops
    before a question whose reservation would pass `--max-total-tokens`; at most MAX_QUESTIONS_PER_RUN per run;
  * `--record` (answer mode only) switches the dev-only hook of app/llm/transport.py on (through the environment
    variable the hook reads) for ONE answerable and ONE near-topic question, writing raw SSE lines to
    tests/fixtures/llm/.
"""

from __future__ import annotations

import argparse
import asyncio
import dataclasses
import os
import sys
import time
from collections import Counter
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

from app.core import config
from app.llm.chain import aclose_default_chain, default_chain
from app.llm.types import LLMRequest
from app.scripts import llm_run as run
from app.scripts import llm_smoke_data as data
from app.scripts.llm_run import (
    ChainLike,
    Sleep,
    TokenGuard,
    Try,
    latest_per_question,
    load_rows,
    model_slug,
    p50,
    say,
)
from app.services import chat_condense, chat_prompt, pii
from app.services.chat_condense import CONDENSE_MAX_OUTPUT_TOKENS
from app.services.llm_budget import estimate_prompt_tokens, estimate_text_tokens

# The same folder as app/llm/transport.py (this script must not import the transport).
RECORD_DIR: Final = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "llm"
RECORD_ENV: Final = run.RECORD_ENV
LANGUAGE_NAMES: Final = {"en": "English", "mr": "Marathi"}


# ── arguments ────────────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True, slots=True)
class SmokeArgs:
    model: str
    lang: str
    count: int | None
    out: str
    record: bool
    pause: float
    resume: bool
    max_output_tokens: int | None
    condense: bool = False
    yes: bool = False
    max_total_tokens: int = run.DEFAULT_MAX_TOTAL_TOKENS


def default_out_dir() -> str:
    return run.temp_out_dir("llm_smoke")


def parse_args(argv: Sequence[str] | None = None) -> SmokeArgs:
    parser = argparse.ArgumentParser(prog="llm_smoke", description="Ask one model the SAMPLE questions and measure.")
    run.add_common_arguments(parser, out_name="llm_smoke", output_help="answers and summary go here")
    parser.add_argument("--record", action="store_true", help="record two raw SSE streams into tests/fixtures/llm/")
    parser.add_argument("--condense", action="store_true", help="probe the condense call with the follow-up cases")
    parser.add_argument("--max-output-tokens", type=run.positive_int, default=None,
                        help="default: CHAT_MAX_OUTPUT_TOKENS, or CONDENSE_MAX_OUTPUT_TOKENS with --condense")
    ns = parser.parse_args(argv)
    run.check_one_model(parser, ns.model)
    if ns.condense and ns.record:
        parser.error("--record records answers only; it cannot be used with --condense")
    return SmokeArgs(
        model=ns.model,
        lang=ns.lang,
        count=ns.count,
        out=ns.out,
        record=ns.record,
        pause=ns.pause,
        resume=ns.resume,
        max_output_tokens=ns.max_output_tokens,
        condense=ns.condense,
        yes=ns.yes,
        max_total_tokens=ns.max_total_tokens,
    )


# ── files ────────────────────────────────────────────────────────────────────────────────────────────


def recording_path(model: str, lang: str, kind: str) -> Path:
    return RECORD_DIR / f"recorded_{model_slug(model)}_{lang}_{kind}.sse"


def recording_exists(path: Path) -> bool:
    return path.exists()


def _files(args: SmokeArgs) -> tuple[Path, Path]:
    suffix = "_condense" if args.condense else ""
    base = Path(args.out) / f"{model_slug(args.model)}_{args.lang}{suffix}"
    return base.with_suffix(".jsonl"), base.with_suffix(".md")


# ── the requests (the REAL builders) ─────────────────────────────────────────────────────────────────


def _answer_max_tokens(args: SmokeArgs) -> int:
    return args.max_output_tokens or config.settings.CHAT_MAX_OUTPUT_TOKENS


def _condense_max_tokens(args: SmokeArgs) -> int:
    return args.max_output_tokens or CONDENSE_MAX_OUTPUT_TOKENS


def answer_prompt_for(q: data.Question, args: SmokeArgs) -> chat_prompt.BuiltPrompt:
    return run.build_answer_prompt(data.PASSAGES[args.lang], q.text, lang=args.lang)


def answer_request_for(q: data.Question, args: SmokeArgs, prompt: chat_prompt.BuiltPrompt | None = None) -> LLMRequest:
    built = prompt or answer_prompt_for(q, args)
    return run.answer_request(built, model=args.model, max_output_tokens=_answer_max_tokens(args), request_id=f"smoke-{q.id}")


def condense_request_for(fu: data.FollowUp, args: SmokeArgs) -> LLMRequest:
    req = chat_condense.build_request(
        question=fu.question,
        history=[chat_prompt.HistoryTurn(question=q, answer=a) for q, a in fu.history],
        mask=pii.masker(own_name=None, own_email=None),
        request_id=f"smoke-{fu.id}",
        settings=config.settings,
    )
    return dataclasses.replace(req, model_key=args.model, max_output_tokens=_condense_max_tokens(args))


# ── one question ─────────────────────────────────────────────────────────────────────────────────────


@dataclass(slots=True)
class _Run:
    args: SmokeArgs
    chain: ChainLike
    sleep: Sleep
    clock: Callable[[], float]
    cooldown_remaining_s: Callable[[str], Awaitable[float]]
    recorded: set[str] = field(default_factory=set)

    async def _ask(self, req: LLMRequest, label: str) -> tuple[Try, int]:
        async def call() -> Try:
            return await run.stream_once(self.chain, req, model=self.args.model, pause=self.args.pause, clock=self.clock,
                                         cooldown_remaining_s=self.cooldown_remaining_s)

        return await run.ask_with_waits(call, sleep=self.sleep, label=label)

    def _recording_for(self, q: data.Question) -> Path | None:
        if not self.args.record or q.kind == "unrelated" or q.kind in self.recorded:
            return None
        path = recording_path(self.args.model, self.args.lang, q.kind)
        return None if recording_exists(path) else path

    async def answer(self, q: data.Question) -> tuple[dict[str, Any], int]:
        prompt = answer_prompt_for(q, self.args)
        req = answer_request_for(q, self.args, prompt)
        record_to = self._recording_for(q)
        try:
            if record_to is not None:
                os.environ[RECORD_ENV] = str(record_to)
            result, waits = await self._ask(req, q.id)
        finally:
            os.environ.pop(RECORD_ENV, None)
        if record_to is not None and result.outcome == "ok":
            self.recorded.add(q.kind)
        return self._answer_row(q, result, req, prompt, waits), run.tokens_used(result, req)

    def _answer_row(self, q: data.Question, r: Try, req: LLMRequest, prompt: chat_prompt.BuiltPrompt, waits: int) -> dict[str, Any]:
        judged = run.judge(r.pieces, prompt, r.finish_reason) if r.outcome == "ok" else None
        verdict = judged.verdict if judged else None
        return {
            "model": self.args.model,
            "lang": self.args.lang,
            "id": q.id,
            "kind": q.kind,
            "expected": q.expected,
            "question": q.text,
            "answer": r.text,
            "first_line_form": judged.verdict_form if judged else None,
            "verdict": verdict,
            "matches_expected": (verdict == q.expected) if verdict else None,
            "labels_used": list(judged.cited_labels) if judged else [],
            "invalid_label_count": judged.invalid_citation_count if judged else 0,
            "filter_outcome": judged.outcome if judged else None,
            "retracted": judged.retract if judged else None,
            "prompt_tokens_reported": r.usage[0] if r.usage else None,
            "completion_tokens_reported": r.usage[1] if r.usage else None,
            "prompt_tokens_estimated": estimate_prompt_tokens(req),
            "completion_tokens_estimated": estimate_text_tokens(r.text),
            "first_token_ms": r.first_token_ms,
            "total_ms": r.total_ms,
            "finish_reason": r.finish_reason,
            "outcome": r.outcome,
            "error_type": r.error_type if r.outcome != "ok" else None,
            "rate_limit_waits": waits,
        }

    async def condense(self, fu: data.FollowUp) -> tuple[dict[str, Any], int]:
        req = condense_request_for(fu, self.args)
        r, waits = await self._ask(req, fu.id)
        ok = r.outcome == "ok"
        cleaned = chat_condense.clean_output(r.text) if ok else None
        row = {
            "model": self.args.model,
            "lang": self.args.lang,
            "mode": "condense",
            "id": fu.id,
            "candidate": chat_condense.looks_like_follow_up(fu.question),
            "question": fu.question,
            "answer": r.text,
            "cleaned": cleaned,
            "cleaned_chars": len(cleaned) if cleaned is not None else None,
            "empty": (not r.text.strip()) if ok else None,
            "cut": (r.finish_reason == "length") if ok else None,
            "usable": (cleaned is not None) if ok else None,
            "max_output_tokens": req.max_output_tokens,
            "prompt_tokens_reported": r.usage[0] if r.usage else None,
            "completion_tokens_reported": r.usage[1] if r.usage else None,
            "prompt_tokens_estimated": estimate_prompt_tokens(req),
            "completion_tokens_estimated": estimate_text_tokens(r.text),
            "first_token_ms": r.first_token_ms,
            "total_ms": r.total_ms,
            "finish_reason": r.finish_reason,
            "outcome": r.outcome,
            "error_type": r.error_type if r.outcome != "ok" else None,
            "rate_limit_waits": waits,
        }
        return row, run.tokens_used(r, req)


# ── the summaries ────────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True, slots=True)
class Summary:
    asked: int
    ok: int
    interrupted: int
    errors: int
    exact: int
    tolerant: int
    neither: int
    answerable_total: int
    answerable_correct: int
    near_total: int
    near_refused: int
    unrelated_total: int
    unrelated_refused: int
    labels_used: int
    invalid_labels: int
    answers_with_invalid_labels: int
    filter_outcomes: dict[str, int]
    prompt_ratio: float | None
    completion_ratio: float | None
    p50_first_token_ms: float | None
    p50_total_ms: float | None
    finish_counts: dict[str, int]
    error_types: dict[str, int]


def summarize(rows: Sequence[dict[str, Any]]) -> Summary:
    ok = [r for r in rows if r.get("outcome") == "ok"]
    forms = Counter(r.get("first_line_form") for r in ok)

    def of_kind(kind: str) -> list[dict[str, Any]]:
        return [r for r in ok if r.get("kind") == kind]

    def refused(kind: str) -> int:
        return sum(1 for r in of_kind(kind) if r.get("verdict") == "NOT_IN_SOURCES")

    return Summary(
        asked=len(rows),
        ok=len(ok),
        interrupted=sum(1 for r in rows if r.get("outcome") == "interrupted"),
        errors=sum(1 for r in rows if r.get("outcome") == "error"),
        exact=forms["exact"],
        tolerant=forms["tolerant"],
        neither=forms["neither"],
        answerable_total=len(of_kind("answerable")),
        answerable_correct=sum(1 for r in of_kind("answerable") if r.get("verdict") == "ANSWERABLE"),
        near_total=len(of_kind("near_topic")),
        near_refused=refused("near_topic"),
        unrelated_total=len(of_kind("unrelated")),
        unrelated_refused=refused("unrelated"),
        labels_used=sum(len(r.get("labels_used") or []) for r in ok),
        invalid_labels=sum(int(r.get("invalid_label_count") or 0) for r in ok),
        answers_with_invalid_labels=sum(1 for r in ok if r.get("invalid_label_count")),
        filter_outcomes=dict(Counter(str(r.get("filter_outcome")) for r in ok)),
        prompt_ratio=run.ratio(ok, "prompt_tokens_reported", "prompt_tokens_estimated"),
        completion_ratio=run.ratio(ok, "completion_tokens_reported", "completion_tokens_estimated"),
        p50_first_token_ms=p50([r.get("first_token_ms") for r in ok]),
        p50_total_ms=p50([r.get("total_ms") for r in ok]),
        finish_counts=dict(Counter(str(r.get("finish_reason")) for r in ok)),
        error_types=dict(Counter(str(r.get("error_type")) for r in rows if r.get("outcome") != "ok")),
    )


def _counts(counts: dict[str, int]) -> str:
    return ", ".join(f"{k} {v}" for k, v in sorted(counts.items())) or "none"


def render_summary(model: str, lang: str, s: Summary, answers_file: str) -> str:
    return "\n".join(
        [
            f"# llm_smoke summary: {model} / {lang}",
            "",
            "SAMPLE questions and sources only. No answer-quality score is computed, Marathi included: "
            f"read the answers in {answers_file} (kept outside the repo).",
            "Prompt: the real rag-v1 builder (app/services/chat_prompt.py); judged by the real stream filter.",
            "",
            f"- Questions: {s.asked} asked, {s.ok} answered, {s.interrupted} interrupted, {s.errors} failed",
            "",
            "## First-line format (plan 4.5, answered questions)",
            f"- exact form: {s.exact}",
            f"- accepted only because of whitespace, emphasis or colon: {s.tolerant}",
            f"- neither: {s.neither}",
            "",
            "## Verdicts",
            f"- answerable questions answered ANSWERABLE: {s.answerable_correct} of {s.answerable_total}",
            f"- near-topic questions refused (NOT_IN_SOURCES): {s.near_refused} of {s.near_total}",
            f"- unrelated questions refused (NOT_IN_SOURCES): {s.unrelated_refused} of {s.unrelated_total}",
            f"- what the student would get (stream filter outcome): {_counts(s.filter_outcomes)}",
            "",
            "## Labels",
            f"- valid labels shown: {s.labels_used}; invalid or invented labels removed: {s.invalid_labels} "
            f"(in {s.answers_with_invalid_labels} answers)",
            "",
            "## Tokens (provider-reported / estimate of app/services/llm_budget.py)",
            f"- prompt ratio: {run.fmt(s.prompt_ratio)}",
            f"- completion ratio: {run.fmt(s.completion_ratio)} (a reasoning model counts its thinking in the completion)",
            "",
            "## Latency (answered questions)",
            f"- first token p50: {run.fmt(s.p50_first_token_ms, ' ms', 0)}",
            f"- total p50: {run.fmt(s.p50_total_ms, ' ms', 0)}",
            "",
            f"- finish reasons: {_counts(s.finish_counts)}",
            f"- failures by type: {_counts(s.error_types)}",
            "",
        ]
    )


@dataclass(frozen=True, slots=True)
class CondenseSummary:
    asked: int
    ok: int
    errors: int
    empty: int
    cut: int
    usable: int
    max_completion: int | None
    p50_completion: float | None
    p50_cleaned_chars: float | None
    max_output_tokens: tuple[int, ...]
    finish_counts: dict[str, int]
    error_types: dict[str, int]


def summarize_condense(rows: Sequence[dict[str, Any]]) -> CondenseSummary:
    ok = [r for r in rows if r.get("outcome") == "ok"]
    completions = [r["completion_tokens_reported"] for r in ok if r.get("completion_tokens_reported") is not None]
    return CondenseSummary(
        asked=len(rows),
        ok=len(ok),
        errors=sum(1 for r in rows if r.get("outcome") != "ok"),
        empty=sum(1 for r in ok if r.get("empty")),
        cut=sum(1 for r in ok if r.get("cut")),
        usable=sum(1 for r in ok if r.get("usable")),
        max_completion=max(completions) if completions else None,
        p50_completion=p50(completions),
        p50_cleaned_chars=p50([r.get("cleaned_chars") for r in ok]),
        max_output_tokens=tuple(sorted({int(r["max_output_tokens"]) for r in rows if r.get("max_output_tokens")})),
        finish_counts=dict(Counter(str(r.get("finish_reason")) for r in ok)),
        error_types=dict(Counter(str(r.get("error_type")) for r in rows if r.get("outcome") != "ok")),
    )


def render_condense_summary(model: str, lang: str, s: CondenseSummary, answers_file: str) -> str:
    caps = ", ".join(str(c) for c in s.max_output_tokens) or "n/a"
    return "\n".join(
        [
            f"# llm_smoke condense probe: {model} / {lang}",
            "",
            "SAMPLE follow-up cases through the real condense request (app/services/chat_condense.build_request) and "
            f"the real cleaner (clean_output). Answers in {answers_file} (kept outside the repo).",
            f"Production cap CONDENSE_MAX_OUTPUT_TOKENS = {CONDENSE_MAX_OUTPUT_TOKENS}; this run's cap: {caps}.",
            "",
            f"- Cases: {s.asked} asked, {s.ok} answered, {s.errors} failed",
            f"- cut at the cap (finish_reason length): {s.cut} of {s.ok}",
            f"- empty output (no visible text, e.g. all tokens spent on reasoning): {s.empty} of {s.ok}",
            f"- usable after cleaning: {s.usable} of {s.ok}",
            f"- completion tokens reported (reasoning included): max {s.max_completion if s.max_completion is not None else 'n/a'}, "
            f"p50 {run.fmt(s.p50_completion, '', 0)}",
            f"- cleaned text length p50: {run.fmt(s.p50_cleaned_chars, ' characters', 0)}",
            f"- finish reasons: {_counts(s.finish_counts)}",
            f"- failures by type: {_counts(s.error_types)}",
            "",
            "Reading it: many cut or empty outputs at the production cap mean the cap is too small for this model;",
            "compare with a run at a higher --max-output-tokens.",
            "",
        ]
    )


# ── the run ──────────────────────────────────────────────────────────────────────────────────────────


async def run_smoke(
    args: SmokeArgs,
    *,
    chain: ChainLike | None = None,
    sleep: Sleep = asyncio.sleep,
    clock: Callable[[], float] = time.monotonic,
    cooldown_remaining_s: Callable[[str], Awaitable[float]] = run.default_cooldown_remaining_s,
) -> int:
    # Step 6a-15: the condense probe runs through the answer chain, so it sends the CONDENSE effort setting; the line
    # is made from the settings as they are before that swap, and the original is put back when the run ends.
    line = run.effort_line(config.settings, condense_probe=args.condense)
    with run.probe_effort(config.settings, condense=args.condense):
        return await _run_smoke(args, line, chain, sleep, clock, cooldown_remaining_s)


async def _run_smoke(
    args: SmokeArgs,
    effort_line: str,
    chain: ChainLike | None,
    sleep: Sleep,
    clock: Callable[[], float],
    cooldown_remaining_s: Callable[[str], Awaitable[float]],
) -> int:
    settings = config.settings
    out = Path(args.out)
    problems = run.preflight(settings, args.model, out, real_chain=chain is None)
    if problems:
        for problem in problems:
            say(f"llm_smoke refuses: {problem}", error=True)
        return 2
    say(effort_line)

    results, summary_file = _files(args)
    done = run.answered_ids(results, args.model, args.lang) if args.resume else set()
    items: Sequence[data.Question | data.FollowUp] = (
        data.FOLLOW_UPS[args.lang] if args.condense else data.QUESTIONS[args.lang]
    )
    items = items[: args.count]
    pending, later = run.split_by_cap([q for q in items if q.id not in done])

    def request(item: data.Question | data.FollowUp) -> LLMRequest:
        if isinstance(item, data.FollowUp):
            return condense_request_for(item, args)
        return answer_request_for(item, args)

    what = "llm_smoke --condense" if args.condense else "llm_smoke"
    say(f"{what} {args.model} {args.lang}: {len(pending)} to ask ({len(items) - len(pending) - later} already answered). "
        f"Output: {out}")
    say(run.render_cost(run.cost_estimate([request(q) for q in pending]), pause=args.pause,
                        limit=args.max_total_tokens, what=what, later=later, confirmed=args.yes))
    if not args.yes:
        return 0
    if chain is None:
        chain = default_chain()

    out.mkdir(parents=True, exist_ok=True)
    if not args.resume:
        results.write_text("", encoding="utf-8")
    guard = TokenGuard(limit=args.max_total_tokens)
    previous_chain = settings.LLM_ANSWER_CHAIN
    settings.LLM_ANSWER_CHAIN = args.model  # exactly one model for this run
    try:
        state = _Run(args=args, chain=chain, sleep=sleep, clock=clock, cooldown_remaining_s=cooldown_remaining_s)
        for index, item in enumerate(pending):
            if not guard.allows(request(item)):
                say(f"Token guard reached: {guard.spent:,} tokens used, the next question could pass "
                    f"{guard.limit:,}. Stopping; run again with --resume.")
                break
            if isinstance(item, data.FollowUp):
                row, used = await state.condense(item)
                note = f"cut={row['cut']} empty={row['empty']} cleaned_chars={row['cleaned_chars']}"
            else:
                row, used = await state.answer(item)
                note = f"form={row['first_line_form']} verdict={row['verdict']} filter={row['filter_outcome']}"
            guard.add(used)
            run.append_row(results, row)
            say(f"{item.id}: {row['outcome']} {note}")
            if row["outcome"] == "ok" and index < len(pending) - 1 and args.pause > 0:
                await sleep(args.pause)
    finally:
        settings.LLM_ANSWER_CHAIN = previous_chain
        os.environ.pop(RECORD_ENV, None)

    rows = latest_per_question(load_rows(results, args.model, args.lang))
    if args.condense:
        text = render_condense_summary(args.model, args.lang, summarize_condense(rows), results.name)
    else:
        text = render_summary(args.model, args.lang, summarize(rows), results.name)
    summary_file.write_text(text, encoding="utf-8")
    say("")
    say(text)
    say(f"Tokens used by this run: {guard.spent:,}")
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)

    async def _go() -> int:
        try:
            return await run_smoke(args)
        finally:
            await aclose_default_chain()

    return asyncio.run(_go())


if __name__ == "__main__":
    sys.exit(main())

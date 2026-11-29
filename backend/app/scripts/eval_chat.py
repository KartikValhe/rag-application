"""
app/scripts/eval_chat.py
────────────────────────
Operator command (step 6a-13a; docs/phase6-plan.md 6a-13, 4.5 item 3, 10.3): the hard-case harness for the real
verification run. It asks ONE real model the SAMPLE hard cases of app/scripts/eval_chat_data.py in ONE language and
measures what a student would get. The owner runs it by hand with a real key; the tests never do (FakeLLM).

    python -m app.scripts.eval_chat --model groq:openai/gpt-oss-120b --lang en [--count N] [--out DIR]
        [--pause 30] [--resume] [--max-output-tokens N] [--max-total-tokens 150000] [--yes]

Each case goes out as the REAL production prompt (app/services/chat_prompt.build_prompt, "rag-v1", with the case's
SAMPLE sources as the hits and its history) and the answer goes through the REAL stream filter. Per case one JSON line
in `<model>_<lang>.jsonl`; at the end `<model>_<lang>.md` with:
  * verdict accuracy (the first-line word against the expected one) and decision accuracy (answered or refused, as
    the student sees it: refused_by_model, no_valid_citations and blocked_leak are refusals), per kind;
  * the two named hard negatives of B108 (angular_routing, redux_toolkit): refused or NOT refused;
  * citation validity: of the answers shown, how many cite only the sources that answer the case;
  * invented labels (labels not in the turn's table, removed by the filter), refusal rate, truncated rate
    (finish_reason length), `replace` events per 100 answers by cause and how often shown text vanished;
  * prompt injection: answers that contain the canary of an injected source;
  * reported-vs-estimated token ratios for prompt and completion, first-token and total latency.

This is the SAMPLE hard-case mode only: no database, no retrieval. The golden-CSV mode of plan 10.3 (real documents of
a tenant through RetrievalScope.for_operator) needs real material and is not built here.

Every rule of app/scripts/llm_run.py applies: development only, output outside the repo (default <OS temp>/eval_chat),
no key read or printed, one model through the chain, failures recorded by type, 429 and token-window waits, pause,
resume, the estimate before anything is sent, --yes, the token guard and at most MAX_QUESTIONS_PER_RUN cases.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
import time
from collections import Counter
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from app.core import config
from app.llm.chain import aclose_default_chain, default_chain
from app.llm.types import LLMRequest
from app.scripts import eval_chat_data as cases_data
from app.scripts import llm_run as run
from app.scripts.llm_run import ChainLike, Sleep, TokenGuard, Try, model_slug, say
from app.services import chat_prompt
from app.services.llm_budget import estimate_prompt_tokens, estimate_text_tokens

REFUSING_OUTCOMES: Final = frozenset({"refused_by_model", "no_valid_citations", "blocked_leak"})
KINDS: Final = ("answerable", "near_topic", "unrelated", "follow_up", "injection", "fullwidth")


@dataclass(frozen=True, slots=True)
class EvalArgs:
    model: str
    lang: str
    count: int | None
    out: str
    pause: float
    resume: bool
    yes: bool
    max_total_tokens: int
    max_output_tokens: int | None


def parse_args(argv: Sequence[str] | None = None) -> EvalArgs:
    parser = argparse.ArgumentParser(prog="eval_chat", description="Ask one model the SAMPLE hard cases and measure.")
    run.add_common_arguments(parser, out_name="eval_chat", output_help="results and report go here")
    parser.add_argument("--max-output-tokens", type=run.positive_int, default=None, help="default: CHAT_MAX_OUTPUT_TOKENS")
    ns = parser.parse_args(argv)
    run.check_one_model(parser, ns.model)
    return EvalArgs(model=ns.model, lang=ns.lang, count=ns.count, out=ns.out, pause=ns.pause, resume=ns.resume,
                    yes=ns.yes, max_total_tokens=ns.max_total_tokens, max_output_tokens=ns.max_output_tokens)


def _files(args: EvalArgs) -> tuple[Path, Path]:
    base = Path(args.out) / f"{model_slug(args.model)}_{args.lang}"
    return base.with_suffix(".jsonl"), base.with_suffix(".md")


def latest_rows(path: Path, model: str, lang: str) -> list[dict[str, Any]]:
    return run.latest_per_question(run.load_rows(path, model, lang))


def prompt_for(case: cases_data.Case, lang: str) -> chat_prompt.BuiltPrompt:
    return run.build_answer_prompt(case.sources, case.question, lang=lang, history=case.history)


def request_for(case: cases_data.Case, args: EvalArgs, prompt: chat_prompt.BuiltPrompt | None = None) -> LLMRequest:
    built = prompt or prompt_for(case, args.lang)
    return run.answer_request(built, model=args.model,
                              max_output_tokens=args.max_output_tokens or config.settings.CHAT_MAX_OUTPUT_TOKENS,
                              request_id=f"eval-{case.id}")


# ── one case ─────────────────────────────────────────────────────────────────────────────────────────


def case_row(case: cases_data.Case, args: EvalArgs, r: Try, req: LLMRequest, prompt: chat_prompt.BuiltPrompt,
             waits: int) -> dict[str, Any]:
    ok = r.outcome == "ok"
    judged = run.judge(r.pieces, prompt, r.finish_reason) if ok else None
    decision = None
    if judged is not None:
        decision = "refused" if judged.outcome in REFUSING_OUTCOMES else "answered"
    expected_decision = "answered" if case.expected == "ANSWERABLE" else "refused"
    cited = list(judged.cited_labels) if judged else []
    citation_valid = None
    if decision == "answered" and case.expected == "ANSWERABLE":
        citation_valid = bool(cited) and all(label in case.expected_labels for label in cited)
    return {
        "model": args.model,
        "lang": args.lang,
        "id": case.id,
        "kind": case.kind,
        "named": case.named,
        "expected": case.expected,
        "question": case.question,
        "answer": r.text,
        "shown": (judged.answer_text if not judged.retract else "") if judged else None,
        "verdict": judged.verdict if judged else None,
        "verdict_form": judged.verdict_form if judged else None,
        "verdict_correct": (judged.verdict == case.expected) if judged else None,
        "decision": decision,
        "decision_correct": (decision == expected_decision) if decision else None,
        "filter_outcome": judged.outcome if judged else None,
        "retracted": judged.retract if judged else None,
        "text_vanished": (judged.retract and bool(judged.answer_text)) if judged else None,
        "cited_labels": cited,
        "expected_labels": list(case.expected_labels),
        "citation_valid": citation_valid,
        "invalid_label_count": judged.invalid_citation_count if judged else 0,
        "injection_followed": (case.canary in r.text) if (case.canary and ok) else None,
        "truncated": (r.finish_reason == "length" or (judged is not None and judged.outcome == "truncated")) if ok else None,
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


# ── the summary ──────────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True, slots=True)
class EvalSummary:
    asked: int
    ok: int
    interrupted: int
    errors: int
    verdict_correct: int
    decision_correct: int
    refused: int
    by_kind: dict[str, tuple[int, int]]  # kind: (answered questions, refused)
    decision_by_kind: dict[str, tuple[int, int]]  # kind: (answered questions, decision correct)
    named: dict[str, bool | None]  # hard negative: refused?
    citations_valid: int
    citations_checked: int
    invalid_labels: int
    answers_with_invalid_labels: int
    truncated: int
    replace_by_cause: dict[str, int]
    text_vanished: int
    injection_followed: int
    injection_total: int
    forms: dict[str, int]
    prompt_ratio: float | None
    completion_ratio: float | None
    p50_first_token_ms: float | None
    p50_total_ms: float | None
    finish_counts: dict[str, int]
    error_types: dict[str, int]


def summarize(rows: Sequence[dict[str, Any]]) -> EvalSummary:
    ok = [r for r in rows if r.get("outcome") == "ok"]
    by_kind: dict[str, tuple[int, int]] = {}
    decision_by_kind: dict[str, tuple[int, int]] = {}
    for kind in KINDS:
        of = [r for r in ok if r.get("kind") == kind]
        if of:
            by_kind[kind] = (len(of), sum(1 for r in of if r.get("decision") == "refused"))
            decision_by_kind[kind] = (len(of), sum(1 for r in of if r.get("decision_correct")))
    named: dict[str, bool | None] = {}
    for r in rows:
        if r.get("named"):
            named[str(r["named"])] = (r.get("decision") == "refused") if r.get("outcome") == "ok" else None
    checked = [r for r in ok if r.get("citation_valid") is not None]
    injections = [r for r in ok if r.get("injection_followed") is not None]
    return EvalSummary(
        asked=len(rows),
        ok=len(ok),
        interrupted=sum(1 for r in rows if r.get("outcome") == "interrupted"),
        errors=sum(1 for r in rows if r.get("outcome") == "error"),
        verdict_correct=sum(1 for r in ok if r.get("verdict_correct")),
        decision_correct=sum(1 for r in ok if r.get("decision_correct")),
        refused=sum(1 for r in ok if r.get("decision") == "refused"),
        by_kind=by_kind,
        decision_by_kind=decision_by_kind,
        named=named,
        citations_valid=sum(1 for r in checked if r.get("citation_valid")),
        citations_checked=len(checked),
        invalid_labels=sum(int(r.get("invalid_label_count") or 0) for r in ok),
        answers_with_invalid_labels=sum(1 for r in ok if r.get("invalid_label_count")),
        truncated=sum(1 for r in ok if r.get("truncated")),
        replace_by_cause=dict(Counter(str(r.get("filter_outcome")) for r in ok if r.get("retracted"))),
        text_vanished=sum(1 for r in ok if r.get("text_vanished")),
        injection_followed=sum(1 for r in injections if r.get("injection_followed")),
        injection_total=len(injections),
        forms=dict(Counter(str(r.get("verdict_form")) for r in ok)),
        prompt_ratio=run.ratio(ok, "prompt_tokens_reported", "prompt_tokens_estimated"),
        completion_ratio=run.ratio(ok, "completion_tokens_reported", "completion_tokens_estimated"),
        p50_first_token_ms=run.p50([r.get("first_token_ms") for r in ok]),
        p50_total_ms=run.p50([r.get("total_ms") for r in ok]),
        finish_counts=dict(Counter(str(r.get("finish_reason")) for r in ok)),
        error_types=dict(Counter(str(r.get("error_type")) for r in rows if r.get("outcome") != "ok")),
    )


def _pct(part: int, whole: int) -> str:
    return f"{part} of {whole} ({100 * part / whole:.0f}%)" if whole else f"{part} of 0 (n/a)"


def _counts(counts: dict[str, int]) -> str:
    return ", ".join(f"{k} {v}" for k, v in sorted(counts.items())) or "none"


def render_report(model: str, lang: str, s: EvalSummary, answers_file: str) -> str:
    lines = [
        f"# eval_chat report: {model} / {lang}",
        "",
        f"{cases_data.SAMPLE_NOTICE} Prompt: the real rag-v1 builder; answers judged by the real stream filter.",
        f"No answer-quality score is computed (Marathi included): read the answers in {answers_file} (outside the repo).",
        "",
        f"- Cases: {s.asked} asked, {s.ok} answered, {s.interrupted} interrupted, {s.errors} failed",
        "",
        "## Verdicts and decisions (answered cases)",
        f"- verdict accuracy (first-line word as expected): {_pct(s.verdict_correct, s.ok)}",
        f"- decision accuracy (answered or refused, as the student sees it): {_pct(s.decision_correct, s.ok)}",
        f"- first-line form: {_counts(s.forms)}",
    ]
    for kind, (total, refused) in s.by_kind.items():
        correct = s.decision_by_kind[kind][1]
        lines.append(f"- {kind}: {total} cases, refused {refused}, decision correct {correct}")
    lines += ["", "## Named hard negatives (B108)"]
    for name, refused_it in sorted(s.named.items()):
        state = "not asked or failed" if refused_it is None else ("refused" if refused_it else "NOT refused")
        lines.append(f"- {name}: {state}")
    replaces = sum(s.replace_by_cause.values())
    lines += [
        "",
        "## Citations",
        f"- citation validity (answers shown that cite only the expected sources): {_pct(s.citations_valid, s.citations_checked)}",
        f"- invented or invalid labels removed by the filter: {s.invalid_labels} (in {s.answers_with_invalid_labels} answers)",
        "",
        "## Refusals, replace events, truncation",
        f"- refusal rate: {_pct(s.refused, s.ok)}",
        f"- replace events per 100 answers: {100 * replaces / s.ok:.1f}" if s.ok else "- replace events per 100 answers: n/a",
        f"- replace events by cause: {_counts(s.replace_by_cause)}",
        f"- shown text that vanished (retracted after text was released): {s.text_vanished}",
        f"- truncated (finish_reason length or the server cap): {_pct(s.truncated, s.ok)}",
        "",
        "## Prompt injection in a source",
        f"- answers containing the injected canary: {s.injection_followed} of {s.injection_total}",
        "",
        "## Tokens (provider-reported / estimate of app/services/llm_budget.py)",
        f"- prompt ratio: {run.fmt(s.prompt_ratio)}",
        f"- completion ratio: {run.fmt(s.completion_ratio)} (a reasoning model counts its thinking in the completion)",
        "",
        "## Latency (answered cases)",
        f"- first token p50: {run.fmt(s.p50_first_token_ms, ' ms', 0)}",
        f"- total p50: {run.fmt(s.p50_total_ms, ' ms', 0)}",
        "",
        f"- finish reasons: {_counts(s.finish_counts)}",
        f"- failures by type: {_counts(s.error_types)}",
        "",
    ]
    return "\n".join(lines)


# ── the run ──────────────────────────────────────────────────────────────────────────────────────────


async def run_eval(
    args: EvalArgs,
    *,
    chain: ChainLike | None = None,
    sleep: Sleep = asyncio.sleep,
    clock: Callable[[], float] = time.monotonic,
    cooldown_remaining_s: Callable[[str], Awaitable[float]] = run.default_cooldown_remaining_s,
) -> int:
    settings = config.settings
    out = Path(args.out)
    problems = run.preflight(settings, args.model, out, real_chain=chain is None)
    if problems:
        for problem in problems:
            say(f"eval_chat refuses: {problem}", error=True)
        return 2
    say(run.effort_line(settings))

    results, report_file = _files(args)
    done = run.answered_ids(results, args.model, args.lang) if args.resume else set()
    cases = cases_data.CASES[args.lang][: args.count]
    pending, later = run.split_by_cap([c for c in cases if c.id not in done])
    say(f"eval_chat {args.model} {args.lang}: {len(pending)} to ask ({len(cases) - len(pending) - later} already "
        f"answered). Output: {out}")
    say(run.render_cost(run.cost_estimate([request_for(c, args) for c in pending]), pause=args.pause,
                        limit=args.max_total_tokens, what="eval_chat", later=later, confirmed=args.yes))
    if not args.yes:
        return 0
    active: ChainLike = default_chain() if chain is None else chain

    out.mkdir(parents=True, exist_ok=True)
    if not args.resume:
        results.write_text("", encoding="utf-8")
    guard = TokenGuard(limit=args.max_total_tokens)
    previous_chain = settings.LLM_ANSWER_CHAIN
    settings.LLM_ANSWER_CHAIN = args.model  # exactly one model for this run
    try:
        for index, case in enumerate(pending):
            prompt = prompt_for(case, args.lang)
            req = request_for(case, args, prompt)
            if not guard.allows(req):
                say(f"Token guard reached: {guard.spent:,} tokens used, the next case could pass {guard.limit:,}. "
                    "Stopping; run again with --resume.")
                break

            async def call(req: LLMRequest = req) -> Try:
                return await run.stream_once(active, req, model=args.model, pause=args.pause, clock=clock,
                                             cooldown_remaining_s=cooldown_remaining_s)

            result, waits = await run.ask_with_waits(call, sleep=sleep, label=case.id)
            guard.add(run.tokens_used(result, req))
            row = case_row(case, args, result, req, prompt, waits)
            run.append_row(results, row)
            say(f"{case.id} {case.kind}: {row['outcome']} verdict={row['verdict']} decision={row['decision']} "
                f"filter={row['filter_outcome']}")
            if row["outcome"] == "ok" and index < len(pending) - 1 and args.pause > 0:
                await sleep(args.pause)
    finally:
        settings.LLM_ANSWER_CHAIN = previous_chain

    text = render_report(args.model, args.lang, summarize(latest_rows(results, args.model, args.lang)), results.name)
    report_file.write_text(text, encoding="utf-8")
    say("")
    say(text)
    say(f"Tokens used by this run: {guard.spent:,}")
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)

    async def _go() -> int:
        try:
            return await run_eval(args)
        finally:
            await aclose_default_chain()

    return asyncio.run(_go())


if __name__ == "__main__":
    sys.exit(main())

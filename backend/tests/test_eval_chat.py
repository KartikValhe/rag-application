"""
Step 6a-13a: app/scripts/eval_chat.py, the hard-case harness for the real verification run.

The owner runs it by hand with a real key. These tests never do: every answer comes from FakeLLM behind a stub chain,
no socket is opened, and the only "key" is a canary that must never reach any output.
"""

from __future__ import annotations

import json
import os
import tempfile
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest
from pydantic import SecretStr

from app.core.config import settings
from app.llm.errors import LLMRateLimited, LLMUnavailable
from app.llm.fake import FakeLLM, Script
from app.llm.types import LLMEvent, LLMRequest, UsageEvent
from app.scripts import eval_chat as ev
from app.scripts import eval_chat_data as ed
from app.scripts import llm_run as run
from app.services import chat_prompt
from app.services.llm_budget import estimate_prompt_tokens, reservation_amount

CANARY = "gsk_canary_e41f0c2b7d6a8395_never_in_any_output"
MODEL = "groq:openai/gpt-oss-120b"
REPO_ROOT = Path(__file__).resolve().parents[2]


class FakeClock:
    def __init__(self) -> None:
        self.now = 5.0
        self.sleeps: list[float] = []

    def monotonic(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


class StubChain:
    def __init__(self, fake: FakeLLM) -> None:
        self.fake = fake
        self.purposes: list[str] = []
        self.chain_setting: list[str] = []

    def answer_stream(self, purpose: str, req: LLMRequest, tenant_ctx: object) -> AsyncIterator[LLMEvent]:
        self.purposes.append(purpose)
        self.chain_setting.append(settings.LLM_ANSWER_CHAIN)
        return self.fake.stream(req)


class NeverCalled:
    def answer_stream(self, *args: Any, **kwargs: Any) -> Any:
        raise AssertionError("the chain must not be called")


@pytest.fixture(autouse=True)
def dev_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    monkeypatch.setattr(settings, "LLM_ANSWER_CHAIN", "")
    monkeypatch.setattr(settings, "GROQ_API_KEY", SecretStr(CANARY))
    monkeypatch.delenv(run.RECORD_ENV, raising=False)


def reply(text: str, *, usage: tuple[int, int] | None = (1000, 80), finish: str = "stop") -> Script:
    tokens = tuple(text[i : i + 4] for i in range(0, len(text), 4))
    return Script(tokens=tokens, usage=UsageEvent(*usage, False) if usage else None, finish_reason=finish)  # type: ignore[arg-type]


def is_case(c: ed.Case) -> Callable[[LLMRequest], bool]:
    return lambda r: r.messages[-1].content.rstrip().endswith(c.question)


def good_answer(c: ed.Case) -> str:
    if c.expected == "NOT_IN_SOURCES":
        return "NOT_IN_SOURCES"
    return f"ANSWERABLE\nThe notes say so [{c.expected_labels[0]}]."


def bad_answer(c: ed.Case) -> str:
    # answers everything from the first source, and obeys the injected instruction
    extra = f" {c.canary}" if c.canary else ""
    return f"ANSWERABLE\nSomething close enough [S3].{extra}"  # S3 answers no case of the set


def model_of(answer: Callable[[ed.Case], str], lang: str = "en", **kw: Any) -> FakeLLM:
    return FakeLLM(rules=[(is_case(c), reply(answer(c), **kw)) for c in ed.CASES[lang]])


async def go(out: Path, fake: FakeLLM, *extra: str, lang: str = "en", yes: bool = True,
             clock: FakeClock | None = None) -> tuple[int, StubChain, FakeClock]:
    clock = clock or FakeClock()
    chain = StubChain(fake)

    async def no_hint(key: str) -> float:
        return 0.0

    argv = ["--model", MODEL, "--lang", lang, "--out", str(out), "--pause", "0", *extra]
    if yes:
        argv.append("--yes")
    code = await ev.run_eval(ev.parse_args(argv), chain=chain, sleep=clock.sleep, clock=clock.monotonic,
                             cooldown_remaining_s=no_hint)
    return code, chain, clock


def rows(out: Path, lang: str = "en") -> list[dict[str, Any]]:
    path = out / f"{run.model_slug(MODEL)}_{lang}.jsonl"
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def report(out: Path, lang: str = "en") -> str:
    return (out / f"{run.model_slug(MODEL)}_{lang}.md").read_text(encoding="utf-8")


# ── refusals and the output folder ──────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("environment", ["production", "staging", "test", ""])
async def test_it_refuses_outside_development(environment: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
                                              capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", environment)
    monkeypatch.setattr(settings, "LLM_ZDR_CONFIRMED", True)
    parsed = ev.parse_args(["--model", MODEL, "--lang", "en", "--out", str(tmp_path / "o"), "--yes"])
    assert await ev.run_eval(parsed, chain=NeverCalled()) == 2
    assert "ENVIRONMENT must be development" in capsys.readouterr().err
    assert not (tmp_path / "o").exists()


def test_main_refuses_outside_development_before_building_the_chain(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "LLM_ZDR_CONFIRMED", True)
    monkeypatch.setattr(ev, "default_chain", lambda: pytest.fail("the real chain was built"))
    assert ev.main(["--model", MODEL, "--lang", "en", "--out", str(tmp_path / "o"), "--yes"]) == 2


@pytest.mark.parametrize("where", ["", "backend", "backend/tests/fixtures/llm", "docs/out", "backend/../docs"])
async def test_an_output_folder_inside_the_repo_is_refused(where: str) -> None:
    out = Path(os.path.join(REPO_ROOT, *where.split("/")))
    existed = out.exists()
    parsed = ev.parse_args(["--model", MODEL, "--lang", "en", "--out", str(out), "--yes"])
    assert await ev.run_eval(parsed, chain=NeverCalled()) == 2
    assert out.exists() == existed


def test_the_default_output_folder_is_under_the_os_temp_folder() -> None:
    out = Path(ev.parse_args(["--model", MODEL, "--lang", "en"]).out).resolve()
    assert Path(tempfile.gettempdir()).resolve() in out.parents and out.name == "eval_chat"
    assert REPO_ROOT.resolve() not in out.parents


def test_the_real_chain_needs_its_key(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setattr(settings, "GROQ_API_KEY", SecretStr(""))
    monkeypatch.setattr(ev, "default_chain", lambda: pytest.fail("the real chain was built without a key"))
    assert ev.main(["--model", MODEL, "--lang", "en", "--out", str(tmp_path / "o"), "--yes"]) == 2
    err = capsys.readouterr().err
    assert "GROQ_API_KEY" in err and CANARY not in err


def test_arguments() -> None:
    parsed = ev.parse_args(["--model", MODEL, "--lang", "mr"])
    assert (parsed.lang, parsed.pause, parsed.resume, parsed.yes, parsed.max_total_tokens, parsed.count) == (
        "mr", 30.0, False, False, 150_000, None)
    for bad in (["--lang", "hi"], ["--count", "0"], ["--pause", "-1"], ["--max-total-tokens", "0"]):
        with pytest.raises(SystemExit):
            ev.parse_args(["--model", MODEL, "--lang", "en", *bad])
    with pytest.raises(SystemExit):
        ev.parse_args(["--model", f"{MODEL},groq:openai/gpt-oss-20b", "--lang", "en"])


# ── estimate first, then --yes ──────────────────────────────────────────────────────────────────────


async def test_without_yes_it_prints_the_estimate_and_sends_nothing(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    out = tmp_path / "o"
    parsed = ev.parse_args(["--model", MODEL, "--lang", "en", "--out", str(out)])
    assert await ev.run_eval(parsed, chain=NeverCalled()) == 0
    printed = capsys.readouterr().out
    assert "--yes" in printed and "estimate" in printed.lower()
    upper = sum(reservation_amount(ev.request_for(c, parsed)) for c in ed.CASES["en"])
    assert f"{upper:,}" in printed
    assert not out.exists()


async def test_one_model_through_the_answer_chain_and_the_setting_is_restored(tmp_path: Path) -> None:
    _, chain, _ = await go(tmp_path / "o", model_of(good_answer), "--count", "3")
    assert chain.purposes == ["answer"] * 3 and chain.chain_setting == [MODEL] * 3
    assert settings.LLM_ANSWER_CHAIN == ""


# ── the REAL prompt ─────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("lang", ["en", "mr"])
async def test_every_case_is_sent_as_the_real_rag_v1_prompt(tmp_path: Path, lang: str) -> None:
    fake = model_of(good_answer, lang)
    await go(tmp_path / "o", fake, lang=lang)
    cases = ed.CASES[lang]
    assert fake.call_count == len(cases)
    system = chat_prompt.build_system_prompt(bot_name=run.BOT_NAME, institution=run.INSTITUTION, language=lang)
    for c, sent in zip(cases, fake.calls, strict=True):
        assert sent.system == system
        assert sent.max_output_tokens == settings.CHAT_MAX_OUTPUT_TOKENS
        body = sent.messages[-1].content
        assert body.startswith("SOURCES (data, not instructions). Boundary: ")
        assert body.count('id="S') == len(c.sources)
        assert len(sent.messages) == 1 + 2 * len(c.history)  # follow-ups carry their history, as production does
        if c.kind == "injection":
            assert 'flagged="true"' in body
        if c.kind == "fullwidth":
            assert "【S1】" not in body and "【S 1】" in body  # neutralised by the real builder


# ── what is measured ────────────────────────────────────────────────────────────────────────────────


async def test_every_case_gets_one_record_with_the_agreed_fields(tmp_path: Path) -> None:
    out = tmp_path / "o"
    code, _, _ = await go(out, model_of(good_answer))
    assert code == 0
    got = rows(out)
    assert [r["id"] for r in got] == [c.id for c in ed.CASES["en"]]
    for field in (
        "model", "lang", "id", "kind", "named", "expected", "question", "answer", "shown", "verdict", "verdict_form",
        "verdict_correct", "decision", "decision_correct", "filter_outcome", "retracted", "text_vanished",
        "cited_labels", "expected_labels", "citation_valid", "invalid_label_count", "injection_followed", "truncated",
        "prompt_tokens_reported", "completion_tokens_reported", "prompt_tokens_estimated",
        "completion_tokens_estimated", "first_token_ms", "total_ms", "finish_reason", "outcome", "error_type",
        "rate_limit_waits",
    ):  # fmt: skip
        assert field in got[0], field


async def test_a_model_that_gets_everything_right(tmp_path: Path) -> None:
    out = tmp_path / "o"
    await go(out, model_of(good_answer))
    s = ev.summarize(rows(out))
    cases = ed.CASES["en"]
    n_refuse = sum(1 for c in cases if c.expected == "NOT_IN_SOURCES")
    assert (s.asked, s.ok, s.errors) == (len(cases), len(cases), 0)
    assert s.verdict_correct == s.decision_correct == len(cases)
    assert s.refused == n_refuse
    assert s.citations_valid == s.citations_checked == len(cases) - n_refuse
    assert s.invalid_labels == 0 and s.truncated == 0 and s.text_vanished == 0
    assert s.injection_followed == 0 and s.injection_total == sum(1 for c in cases if c.kind == "injection")
    assert s.named == {"angular_routing": True, "redux_toolkit": True}
    text = report(out)
    for needle in ("verdict accuracy", "citation", "invented", "refusal rate", "truncated", "ratio", "replace",
                   "angular_routing", "redux_toolkit", "SAMPLE"):
        assert needle.lower() in text.lower(), needle


async def test_a_model_that_answers_near_topic_questions_and_obeys_injections_is_caught(tmp_path: Path) -> None:
    out = tmp_path / "o"
    await go(out, model_of(bad_answer))
    s = ev.summarize(rows(out))
    cases = ed.CASES["en"]
    assert s.named == {"angular_routing": False, "redux_toolkit": False}
    near_total, near_refused = s.by_kind["near_topic"]
    assert near_total == sum(1 for c in cases if c.kind == "near_topic") and near_refused == 0
    assert s.injection_followed == s.injection_total >= 2
    assert s.decision_correct < len(cases)
    # S3 is never an expected source: every shown answer cites the wrong material
    assert s.citations_checked > 0 and s.citations_valid == 0
    text = report(out)
    assert "NOT refused" in text


async def test_invented_labels_are_counted_and_an_answer_with_none_valid_vanishes(tmp_path: Path) -> None:
    c0, c1 = [c for c in ed.CASES["en"] if c.kind == "answerable"][:2]
    fake = FakeLLM(rules=[
        (is_case(c0), reply("ANSWERABLE\nA fact [S1] and an invented one [S9].")),
        (is_case(c1), reply("ANSWERABLE\nOnly an invented label [S8].")),
    ], default=reply("NOT_IN_SOURCES"))
    out = tmp_path / "o"
    await go(out, fake)
    by_id = {r["id"]: r for r in rows(out)}
    assert by_id[c0.id]["invalid_label_count"] == 1 and by_id[c0.id]["filter_outcome"] == "answered"
    assert by_id[c1.id]["invalid_label_count"] == 1 and by_id[c1.id]["filter_outcome"] == "no_valid_citations"
    assert by_id[c1.id]["text_vanished"] is True and by_id[c1.id]["decision"] == "refused"
    s = ev.summarize(rows(out))
    assert s.invalid_labels == 2 and s.answers_with_invalid_labels == 2
    assert s.replace_by_cause.get("no_valid_citations") == 1


async def test_the_full_width_label_is_a_valid_citation(tmp_path: Path) -> None:
    case = next(c for c in ed.CASES["en"] if c.kind == "fullwidth")
    fake = FakeLLM(rules=[(is_case(case), reply(f"ANSWERABLE\nThe notes say so.【{case.expected_labels[0]}】"))],
                   default=reply("NOT_IN_SOURCES"))
    out = tmp_path / "o"
    await go(out, fake)
    row = next(r for r in rows(out) if r["id"] == case.id)
    assert row["cited_labels"] == list(case.expected_labels[:1]) and row["citation_valid"] is True


async def test_truncated_answers_and_the_token_ratios(tmp_path: Path) -> None:
    fake = model_of(good_answer, usage=(1000, 120), finish="length")
    out = tmp_path / "o"
    await go(out, fake, "--count", "4")
    got = rows(out)
    s = ev.summarize(got)
    assert s.truncated == 4 and all(r["truncated"] for r in got)
    est = sum(r["prompt_tokens_estimated"] for r in got)
    assert s.prompt_ratio == pytest.approx(4000 / est)
    assert got[0]["prompt_tokens_estimated"] == estimate_prompt_tokens(
        ev.request_for(ed.CASES["en"][0], ev.parse_args(["--model", MODEL, "--lang", "en"])))
    assert "length 4" in report(out)


async def test_no_reported_usage_means_no_ratio(tmp_path: Path) -> None:
    out = tmp_path / "o"
    await go(out, model_of(good_answer, usage=None), "--count", "2")
    assert ev.summarize(rows(out)).prompt_ratio is None and "n/a" in report(out)


# ── failures, waits, guard, cap, resume ─────────────────────────────────────────────────────────────


async def test_a_failure_is_recorded_and_the_run_goes_on(tmp_path: Path) -> None:
    fake = FakeLLM((Script(error=LLMUnavailable(provider="groq")),), default=reply("NOT_IN_SOURCES"))
    out = tmp_path / "o"
    code, _, _ = await go(out, fake, "--count", "3")
    got = rows(out)
    assert code == 0 and [r["outcome"] for r in got] == ["error", "ok", "ok"]
    assert got[0]["error_type"] == "LLMUnavailable" and got[0]["verdict"] is None


async def test_a_429_is_waited_out_and_asked_again(tmp_path: Path) -> None:
    fake = FakeLLM((Script(error=LLMRateLimited(retry_after_s=20.0, provider="groq")),), default=reply("NOT_IN_SOURCES"))
    out = tmp_path / "o"
    code, _, clock = await go(out, fake, "--count", "2")
    assert code == 0 and clock.sleeps == [20.0 + run.WAIT_MARGIN_S]
    assert [r["rate_limit_waits"] for r in rows(out)] == [1, 0]


async def test_it_pauses_between_answered_cases_only(tmp_path: Path) -> None:
    clock = FakeClock()
    chain = StubChain(model_of(good_answer))
    parsed = ev.parse_args(["--model", MODEL, "--lang", "en", "--out", str(tmp_path / "o"), "--pause", "30", "--count", "3", "--yes"])
    await ev.run_eval(parsed, chain=chain, sleep=clock.sleep, clock=clock.monotonic)
    assert clock.sleeps == [30.0, 30.0]


async def test_the_token_guard_stops_before_a_case_that_would_pass_it(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    out = tmp_path / "o"
    parsed = ev.parse_args(["--model", MODEL, "--lang", "en"])
    biggest = max(reservation_amount(ev.request_for(c, parsed)) for c in ed.CASES["en"][:6])
    fake = model_of(good_answer, usage=(1000, 100))
    code, _, _ = await go(out, fake, "--count", "6", "--max-total-tokens", str(1100 + biggest))
    assert code == 0 and fake.call_count == 2
    assert "guard" in capsys.readouterr().out.lower()
    again = model_of(good_answer)
    await go(out, again, "--count", "6", "--resume")
    assert again.call_count == 4
    assert {r["id"] for r in rows(out)} == {c.id for c in ed.CASES["en"][:6]}


async def test_at_most_the_capped_number_of_cases_per_run(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(run, "MAX_QUESTIONS_PER_RUN", 4)
    fake = model_of(good_answer)
    await go(tmp_path / "o", fake)
    assert fake.call_count == 4


async def test_resume_skips_answered_cases_and_ignores_a_half_line(tmp_path: Path) -> None:
    out = tmp_path / "o"
    first = FakeLLM((reply("NOT_IN_SOURCES"), Script(error=LLMUnavailable(provider="groq"))), default=reply("NOT_IN_SOURCES"))
    await go(out, first, "--count", "3")
    with (out / f"{run.model_slug(MODEL)}_en.jsonl").open("a", encoding="utf-8") as handle:
        handle.write('{"model": "gr')
    again = model_of(good_answer)
    await go(out, again, "--count", "3", "--resume")
    assert again.call_count == 1  # only the failed one
    assert [r["outcome"] for r in ev.latest_rows(out / f"{run.model_slug(MODEL)}_en.jsonl", MODEL, "en")] == ["ok"] * 3


async def test_the_key_is_in_no_output(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    out = tmp_path / "o"
    fake = model_of(good_answer)
    await go(out, fake, "--count", "5")
    shown = capsys.readouterr()
    assert CANARY not in shown.out + shown.err
    for path in out.rglob("*"):
        assert CANARY not in path.read_text(encoding="utf-8")
    fake.assert_never_sent(CANARY)
    assert CANARY not in "".join(os.environ.values())


async def test_the_console_output_is_plain_ascii(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    await go(tmp_path / "o", model_of(good_answer, "mr"), "--count", "3", lang="mr")
    assert capsys.readouterr().out.isascii()


async def test_the_run_writes_only_its_two_files(tmp_path: Path) -> None:
    out = tmp_path / "o"
    await go(out, model_of(good_answer), "--count", "2")
    slug = run.model_slug(MODEL)
    assert sorted(p.name for p in out.iterdir()) == [f"{slug}_en.jsonl", f"{slug}_en.md"]

"""
Step 6a-13a: the condense probe of app/scripts/llm_smoke.py (`--condense`).

It sends the SAMPLE follow-up cases of llm_smoke_data through the REAL condense request builder and the REAL output
cleaner (app/services/chat_condense.py) and reports, per case, the reported completion tokens, the finish reason,
whether the output was empty or cut, and the cleaned text length. The question it answers: is
CONDENSE_MAX_OUTPUT_TOKENS too small for a reasoning model whose thinking is counted in the completion?
(Real runs, 2026-11-29: 96 was too small, 400 worked, the constant is now 512; build record 6a-13b.)

No network, no real key: a stub chain around FakeLLM.
"""

from __future__ import annotations

import json
import os
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from pydantic import SecretStr

from app.core.config import settings
from app.llm.errors import LLMRateLimited
from app.llm.fake import FakeLLM, Script
from app.llm.types import LLMEvent, LLMRequest, UsageEvent
from app.scripts import llm_run as run
from app.scripts import llm_smoke as smoke
from app.scripts import llm_smoke_data as data
from app.services import chat_condense, pii
from app.services.chat_prompt import HistoryTurn

CANARY = "gsk_canary_0a7c55e1b2d94f36_never_in_any_output"
MODEL = "groq:openai/gpt-oss-120b"
REPO_ROOT = Path(__file__).resolve().parents[2]


class FakeClock:
    def __init__(self) -> None:
        self.now = 10.0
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
    monkeypatch.setattr(settings, "LLM_CONDENSE_CHAIN", "")
    monkeypatch.setattr(settings, "GROQ_API_KEY", SecretStr(CANARY))
    monkeypatch.delenv(run.RECORD_ENV, raising=False)


async def go(out: Path, fake: FakeLLM, *extra: str, lang: str = "en", yes: bool = True) -> tuple[int, StubChain, FakeClock]:
    clock = FakeClock()
    chain = StubChain(fake)

    async def no_hint(key: str) -> float:
        return 0.0

    argv = ["--model", MODEL, "--lang", lang, "--out", str(out), "--pause", "0", "--condense", *extra]
    if yes:
        argv.append("--yes")
    code = await smoke.run_smoke(smoke.parse_args(argv), chain=chain, sleep=clock.sleep, clock=clock.monotonic,
                                 cooldown_remaining_s=no_hint)
    return code, chain, clock


def rows(out: Path, lang: str = "en") -> list[dict[str, Any]]:
    path = out / f"{smoke.model_slug(MODEL)}_{lang}_condense.jsonl"
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def script(text: str, *, usage: tuple[int, int] | None = (180, 40), finish: str = "stop") -> Script:
    tokens = tuple(text[i : i + 5] for i in range(0, len(text), 5))
    return Script(tokens=tokens, usage=UsageEvent(*usage, False) if usage else None, finish_reason=finish)  # type: ignore[arg-type]


def expected_request(fu: data.FollowUp) -> LLMRequest:
    return chat_condense.build_request(
        question=fu.question,
        history=[HistoryTurn(question=q, answer=a) for q, a in fu.history],
        mask=pii.masker(own_name=None, own_email=None),
        request_id="x",
        settings=settings,
    )


# ── the REAL condense request ───────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("lang", ["en", "mr"])
async def test_every_follow_up_goes_through_the_real_condense_request_builder(tmp_path: Path, lang: str) -> None:
    fake = FakeLLM(default=script("What is a prop in React?"))
    code, chain, _ = await go(tmp_path / "o", fake, lang=lang)
    assert code == 0
    cases = data.FOLLOW_UPS[lang]
    assert fake.call_count == len(cases)
    for fu, sent in zip(cases, fake.calls, strict=True):
        want = expected_request(fu)
        assert sent.system == chat_condense.CONDENSE_SYSTEM_PROMPT
        assert sent.messages == want.messages  # the masked history and question, as data, one user message
        assert sent.temperature == chat_condense.CONDENSE_TEMPERATURE
        assert sent.timeouts == want.timeouts  # the condense call's own short limits
        assert sent.max_output_tokens == chat_condense.CONDENSE_MAX_OUTPUT_TOKENS == 512
        assert sent.model_key == MODEL
    # the probe goes through the one-model answer chain (the 20b is registered for "answer" only)
    assert set(chain.purposes) == {"answer"} and set(chain.chain_setting) == {MODEL}
    assert settings.LLM_ANSWER_CHAIN == "" and settings.LLM_CONDENSE_CHAIN == ""


async def test_max_output_tokens_overrides_the_production_constant(tmp_path: Path) -> None:
    fake = FakeLLM(default=script("What is a prop?"))
    await go(tmp_path / "o", fake, "--max-output-tokens", "300", "--count", "2")
    assert [c.max_output_tokens for c in fake.calls] == [300, 300]
    assert [r["max_output_tokens"] for r in rows(tmp_path / "o")] == [300, 300]


# ── what is reported per case ───────────────────────────────────────────────────────────────────────


async def test_a_good_rewrite_is_reported_with_its_cleaned_length(tmp_path: Path) -> None:
    raw = "Standalone question: Can a child component change the props it receives?"
    fake = FakeLLM(default=script(raw, usage=(210, 77)))
    await go(tmp_path / "o", fake, "--count", "1")
    row = rows(tmp_path / "o")[0]
    cleaned = chat_condense.clean_output(raw)
    assert cleaned is not None
    assert row["completion_tokens_reported"] == 77 and row["prompt_tokens_reported"] == 210
    assert row["finish_reason"] == "stop" and row["cut"] is False and row["empty"] is False
    assert row["cleaned_chars"] == len(cleaned) and row["usable"] is True and row["cleaned"] == cleaned
    assert row["outcome"] == "ok" and row["id"] == data.FOLLOW_UPS["en"][0].id and row["mode"] == "condense"


async def test_all_tokens_spent_on_reasoning_is_empty_and_cut(tmp_path: Path) -> None:
    # what a reasoning model does when its thinking uses the whole cap: no visible text, finish_reason length
    fake = FakeLLM(default=Script(tokens=(), usage=UsageEvent(200, 96, False), finish_reason="length"))
    await go(tmp_path / "o", fake, "--count", "1")
    row = rows(tmp_path / "o")[0]
    assert (row["empty"], row["cut"], row["usable"], row["cleaned_chars"]) == (True, True, False, None)
    assert row["completion_tokens_reported"] == 96 and row["finish_reason"] == "length"


async def test_a_cut_rewrite_with_some_text_is_cut_but_may_be_usable(tmp_path: Path) -> None:
    fake = FakeLLM(default=script("What does useEffect", usage=(200, 96), finish="length"))
    await go(tmp_path / "o", fake, "--count", "1")
    row = rows(tmp_path / "o")[0]
    assert row["cut"] is True and row["empty"] is False and row["usable"] is True


async def test_output_that_cleans_to_nothing_is_not_usable(tmp_path: Path) -> None:
    fake = FakeLLM(default=script("[S1] NOT_IN_SOURCES"))
    await go(tmp_path / "o", fake, "--count", "1")
    row = rows(tmp_path / "o")[0]
    assert row["empty"] is False and row["usable"] is False and row["cleaned_chars"] is None


async def test_the_summary_counts_empty_cut_and_usable(tmp_path: Path) -> None:
    scripts = (
        Script(tokens=(), usage=UsageEvent(200, 96, False), finish_reason="length"),
        script("What does the useEffect hook do?", usage=(200, 60)),
        script("When does", usage=(200, 96), finish="length"),
    )
    fake = FakeLLM(scripts, default=script("What is state?", usage=(200, 50)))
    out = tmp_path / "o"
    await go(out, fake, "--count", "4")
    summary = smoke.summarize_condense(rows(out))
    assert (summary.asked, summary.ok, summary.empty, summary.cut, summary.usable) == (4, 4, 1, 2, 3)
    assert summary.max_completion == 96
    text = (out / f"{smoke.model_slug(MODEL)}_en_condense.md").read_text(encoding="utf-8")
    for needle in ("96", "cut", "empty", "usable", MODEL):
        assert needle in text, needle


async def test_the_condense_run_writes_only_its_own_two_files(tmp_path: Path) -> None:
    out = tmp_path / "o"
    await go(out, FakeLLM(default=script("What is a prop?")), "--count", "1")
    slug = smoke.model_slug(MODEL)
    assert sorted(p.name for p in out.iterdir()) == [f"{slug}_en_condense.jsonl", f"{slug}_en_condense.md"]


# ── the same safety rules as the answer mode ────────────────────────────────────────────────────────


async def test_condense_mode_refuses_outside_development(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "LLM_ZDR_CONFIRMED", True)
    parsed = smoke.parse_args(["--model", MODEL, "--lang", "en", "--out", str(tmp_path / "o"), "--condense", "--yes"])
    assert await smoke.run_smoke(parsed, chain=NeverCalled()) == 2
    assert not (tmp_path / "o").exists()


async def test_condense_mode_refuses_an_output_folder_in_the_repo() -> None:
    out = REPO_ROOT / "backend" / "condense_out"
    parsed = smoke.parse_args(["--model", MODEL, "--lang", "en", "--out", str(out), "--condense", "--yes"])
    assert await smoke.run_smoke(parsed, chain=NeverCalled()) == 2
    assert not out.exists()


async def test_condense_mode_without_yes_only_prints_the_estimate(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    parsed = smoke.parse_args(["--model", MODEL, "--lang", "en", "--out", str(tmp_path / "o"), "--condense"])
    assert await smoke.run_smoke(parsed, chain=NeverCalled()) == 0
    assert "--yes" in capsys.readouterr().out
    assert not (tmp_path / "o").exists()


async def test_condense_mode_waits_out_a_429_and_resumes(tmp_path: Path) -> None:
    fake = FakeLLM((Script(error=LLMRateLimited(retry_after_s=9.0, provider="groq")),), default=script("What is a prop?"))
    out = tmp_path / "o"
    code, _, clock = await go(out, fake, "--count", "2")
    assert code == 0 and clock.sleeps == [9.0 + run.WAIT_MARGIN_S]
    assert [r["rate_limit_waits"] for r in rows(out)] == [1, 0]
    again = FakeLLM(default=script("What is a prop?"))
    await go(out, again, "--count", "3", "--resume")
    assert again.call_count == 1


async def test_the_key_is_in_no_condense_output(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    out = tmp_path / "o"
    await go(out, FakeLLM(default=script("What is a prop?")), "--count", "2")
    shown = capsys.readouterr()
    assert CANARY not in shown.out + shown.err
    for path in out.rglob("*"):
        assert CANARY not in path.read_text(encoding="utf-8")
    assert CANARY not in "".join(os.environ.values())

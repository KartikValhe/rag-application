"""
Step 6c-2: the script-only prompt variant switch of the real-document evaluation (app/scripts/eval_prompt_variants.py,
app/scripts/eval_corpus.py --prompt-variant) and the new pure scoring of an answer (app/scripts/eval_corpus_pure.py).

Covered: v1 is the production prompt untouched; v2 changes only rule 6 (rules 1 to 5, the verdict line and the label
format are byte-identical) and asks for the structure and the combining the brief names; the variant is applied for a
`with` block only and then undone; it is chosen by the script's argument alone (no environment variable, no request
field, no word "variant" in any production module); the new counts (distinct citations, sentences without a label,
terms that are in no cited source, text the interface cannot show) and the success criteria of the round.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from app.scripts import eval_corpus
from app.scripts import eval_corpus_pure as p
from app.scripts import eval_prompt_variants as v
from app.services import chat_prompt as cp

APP_DIR = Path(__file__).resolve().parents[1] / "app"


def _rules(text: str) -> dict[int, str]:
    """The numbered rules of a system prompt, by number."""
    parts = re.split(r"\n(?=\d\. )", text)
    return {int(part[0]): part for part in parts if re.match(r"\d\. ", part)}


def _system(language: str = "en") -> str:
    return cp.build_system_prompt(bot_name="Asha", institution="Test College", language=language)


# ── the switch ──────────────────────────────────────────────────────────────────────────────────────


def test_the_known_variants_are_v1_and_v2() -> None:
    assert v.VARIANTS == ("v1", "v2")
    assert v.DEFAULT_VARIANT == "v1"


def test_v1_changes_nothing() -> None:
    before = (cp.SYSTEM_PROMPT_TEMPLATE, cp.PROMPT_TEMPLATE_VERSION, _system())
    with v.applied("v1"):
        assert (cp.SYSTEM_PROMPT_TEMPLATE, cp.PROMPT_TEMPLATE_VERSION, _system()) == before


def test_v2_is_applied_inside_the_block_and_undone_after_it() -> None:
    before = (cp.SYSTEM_PROMPT_TEMPLATE, cp.PROMPT_TEMPLATE_VERSION)
    with v.applied("v2"):
        assert before[0] != cp.SYSTEM_PROMPT_TEMPLATE
        assert before[1] != cp.PROMPT_TEMPLATE_VERSION
        assert "at most about 200 words" not in _system()
    assert before == (cp.SYSTEM_PROMPT_TEMPLATE, cp.PROMPT_TEMPLATE_VERSION)
    assert "at most about 200 words" in _system()


def test_the_variant_is_undone_when_the_block_raises() -> None:
    before = cp.SYSTEM_PROMPT_TEMPLATE
    with pytest.raises(RuntimeError), v.applied("v2"):
        raise RuntimeError("boom")
    assert before == cp.SYSTEM_PROMPT_TEMPLATE


def test_an_unknown_variant_is_refused() -> None:
    with pytest.raises(ValueError, match="variant"), v.applied("v3"):
        pass


def test_the_command_takes_the_variant_as_an_argument_only() -> None:
    parser = eval_corpus.build_parser()
    assert parser.parse_args(["answers"]).prompt_variant == "v1"
    assert parser.parse_args(["answers", "--prompt-variant", "v2"]).prompt_variant == "v2"
    with pytest.raises(SystemExit):
        parser.parse_args(["answers", "--prompt-variant", "v9"])


def test_an_environment_variable_does_not_select_a_variant(monkeypatch: pytest.MonkeyPatch) -> None:
    before = _system()
    for name in ("PROMPT_VARIANT", "EVAL_PROMPT_VARIANT", "CHAT_PROMPT_VARIANT", "PROMPT_TEMPLATE_VERSION"):
        monkeypatch.setenv(name, "v2")
    assert _system() == before
    assert eval_corpus.build_parser().parse_args(["answers"]).prompt_variant == "v1"


def test_no_production_module_knows_about_variants() -> None:
    offenders = []
    for path in APP_DIR.rglob("*.py"):
        rel = path.relative_to(APP_DIR).as_posix()
        if rel.startswith("scripts/"):
            continue
        text = path.read_text(encoding="utf-8").lower()
        if "prompt_variant" in text or "prompt-variant" in text or "eval_prompt_variants" in text:
            offenders.append(rel)
    assert offenders == []


# ── what v2 changes ─────────────────────────────────────────────────────────────────────────────────


def test_v2_changes_only_rule_6() -> None:
    v1 = _rules(_system())
    with v.applied("v2"):
        v2 = _rules(_system())
    assert sorted(v1) == sorted(v2) == [1, 2, 3, 4, 5, 6]
    for n in (1, 2, 3, 4, 5):
        assert v1[n] == v2[n], f"rule {n} changed"
    assert v1[6] != v2[6]


def test_v2_keeps_the_verdict_the_label_format_and_the_language_rule() -> None:
    with v.applied("v2"):
        s = _system("mr")
    for needle in (
        "3. Your reply must start with exactly one line: ANSWERABLE if the sources contain the information that "
        "answers the question, or NOT_IN_SOURCES if they do not.",
        "Material about a related but different topic does not answer the question",
        "4. After ANSWERABLE, answer in the language of the student's question (Marathi).",
        "After each fact, put the label of the source it comes from in square brackets, for example [S1] or [S2][S3].",
        "Use ASCII square brackets only, like [S1].",
        "1. Answer only from the SOURCES in the student's last message.",
    ):
        assert needle in s, needle
    assert "{" not in s and "}" not in s


def test_v2_rule_6_asks_for_a_complete_structured_combined_answer() -> None:
    with v.applied("v2"):
        rule = _rules(_system())[6]
    for needle in (
        "150 to 250 words",
        "one sentence",
        "how or why",
        "example",
        "bullet",
        "numbered",
        "combine every source",
        "each fact",
        "Use only the sources",
        "never add facts",
        "bold",
        "No tables, headings, links or images",
    ):
        assert needle.lower() in rule.lower(), needle
    assert "shorter" in rule.lower()
    assert "at most about 200 words" not in rule


def test_v2_rule_6_is_plain_ascii_english() -> None:
    with v.applied("v2"):
        rule = _rules(_system())[6]
    assert rule.isascii()


def test_the_variant_carries_its_own_version_string() -> None:
    with v.applied("v2"):
        assert cp.PROMPT_TEMPLATE_VERSION.startswith("rag-v2")


# ── distinct citations ──────────────────────────────────────────────────────────────────────────────


def test_distinct_labels_counts_each_label_once() -> None:
    assert p.distinct_labels("A [S1]. B [S2][S1]. C [S3].") == ["S1", "S2", "S3"]
    assert p.distinct_labels("no labels") == []
    assert p.distinct_labels("grouped [S1, S4]") == ["S1", "S4"]


# ── sentences and list items without a label ────────────────────────────────────────────────────────


def test_uncited_sentences_lists_every_unit_without_a_label() -> None:
    text = (
        "React is a library [S1]. It is fast. It uses components [S1][S2].\n\n"
        "- first point [S2]\n- second point\n\n1. step one [S1]\n2. step two\n"
    )
    assert p.uncited_sentences(text) == ["It is fast.", "second point", "step two"]


def test_uncited_sentences_ignores_code_blocks_the_verdict_line_and_empty_lines() -> None:
    text = "ANSWERABLE\nA fact [S1].\n```java\nint x = 1;\n```\n\n"
    assert p.uncited_sentences(text) == []


def test_a_label_after_the_full_stop_counts_for_the_sentence_before_it() -> None:
    assert p.uncited_sentences("This is one fact. [S1] And this one [S2].") == []


# ── terms that are in no cited source ───────────────────────────────────────────────────────────────


def test_terms_missing_from_the_sources_are_listed_for_a_manual_check() -> None:
    sources = ["Java is a class-based language. The JVM runs bytecode."]
    answer = "Java is a language [S1]. The JVM runs bytecode and also compiles Kotlin [S1]."
    assert p.terms_missing_from_sources(answer, sources) == ["also", "compiles", "kotlin"]


def test_terms_missing_ignores_labels_short_words_and_case() -> None:
    assert p.terms_missing_from_sources("The CLASS is big [S1].", ["a class"]) == []


# ── text the interface cannot show ──────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(("text", "kind"), [
    ("| a | b |\n|---|---|\n| 1 | 2 |", "table"),
    ("# Heading\ntext", "heading"),
    ("## Heading\ntext", "heading"),
    ("see [docs](https://x.example) now", "link"),
    ("see https://x.example now", "link"),
    ("![alt](x.png)", "image"),
])
def test_format_violations_names_what_the_interface_does_not_render(text: str, kind: str) -> None:
    assert kind in p.format_violations(text)


def test_format_violations_accepts_paragraphs_bold_and_lists_and_ignores_code() -> None:
    ok = "A **bold** term [S1].\n\n- one [S1]\n- two\n\n1. first\n2. second\n"
    assert p.format_violations(ok) == []
    assert p.format_violations("```java\n# not a heading\nString s = \"a|b\";\n```\n") == []


# ── the success criteria ────────────────────────────────────────────────────────────────────────────


def _row(**kw: object) -> dict[str, object]:
    base: dict[str, object] = {"id": "q", "lang": "en", "outcome": "answered", "words": 150, "completion_tokens": 300, "unsupported": 0}
    base.update(kw)
    return base


def _good_rows() -> list[dict[str, object]]:
    return [_row(id=f"en-{i}", words=w) for i, w in enumerate([130, 150, 170, 190])] + [_row(id="mr-1", lang="mr", words=120)]


def test_criteria_all_pass_for_good_rows() -> None:
    result = p.evaluate_criteria(_good_rows(), refuse_rows=[_row(id="n", outcome="not_found")], multi_source_ok={"a": True, "b": True})
    assert result.failures == [] and result.adopt


@pytest.mark.parametrize(("change", "needle"), [
    (dict(words=60), "median"),
    (dict(words=400), "median"),
    (dict(outcome="no_valid_citations"), "no_valid_citations"),
    (dict(outcome="truncated"), "truncated"),
    (dict(completion_tokens=480), "completion"),
    (dict(unsupported=1), "unsupported"),
])
def test_each_criterion_can_fail(change: dict[str, object], needle: str) -> None:
    rows = _good_rows()
    if "words" in change:
        rows = [_row(id=f"en-{i}", **change) for i in range(4)]
    else:
        rows[0] = _row(id="en-0", **change)
    result = p.evaluate_criteria(rows, refuse_rows=[_row(id="n", outcome="not_found")], multi_source_ok={"a": True})
    assert not result.adopt
    assert any(needle in f for f in result.failures), result.failures


def test_a_must_refuse_question_that_is_answered_fails_the_round() -> None:
    result = p.evaluate_criteria(_good_rows(), refuse_rows=[_row(id="n", outcome="answered")], multi_source_ok={"a": True})
    assert not result.adopt and any("refuse" in f for f in result.failures)


@pytest.mark.parametrize("ok", [{"a": False}, {"a": True, "b": False}, {}])
def test_both_incomplete_cases_must_use_more_than_one_source(ok: dict[str, bool]) -> None:
    result = p.evaluate_criteria(_good_rows(), refuse_rows=[_row(id="n", outcome="not_found")], multi_source_ok=ok)
    assert not result.adopt and any("source" in f for f in result.failures)


def test_a_marathi_answer_must_stay_in_marathi() -> None:
    rows = _good_rows() + [_row(id="mr-2", lang="mr", marathi_ok=False)]
    result = p.evaluate_criteria(rows, refuse_rows=[_row(id="n", outcome="not_found")], multi_source_ok={"a": True})
    assert not result.adopt and any("Marathi" in f for f in result.failures)


def test_devanagari_share_tells_marathi_from_english() -> None:
    assert p.mostly_devanagari("React ही एक JavaScript लायब्ररी आहे [S1].")
    assert not p.mostly_devanagari("React is a JavaScript library [S1].")


def test_v2_answers_go_to_their_own_file_and_v1_keeps_the_6c1_name() -> None:
    assert eval_corpus.answers_file_name("v1") == "answers.jsonl"
    assert eval_corpus.answers_file_name("v2") == "answers_v2.jsonl"


def test_the_variant_and_the_call_cap_reach_the_child_process_as_arguments(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    seen: list[list[str]] = []
    monkeypatch.setattr(eval_corpus, "_run", lambda cmd, env, quiet=False: seen.append(cmd))
    args = eval_corpus.build_parser().parse_args(
        ["answers", "--db-name", "rag_eval_x_test", "--ids", "a,b", "--yes", "--prompt-variant", "v2", "--max-calls", "30"])
    plan = eval_corpus.Plan("answers", "rag_eval_x_test", tmp_path, None, None, args)
    eval_corpus._child(plan, "answers", {})
    cmd = seen[0]
    assert cmd[cmd.index("--prompt-variant") + 1] == "v2"
    assert cmd[cmd.index("--max-calls") + 1] == "30"


@pytest.mark.parametrize("calls", [0, 81])
def test_a_call_cap_outside_the_budget_is_refused(calls: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
                                                  capsys: pytest.CaptureFixture[str]) -> None:
    docs = tmp_path / "docs"
    docs.mkdir()
    for name in p.EXPECTED_DOCS:
        (docs / name).write_bytes(b"x")
    q = tmp_path / "q.json"
    q.write_text("{}", encoding="utf-8")
    monkeypatch.setenv(p.DOCS_ENV, str(docs))
    code = eval_corpus.main(["answers", "--db-name", p.DEFAULT_DB_NAME, "--out", str(tmp_path / "o"), "--questions", str(q),
                             "--max-calls", str(calls)])
    assert code == 2 and "--max-calls" in capsys.readouterr().err

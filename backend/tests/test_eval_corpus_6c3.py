"""
Step 6c-3: the additions to the real-document evaluation script. Pure parts only (no database, no model).

Covered: re-mapping the labels to new chunk identities by the labelled answer text span (the needles), the seeded
hand-check sample of 10 questions (id, span, chunk heading only, never chunk text), the scratch students that
spread the new-conversation rate limit, the --chunk-variant option (checked before any connection) and the
numbers about chunk shape that go into the report.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.scripts import eval_corpus
from app.scripts import eval_corpus_pure as p


def q(qid: str, doc: str, needles: tuple[str, ...], kind: str = "answerable", lang: str = "en") -> p.Question:
    return p.Question(id=qid, doc=doc, lang=lang, kind=kind, question="x?", needles=needles, concept="c")  # type: ignore[arg-type]


def chunk(cid: str, doc: str, ordinal: int, heading: str, content: str) -> p.ChunkInfo:
    return p.ChunkInfo(cid, doc, ordinal, heading, content)


CHUNKS = [
    chunk("c1", "React", 0, "Intro slide", "React is an open-source JavaScript library."),
    chunk("c2", "React", 1, "Slides 2-3: Hooks", "Hooks let you use state.\nuseRef stores a value."),
    chunk("c3", "Java", 0, "1. Basics > 1.1 JVM", "The JVM runs bytecode."),
    chunk("c4", "Java", 1, "", "Front matter about the notes."),
]


# ── label re-mapping ─────────────────────────────────────────────────────────────────────────────────


def test_a_label_follows_its_text_span_into_the_new_chunk() -> None:
    labels = p.remap_labels([q("a", "React", ("useref stores a value",))], CHUNKS)
    assert [c.id for c in labels["a"]] == ["c2"]


def test_the_span_is_matched_per_document_and_ignores_case_and_spacing() -> None:
    labels = p.remap_labels([q("a", "Java", ("THE  jvm\nruns bytecode",)), q("b", "React", ("the jvm runs bytecode",))], CHUNKS)
    assert [c.id for c in labels["a"]] == ["c3"]
    assert labels["b"] == []  # another document's text never counts


def test_a_span_that_a_heading_now_holds_still_maps() -> None:
    labels = p.remap_labels([q("a", "React", ("slides 2-3: hooks",))], CHUNKS)
    assert [c.id for c in labels["a"]] == ["c2"]


def test_a_span_split_over_two_new_chunks_is_reported_as_unmapped() -> None:
    labels = p.remap_labels([q("a", "React", ("a value. next slide text",))], CHUNKS)
    assert labels["a"] == []


def test_negative_questions_have_no_labels() -> None:
    labels = p.remap_labels([q("n", "React", (), kind="negative")], CHUNKS)
    assert labels == {}


def test_unmapped_labels_are_listed_by_question_id() -> None:
    questions = [q("a", "React", ("useref",)), q("b", "React", ("never in any chunk",))]
    assert p.unmapped_labels(questions, CHUNKS) == ["b"]


def test_a_question_with_two_needles_maps_to_the_chunks_of_either() -> None:
    labels = p.remap_labels([q("a", "React", ("open-source javascript", "use state"))], CHUNKS)
    assert [c.id for c in labels["a"]] == ["c1", "c2"]


# ── the hand check ───────────────────────────────────────────────────────────────────────────────────


def many_questions(n: int = 30) -> list[p.Question]:
    return [q(f"q{i:02d}", "React", ("react is an open-source javascript library",)) for i in range(n)] + [q("neg", "React", (), kind="negative")]


def test_the_sample_is_ten_answerable_questions_and_repeatable() -> None:
    qs = many_questions()
    a = p.hand_check_sample(qs, 10, seed=1)
    b = p.hand_check_sample(qs, 10, seed=1)
    assert [x.id for x in a] == [x.id for x in b] and len(a) == 10 and len({x.id for x in a}) == 10
    assert all(x.answerable for x in a)
    assert [x.id for x in a] != [x.id for x in p.hand_check_sample(qs, 10, seed=2)]


def test_a_small_set_gives_every_answerable_question() -> None:
    assert len(p.hand_check_sample(many_questions(4), 10, seed=1)) == 4


def test_a_hand_check_row_has_the_id_the_span_and_headings_only() -> None:
    qs = [q("a", "React", ("useref stores a value",))]
    (row,) = p.hand_check_rows(qs, CHUNKS)
    assert row == p.HandCheckRow(question_id="a", span="useref stores a value", headings=("Slides 2-3: Hooks",), chunk_count=1)
    text = p.render_hand_check([row])
    assert "a" in text and "useref stores a value" in text and "Slides 2-3: Hooks" in text
    assert "Hooks let you use state" not in text  # no chunk text


def test_a_chunk_without_a_heading_is_shown_as_such() -> None:
    (row,) = p.hand_check_rows([q("a", "Java", ("front matter about",))], CHUNKS)
    assert row.headings == ("(no heading)",)


def test_an_unmapped_row_says_so() -> None:
    (row,) = p.hand_check_rows([q("a", "React", ("nothing like this",))], CHUNKS)
    assert row.chunk_count == 0 and "NO CHUNK" in p.render_hand_check([row])


# ── scratch students ─────────────────────────────────────────────────────────────────────────────────


def test_scratch_students_are_numbered_and_distinct() -> None:
    emails = p.scratch_student_emails(3)
    assert len(set(emails)) == 3 and all(e.endswith("@acme.edu") and "eval-student" in e for e in emails)
    assert p.scratch_student_emails(0) == []


@pytest.mark.parametrize("n", [-1, 6, 100])
def test_too_many_or_negative_scratch_students_are_refused(n: int) -> None:
    assert p.scratch_student_problems(n)


@pytest.mark.parametrize("n", [0, 1, 3, 5])
def test_a_small_number_of_scratch_students_is_fine(n: int) -> None:
    assert p.scratch_student_problems(n) == []


def test_questions_rotate_over_the_students() -> None:
    assert [p.student_for(i, ["s1", "s2", "s3"]) for i in range(7)] == ["s1", "s2", "s3", "s1", "s2", "s3", "s1"]


def test_with_students_enough_no_student_reaches_the_hourly_limit() -> None:
    """21 questions over 2 students is 11 each: under the 20 new conversations an hour."""
    per = [sum(1 for i in range(21) if p.student_for(i, ["a", "b"]) == s) for s in ("a", "b")]
    assert max(per) <= 11 < 20


# ── chunk shape numbers for the report ───────────────────────────────────────────────────────────────


def test_shape_numbers_count_short_chunks_and_headings() -> None:
    rows = [
        {"title": "React", "content": "x" * 150, "token_count": 40, "heading": "A"},
        {"title": "React", "content": "x" * 400, "token_count": 120, "heading": ""},
        {"title": "React", "content": "x" * 900, "token_count": 300, "heading": "C"},
        {"title": "Java", "content": "x" * 10, "token_count": 5, "heading": "J"},
    ]
    s = p.shape_numbers(rows, "React")
    assert s["chunks"] == 3 and s["under_200_chars"] == 1 and s["with_heading"] == 2 and s["over_400_tokens"] == 0
    assert s["tokens"]["min"] == 40 and s["tokens"]["max"] == 300 and s["chars"]["median"] == 400


def test_shape_numbers_flag_a_chunk_over_400_tokens() -> None:
    rows = [{"title": "Java", "content": "x" * 5000, "token_count": 401, "heading": "J"}]
    assert p.shape_numbers(rows, "Java")["over_400_tokens"] == 1


def test_no_chunks_gives_none() -> None:
    assert p.shape_numbers([], "Java") is None


# ── the command line ─────────────────────────────────────────────────────────────────────────────────


@pytest.fixture
def docs(tmp_path: Path) -> Path:
    folder = tmp_path / "docs"
    folder.mkdir()
    for name in p.EXPECTED_DOCS:
        (folder / name).write_bytes(b"x")
    return folder


def run(argv: list[str], monkeypatch: pytest.MonkeyPatch, docs: Path) -> int:
    monkeypatch.setenv(p.DOCS_ENV, str(docs))
    return eval_corpus.main(argv)


def test_an_unknown_chunk_variant_is_refused_before_anything_runs(tmp_path: Path, docs: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    code = run(["ingest", "--db-name", "rag_eval_6c3_test", "--out", str(tmp_path / "o"), "--chunk-variant", "Z"], monkeypatch, docs)
    assert code == 2 and "chunk variant" in capsys.readouterr().err


def test_a_known_chunk_variant_passes_the_preflight(tmp_path: Path, docs: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    args = eval_corpus.build_parser().parse_args(["ingest", "--db-name", "rag_eval_6c3_test", "--out", str(tmp_path / "o"), "--chunk-variant", "B+C"])
    monkeypatch.setenv(p.DOCS_ENV, str(docs))
    plan = eval_corpus.preflight(args, {p.DOCS_ENV: str(docs)})
    assert plan.args.chunk_variant == "B+C"


def test_the_default_chunk_variant_is_production() -> None:
    assert eval_corpus.build_parser().parse_args(["ingest"]).chunk_variant == "prod"


def test_too_many_scratch_students_are_refused(tmp_path: Path, docs: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    q_file = tmp_path / "q.json"
    q_file.write_text("{}", encoding="utf-8")
    code = run(["answers", "--db-name", "rag_eval_6c3_test", "--out", str(tmp_path / "o"), "--questions", str(q_file), "--ids", "a",
                "--scratch-students", "9"], monkeypatch, docs)
    assert code == 2 and "scratch" in capsys.readouterr().err

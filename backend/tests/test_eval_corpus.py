"""
Step 6c-1: the pure parts of the real-document evaluation script (app/scripts/eval_corpus_pure.py) and the
refusals of the command itself (app/scripts/eval_corpus.py) before any connection is opened.

Covered: the database-name guard (a name with "test", the eval prefix, never the dev or the shared test
database, URLs rewritten to that one name only, local hosts only), the documents folder (EVAL_DOCS_DIR set, both
files there, not inside the repository), the question-file validation, the needle matching that labels the
correct chunks, the rank calculation, recall@k, the score summaries and distributions, the threshold table and
the separation gap, "refused only because of the threshold", the answer-style counts, and the call budget and
spacing logic of the real-model sample (at most 80 calls, at least 25 seconds apart, at most 12 questions,
abort on the first auth failure or 429).
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.scripts import eval_corpus_pure as p

# ── the database-name guard ─────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("name", [None, "", "   "])
def test_no_database_name_is_refused(name: str | None) -> None:
    problems = p.database_name_problems(name, ["ragplatform"])
    assert problems and "database name" in problems[0]


def test_a_name_without_test_is_refused() -> None:
    assert any("test" in x for x in p.database_name_problems("rag_eval_6c1", ["ragplatform"]))


@pytest.mark.parametrize("name", ["ragplatform", "ragplatform_test", "postgres", "template1"])
def test_the_dev_the_shared_test_and_system_databases_are_refused(name: str) -> None:
    assert p.database_name_problems(name, ["ragplatform"])


def test_the_configured_dev_database_is_refused_even_with_the_prefix_and_test() -> None:
    problems = p.database_name_problems("rag_eval_dev_test", ["rag_eval_dev_test"])
    assert any("configured" in x for x in problems)


@pytest.mark.parametrize("name", ["rag_eval_6c1_test;drop", "RAG_EVAL_6C1_TEST", "rag_eval_" + "t" * 60 + "test", 'rag_eval_"x"_test'])
def test_unsafe_or_long_names_are_refused(name: str) -> None:
    assert p.database_name_problems(name, ["ragplatform"])


def test_the_default_name_is_accepted() -> None:
    assert p.DEFAULT_DB_NAME == "rag_eval_6c1_test"
    assert p.database_name_problems(p.DEFAULT_DB_NAME, ["ragplatform"]) == []


CONFIGURED = {
    "DATABASE_URL": "postgresql+asyncpg://app_tenant:pw@localhost:5433/ragplatform",
    "PLATFORM_DATABASE_URL": "postgresql+asyncpg://app_platform:pw@localhost:5433/ragplatform",
    "WORKER_DATABASE_URL": "postgresql+asyncpg://app_worker:pw@localhost:5433/ragplatform",
    "MIGRATION_DATABASE_URL": "postgresql+asyncpg://postgres:pw@localhost:5433/ragplatform",
    "CHAT_MAINT_DATABASE_URL": "",
}


def test_every_url_is_rewritten_to_the_eval_database_and_nothing_else() -> None:
    urls = p.eval_urls(CONFIGURED, "rag_eval_6c1_test")
    assert set(urls) == set(p.DB_URL_VARS)
    for var, url in urls.items():
        assert url.endswith("/rag_eval_6c1_test"), var
    assert urls["DATABASE_URL"].startswith("postgresql+asyncpg://app_tenant:pw@localhost:5433/")
    assert urls["CHAT_MAINT_DATABASE_URL"].startswith("postgresql+asyncpg://app_chat_maint@localhost:5433/")
    assert p.url_problems(urls, "rag_eval_6c1_test") == []


def test_a_url_on_another_database_or_host_is_refused() -> None:
    urls = p.eval_urls(CONFIGURED, "rag_eval_6c1_test")
    dev = dict(urls, DATABASE_URL=CONFIGURED["DATABASE_URL"])
    assert any("DATABASE_URL" in x and "ragplatform" in x for x in p.url_problems(dev, "rag_eval_6c1_test"))
    remote = dict(urls, MIGRATION_DATABASE_URL="postgresql+asyncpg://postgres:pw@db.example.com:5432/rag_eval_6c1_test")
    assert any("host" in x for x in p.url_problems(remote, "rag_eval_6c1_test"))
    assert any("not set" in x for x in p.url_problems({}, "rag_eval_6c1_test"))


def test_the_configured_database_names_are_read_from_the_urls() -> None:
    assert p.configured_database_names(CONFIGURED) == {"ragplatform"}


def test_the_redis_url_gets_its_own_database_index() -> None:
    assert p.eval_redis_url("redis://localhost:6379/0") == f"redis://localhost:6379/{p.EVAL_REDIS_DB}"
    assert p.eval_redis_url("redis://:secret@localhost:6379") == f"redis://:secret@localhost:6379/{p.EVAL_REDIS_DB}"
    assert p.EVAL_REDIS_DB not in (0, 1)  # dev and tests


# ── the documents folder ─────────────────────────────────────────────────────────────────────────────


def _docs(tmp_path: Path, *names: str) -> Path:
    for n in names:
        (tmp_path / n).write_bytes(b"x")
    return tmp_path


def _outside(_path: Path) -> bool:
    return False


def test_no_docs_variable_is_refused() -> None:
    folder, problems = p.docs_dir_problems({}, inside_repo=_outside)
    assert folder is None and problems == [f"{p.DOCS_ENV} is not set"]


def test_missing_documents_are_named(tmp_path: Path) -> None:
    folder, problems = p.docs_dir_problems({p.DOCS_ENV: str(_docs(tmp_path, "Java.docx"))}, inside_repo=_outside)
    assert any("React.pptx" in x for x in problems)
    _, problems = p.docs_dir_problems({p.DOCS_ENV: str(tmp_path / "nope")}, inside_repo=_outside)
    assert any("not a folder" in x for x in problems)


def test_a_docs_folder_inside_the_repository_is_refused(tmp_path: Path) -> None:
    _, problems = p.docs_dir_problems({p.DOCS_ENV: str(_docs(tmp_path, *p.EXPECTED_DOCS))}, inside_repo=lambda _x: True)
    assert any("repository" in x for x in problems)


def test_a_good_docs_folder_passes(tmp_path: Path) -> None:
    folder, problems = p.docs_dir_problems({p.DOCS_ENV: str(_docs(tmp_path, *p.EXPECTED_DOCS))}, inside_repo=_outside)
    assert problems == [] and folder == tmp_path


# ── the question file ────────────────────────────────────────────────────────────────────────────────


def _q(i: str, **kw: object) -> dict[str, object]:
    base: dict[str, object] = {
        "id": i, "doc": "React", "lang": "en", "kind": "answerable", "question": f"What is thing {i}?",
        "needles": ["thing"], "concept": "thing",
    }
    base.update(kw)
    return base


def test_a_valid_file_loads() -> None:
    qs = p.load_questions({"version": 1, "questions": [
        _q("r1", observed=True),
        _q("n1", doc=None, kind="negative", needles=[], near_topic=True),
    ]})
    assert [q.id for q in qs] == ["r1", "n1"]
    assert qs[0].observed and qs[0].needles == ("thing",) and not qs[0].near_topic
    assert qs[1].doc is None and qs[1].near_topic


@pytest.mark.parametrize(
    ("bad", "expected"),
    [
        ({"version": 2, "questions": []}, "version"),
        ({"version": 1}, "questions"),
        ({"version": 1, "questions": [_q("a"), _q("a")]}, "duplicate"),
        ({"version": 1, "questions": [_q("a", lang="de")]}, "lang"),
        ({"version": 1, "questions": [_q("a", kind="maybe")]}, "kind"),
        ({"version": 1, "questions": [_q("a", needles=[])]}, "needle"),
        ({"version": 1, "questions": [_q("a", doc="Python")]}, "doc"),
        ({"version": 1, "questions": [_q("a", doc=None, kind="negative")]}, "needles"),
        ({"version": 1, "questions": [_q("a", question="   ")]}, "question"),
        ({"version": 1, "questions": [_q("a", question="x" * 501)]}, "question"),
        ({"version": 1, "questions": [_q("a", extra=1)]}, "unknown"),
        ({"version": 1, "questions": [_q("a", needles=["ab"])]}, "needle"),
    ],
)
def test_bad_files_are_refused_with_the_row_named(bad: object, expected: str) -> None:
    with pytest.raises(p.QuestionFileError) as err:
        p.load_questions(bad)
    assert expected in str(err.value)


def test_the_set_needs_the_minimum_counts_and_the_observed_questions() -> None:
    qs = p.load_questions({"version": 1, "questions": [_q("r1")]})
    problems = p.question_set_problems(qs)
    assert any("Java" in x and "en" in x for x in problems)
    assert any("mr" in x for x in problems)
    assert any("negative" in x for x in problems)
    assert any("observed" in x for x in problems)


def test_a_full_set_has_no_problems() -> None:
    rows: list[dict[str, object]] = []
    for doc in ("Java", "React"):
        rows += [_q(f"{doc}-en-{i}", doc=doc) for i in range(25)]
        rows += [_q(f"{doc}-mr-{i}", doc=doc, lang="mr", question=f"गोष्ट {i} काय आहे?") for i in range(5)]
    rows += [_q(f"neg-{i}", doc=None, kind="negative", needles=[]) for i in range(15)]
    rows += [_q("obs-1", observed=True), _q("obs-2", observed=True)]
    assert p.question_set_problems(p.load_questions({"version": 1, "questions": rows})) == []


def test_a_question_file_round_trips_through_json(tmp_path: Path) -> None:
    path = tmp_path / "q.json"
    path.write_text(json.dumps({"version": 1, "questions": [_q("r1")]}), encoding="utf-8")
    assert p.read_question_file(path)[0].id == "r1"


# ── labelling: needles against chunk text (never the retrieval under test) ───────────────────────────


CHUNKS = [
    p.ChunkInfo("c1", "React", 0, "What is React", "React is a JavaScript library for building UIs."),
    p.ChunkInfo("c2", "React", 1, "Virtual DOM", "The   Virtual\nDOM is a lightweight copy of the real DOM."),
    p.ChunkInfo("c3", "Java", 0, "", "Java has a virtual machine (JVM)."),
]


def test_needles_match_case_and_whitespace_insensitively_inside_the_right_document_only() -> None:
    q = p.load_questions({"version": 1, "questions": [_q("v", needles=["virtual dom is", "lightweight COPY"])]})[0]
    assert p.correct_chunks(q, CHUNKS) == {"c2"}
    java = p.load_questions({"version": 1, "questions": [_q("j", doc="Java", needles=["virtual"])]})[0]
    assert p.correct_chunks(java, CHUNKS) == {"c3"}  # the React chunk with "Virtual" does not count


def test_the_heading_counts_as_chunk_text() -> None:
    q = p.load_questions({"version": 1, "questions": [_q("h", needles=["what is react"])]})[0]
    assert p.correct_chunks(q, CHUNKS) == {"c1"}


def test_a_needle_that_matches_nothing_is_reported() -> None:
    q = p.load_questions({"version": 1, "questions": [_q("x", needles=["virtual dom is", "no such text"])]})[0]
    assert p.unmatched_needles(q, CHUNKS) == ["no such text"]


def test_negatives_have_no_correct_chunk() -> None:
    q = p.load_questions({"version": 1, "questions": [_q("n", doc=None, kind="negative", needles=[])]})[0]
    assert p.correct_chunks(q, CHUNKS) == set()


# ── ranks, recall, summaries ─────────────────────────────────────────────────────────────────────────


def test_best_correct_rank_is_one_based_and_none_when_absent() -> None:
    assert p.best_correct_rank(["a", "b", "c"], {"c", "b"}) == 2
    assert p.best_correct_rank(["a", "b"], {"z"}) is None
    assert p.best_correct_rank([], {"a"}) is None


def test_recall_at_k_counts_ranks_within_k() -> None:
    ranks = [1, 2, 4, None, 11]
    assert p.recall_at(ranks, 1) == pytest.approx(0.2)
    assert p.recall_at(ranks, 3) == pytest.approx(0.4)
    assert p.recall_at(ranks, 5) == pytest.approx(0.6)
    assert p.recall_at(ranks, 10) == pytest.approx(0.6)
    assert p.recall_at([], 5) is None


def test_summary_and_distribution() -> None:
    s = p.summary([0.9, 0.7, 0.8])
    assert s is not None
    assert (s.n, s.min, s.median, s.max) == (3, 0.7, 0.8, 0.9)
    assert p.summary([]) is None
    assert p.summary([1.0, 2.0]).median == 1.5  # type: ignore[union-attr]
    d = p.distribution(list(range(1, 11)))  # 1..10
    assert d is not None
    assert (d.n, d.min, d.median, d.p90, d.max) == (10, 1, 5.5, 9, 10)  # p90 by nearest rank
    assert p.distribution([]) is None


def test_threshold_steps_are_0_70_to_0_90_by_0_02() -> None:
    steps = p.threshold_steps()
    assert steps[0] == 0.70 and steps[-1] == 0.90 and len(steps) == 11
    assert steps[7] == 0.84


def test_threshold_table_counts_passes_at_or_above_the_threshold() -> None:
    rows = p.threshold_table([0.85, 0.84, 0.80], [0.86, 0.79], [0.80, 0.84, 0.86])
    assert [(r.threshold, r.answerable_pass, r.negative_pass) for r in rows] == [(0.80, 3, 1), (0.84, 2, 1), (0.86, 0, 1)]
    assert rows[0].answerable_total == 3 and rows[0].negative_total == 2


def test_separation_gap_is_lowest_answerable_minus_highest_negative() -> None:
    s = p.separation([0.85, 0.90], [0.80, 0.83])
    assert s is not None
    assert s.separable and s.gap == pytest.approx(0.02)
    s = p.separation([0.81, 0.90], [0.86, 0.70])
    assert s is not None
    assert not s.separable and s.gap == pytest.approx(-0.05)
    assert s.overlap_answerable == 1 and s.overlap_negative == 1  # 0.81 below 0.86; 0.86 above 0.81
    assert p.separation([], [0.8]) is None


def test_refused_only_by_the_threshold() -> None:
    results = [
        p.RankedResult("a", True, rank=1, top1=0.83),  # correct chunk sent, refused by threshold: counts
        p.RankedResult("b", True, rank=7, top1=0.83),  # correct chunk outside the 6 hits: retrieval, not the threshold
        p.RankedResult("c", True, rank=2, top1=0.85),  # passes
        p.RankedResult("d", True, rank=None, top1=0.70),
        p.RankedResult("n", False, rank=None, top1=0.70),
    ]
    assert p.refused_only_by_threshold(results, threshold=0.84, final_k=6) == ["a"]


# ── answer style ─────────────────────────────────────────────────────────────────────────────────────


def test_answer_style_counts_words_lists_steps_and_labels() -> None:
    text = "React is a library [S1].\n\n- fast [S2]\n- simple\n\n1. install\n2) run [S1][S3]\n"
    s = p.answer_style(text)
    assert s.words == 8  # React is a library / fast / simple / install / run: labels and list markers are not words
    assert (s.bullet_items, s.numbered_items) == (2, 2)
    assert s.has_list and s.has_steps and s.label_count == 4
    plain = p.answer_style("Just one sentence [S1].")
    assert (plain.words, plain.has_list, plain.has_steps) == (3, False, False)


def test_code_blocks_are_counted_but_not_as_lists() -> None:
    s = p.answer_style("Example:\n```java\n- not a list\n1. not a step\n```\n")
    assert s.code_blocks == 1 and not s.has_list and not s.has_steps


# ── the real-model sample: call budget and spacing ───────────────────────────────────────────────────


def test_the_budget_spaces_calls_and_stops_at_the_cap() -> None:
    b = p.CallBudget(max_calls=3, min_spacing_s=25.0)
    assert b.wait_before_next(now=100.0) == 0.0  # the first call waits for nothing
    b.record(now=100.0)
    assert b.wait_before_next(now=110.0) == pytest.approx(15.0)
    assert b.wait_before_next(now=130.0) == 0.0
    b.record(now=130.0, calls=2)  # a question that made two provider calls
    assert b.used == 3 and b.remaining == 0
    with pytest.raises(p.BudgetExhausted):
        b.check_can_call()


def test_the_budget_refuses_loose_limits() -> None:
    with pytest.raises(ValueError):
        p.CallBudget(max_calls=81, min_spacing_s=25.0)
    with pytest.raises(ValueError):
        p.CallBudget(max_calls=80, min_spacing_s=24.9)
    with pytest.raises(ValueError):
        p.CallBudget(max_calls=0, min_spacing_s=25.0)


def test_the_spacing_is_measured_from_the_end_of_the_last_call() -> None:
    b = p.CallBudget(max_calls=80, min_spacing_s=25.0)
    b.record(now=100.0)
    b.finished(now=140.0)  # a slow answer: the next one waits 25 s from here
    assert b.wait_before_next(now=150.0) == pytest.approx(15.0)


@pytest.mark.parametrize(
    ("n", "spacing", "ok"),
    [(12, 25.0, True), (13, 25.0, False), (0, 25.0, False), (5, 10.0, False)],
)
def test_llm_plan_limits(n: int, spacing: float, ok: bool) -> None:
    assert (p.llm_plan_problems(n, spacing) == []) is ok


@pytest.mark.parametrize(
    ("status", "code", "outcomes", "expected"),
    [
        (200, None, ["ok"], None),
        (429, "message_rate_limit_exceeded", [], "http_429"),
        (200, None, ["rate_limited", "ok"], "provider_429"),
        (200, None, ["auth_error"], "llm_auth_failed"),
        (200, "llm_auth_failed", [], "llm_auth_failed"),
        (200, "answer_unavailable", ["timeout"], None),
    ],
)
def test_abort_on_the_first_auth_failure_or_429(status: int, code: str | None, outcomes: list[str], expected: str | None) -> None:
    assert p.abort_reason(status, code, outcomes) == expected


# ── ingestion stats helpers ──────────────────────────────────────────────────────────────────────────


def test_title_placement() -> None:
    assert p.title_placement("Hooks", "Hooks\nuseState keeps state.") == "heading_and_content"
    assert p.title_placement("Hooks", "useState keeps state.") == "heading_only"
    assert p.title_placement("", "useState keeps state.") == "none"


def test_preview_is_short_and_has_no_control_characters() -> None:
    text = "a\x00b‮c " + "word " * 100
    out = p.preview(text)
    assert len(out) <= p.PREVIEW_CHARS and "\x00" not in out and "‮" not in out

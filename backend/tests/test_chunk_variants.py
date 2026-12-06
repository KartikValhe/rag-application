"""
Step 6c-3: the chunking variants of the real-document evaluation (app/scripts/chunk_variants.py). Pure: no database,
no model. Token counts come from the FakeEmbedder (one token per word) or from a sub-word stand-in.

  A  PPTX: slide title (placeholder, else the first short line) as the chunk heading; the repeated category word and
     the trailing slide number leave the text; one chunk per slide.
  B  A, then adjacent slides of one category merged up to about 300 tokens (never above the 380 target).
  C  DOCX: small sibling sections merged under their parent heading up to the 380 target.
"""

from __future__ import annotations

import ast
import math
import pathlib
import re

import pytest

from app.ml.embedder import FakeEmbedder
from app.scripts import chunk_variants as cv
from app.services import chunker
from app.services.chunker import ChunkingConfig, chunk_document
from tests.fixtures.chunk_docs import build_doc, flow_doc, sentence_text
from tests.security.pipeline_assertions import assert_chunks_within_model_limit

COUNT = FakeEmbedder().count_tokens
CFG = ChunkingConfig()


def subword(text: str) -> int:
    return max(1, math.ceil(len(text) / 3)) if text else 0


# ── builders ─────────────────────────────────────────────────────────────────────────────────────────


def slide(n: int, title: str | None, category: str | None, bullets: list[str], *, number: bool = True, placeholder: bool = False):  # type: ignore[no-untyped-def]
    blocks: list[tuple[str, str]] = []
    if title is not None:
        blocks.append(("slide_title" if placeholder else "para", title))
    if category is not None:
        blocks.append(("para", category))
    blocks += [("para", b) for b in bullets]
    if number:
        blocks.append(("para", str(n)))
    return (n, blocks)


def words(prefix: str, n: int) -> str:
    return " ".join(f"{prefix}{i}" for i in range(n))


def deck(specs: list[tuple[str | None, str | None, list[str]]], **kw):  # type: ignore[no-untyped-def]
    return build_doc("pptx", [slide(i, t, c, b, **kw) for i, (t, c, b) in enumerate(specs, start=1)])


FOUR_FOUNDATIONS = [(f"Title {i}", "FOUNDATIONS", [f"point {i} one", f"point {i} two"]) for i in range(1, 5)]


# ── variant names ────────────────────────────────────────────────────────────────────────────────────


def test_variant_names() -> None:
    assert cv.parse_variant("prod") == cv.VariantSpec(None, False)
    assert cv.parse_variant("A") == cv.VariantSpec("A", False)
    assert cv.parse_variant("B") == cv.VariantSpec("B", False)
    assert cv.parse_variant("C") == cv.VariantSpec(None, True)
    assert cv.parse_variant("A+C") == cv.VariantSpec("A", True)
    assert cv.parse_variant("B+C") == cv.VariantSpec("B", True)


@pytest.mark.parametrize("bad", ["", "D", "A+B", "a", "prod+C", "C+C", "A+"])
def test_unknown_variant_names_are_refused(bad: str) -> None:
    with pytest.raises(ValueError):
        cv.parse_variant(bad)


# ── title detection ──────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("text", "ok"),
    [
        ("Why use React?", True),
        ("React at a glance", True),
        ("one two three four five six seven eight nine ten eleven twelve", True),  # 12 words
        ("one two three four five six seven eight nine ten eleven twelve thirteen", False),  # 13 words
        ("This is a sentence.", False),
        ("यह एक वाक्य है।", False),
        ("• a bullet line", False),
        ("- a dash line", False),
        ("12", False),
        ("", False),
        ("   ", False),
        ("Hooks: state and effects!", True),
    ],
)
def test_looks_like_title(text: str, ok: bool) -> None:
    assert cv.looks_like_title(text) is ok


def test_the_placeholder_title_wins_even_when_it_is_long_or_ends_with_a_full_stop() -> None:
    doc = deck([("A long placeholder title that reads like a whole sentence of more than twelve words in a row.", None, ["body one", "body two"])] * 3, number=False, placeholder=True)
    infos = cv.analyse_slides(doc)
    assert all(i.title_source == "placeholder" and i.title.startswith("A long placeholder") for i in infos)


def test_without_a_placeholder_the_first_short_line_is_the_title() -> None:
    infos = cv.analyse_slides(deck(FOUR_FOUNDATIONS))
    assert [i.title for i in infos] == ["Title 1", "Title 2", "Title 3", "Title 4"]
    assert all(i.title_source == "first_line" for i in infos)


def test_only_the_first_line_can_be_the_title() -> None:
    doc = deck([("A long first line that is a whole sentence because it ends with a full stop.", None, ["Short second line", "more"])] * 2)
    infos = cv.analyse_slides(doc)
    assert [i.title for i in infos] == [None, None]  # the second line is not promoted


def test_a_table_row_or_note_is_never_a_title() -> None:
    doc = build_doc("pptx", [(1, [("table_row", "a | b"), ("para", "text here")]), (2, [("notes", "short note"), ("para", "text")])])
    assert [i.title for i in cv.analyse_slides(doc)] == [None, None]


# ── category words and slide numbers ─────────────────────────────────────────────────────────────────


def test_a_short_all_caps_line_on_three_slides_is_a_category() -> None:
    doc = deck(FOUR_FOUNDATIONS)
    assert cv.find_category_words(doc) == frozenset({"FOUNDATIONS"})


def test_a_line_on_two_slides_is_not_a_category() -> None:
    specs = [("T1", "SETUP", ["a b"]), ("T2", "SETUP", ["a b"]), ("T3", None, ["a b"])]
    assert cv.find_category_words(deck(specs)) == frozenset()


def test_mixed_case_long_or_sentence_lines_are_not_categories() -> None:
    specs = [(f"T{i}", c, ["x y"]) for i, c in enumerate(["Setup", "Setup", "Setup", "ONE TWO THREE FOUR FIVE", "ONE TWO THREE FOUR FIVE", "ONE TWO THREE FOUR FIVE", "DONE.", "DONE.", "DONE."], start=1)]
    assert cv.find_category_words(deck(specs)) == frozenset()


def test_an_ampersand_category_is_found() -> None:
    specs = [(f"T{i}", "STATE & HOOKS", ["a b"]) for i in range(3)]
    assert cv.find_category_words(deck(specs)) == frozenset({"STATE & HOOKS"})


def test_category_words_are_stripped_and_recorded() -> None:
    infos = cv.analyse_slides(deck(FOUR_FOUNDATIONS))
    for i in infos:
        assert i.category == "FOUNDATIONS"
        assert all(text != "FOUNDATIONS" for _, text in i.body)


def test_the_slide_number_is_stripped_only_when_it_is_the_last_lone_integer_equal_to_the_index() -> None:
    infos = cv.analyse_slides(deck(FOUR_FOUNDATIONS))
    assert all(i.number_removed and all(text != str(i.n) for _, text in i.body) for i in infos)


def test_a_number_that_is_not_the_index_or_not_last_stays() -> None:
    doc = build_doc(
        "pptx",
        [
            (1, [("para", "Title"), ("para", "step"), ("para", "7")]),  # 7 is not the slide index
            (2, [("para", "Title"), ("para", "2"), ("para", "text after")]),  # 2 is not last
            (3, [("para", "Title"), ("para", "version 3")]),  # not a lone integer
        ],
    )
    infos = cv.analyse_slides(doc)
    assert [i.number_removed for i in infos] == [False, False, False]
    assert ("para", "7") in infos[0].body and ("para", "2") in infos[1].body and ("para", "version 3") in infos[2].body


def test_notes_after_the_number_do_not_hide_it() -> None:
    doc = build_doc("pptx", [(1, [("para", "Title"), ("para", "body text"), ("para", "1"), ("notes", "speaker words")])])
    info = cv.analyse_slides(doc)[0]
    assert info.number_removed and ("notes", "speaker words") in info.body


def test_a_slide_with_only_a_title_keeps_it_as_content() -> None:
    doc = build_doc("pptx", [(1, [("para", "Only a title")]), (2, [("para", "Next"), ("para", "text here")])])
    info = cv.analyse_slides(doc)[0]
    assert info.title == "Only a title" and info.body == [("para", "Only a title")]


# ── variant A end to end ─────────────────────────────────────────────────────────────────────────────


def test_a_gives_one_chunk_per_slide_with_the_title_as_heading_and_clean_text() -> None:
    chunks = cv.chunk_with_variant(deck(FOUR_FOUNDATIONS), COUNT, CFG, "A")
    assert [c.heading_path for c in chunks] == ["Title 1", "Title 2", "Title 3", "Title 4"]
    assert [(c.page_start, c.page_end) for c in chunks] == [(1, 1), (2, 2), (3, 3), (4, 4)]
    for c in chunks:
        assert "FOUNDATIONS" not in c.content
        assert not re.search(r"(^|\n)\d+$", c.content)
        assert "Title" not in c.content
        assert c.content.startswith("point")


def test_prod_variant_is_the_production_chunker() -> None:
    doc = deck(FOUR_FOUNDATIONS)
    assert cv.chunk_with_variant(doc, COUNT, CFG, "prod") == chunk_document(doc, COUNT, CFG)


def test_a_does_not_touch_a_docx_and_c_does_not_touch_a_pptx() -> None:
    d = flow_doc([("heading", "H", 1), ("para", "text one."), ("heading", "I", 1), ("para", "text two.")], kind="docx")
    assert cv.chunk_with_variant(d, COUNT, CFG, "A") == chunk_document(d, COUNT, CFG)
    p = deck(FOUR_FOUNDATIONS)
    assert cv.chunk_with_variant(p, COUNT, CFG, "C") == chunk_document(p, COUNT, CFG)


def test_other_file_kinds_are_untouched_by_every_variant() -> None:
    d = flow_doc([("heading", "H", 1), ("para", "text one."), ("heading", "I", 1), ("para", "text two.")], kind="md")
    for name in ("A", "B", "C", "B+C"):
        assert cv.chunk_with_variant(d, COUNT, CFG, name) == chunk_document(d, COUNT, CFG)


# ── variant B ────────────────────────────────────────────────────────────────────────────────────────


def _b(specs, count=COUNT):  # type: ignore[no-untyped-def]
    return cv.chunk_with_variant(deck(specs), count, CFG, "B")


def test_b_merges_adjacent_slides_of_one_category_up_to_the_floor() -> None:
    specs = [(f"Title {i}", "SETUP", [words(f"s{i}w", 140)]) for i in range(1, 5)]  # 140 + title tokens each
    chunks = _b(specs)
    # slide 1 (142 tokens) + slide 2 = 284 < 300, so slide 3 would be tried but 284 + 142 > 380: pairs
    assert [(c.page_start, c.page_end) for c in chunks] == [(1, 2), (3, 4)]


def test_b_never_merges_across_a_category_change() -> None:
    specs = [("T1", "ONE", ["a b c"]), ("T2", "ONE", ["a b c"]), ("T3", "ONE", ["a b c"]), ("T4", "TWO", ["a b c"]), ("T5", "TWO", ["a b c"]), ("T6", "TWO", ["a b c"])]
    chunks = _b(specs)
    assert [(c.page_start, c.page_end) for c in chunks] == [(1, 3), (4, 6)]


def test_b_never_merges_a_slide_with_a_category_into_one_without() -> None:
    specs = [("Cover", None, ["x y"]), ("T2", "ONE", ["a b"]), ("T3", "ONE", ["a b"]), ("T4", "ONE", ["a b"])]
    chunks = _b(specs)
    assert (chunks[0].page_start, chunks[0].page_end) == (1, 1)
    assert (chunks[1].page_start, chunks[1].page_end) == (2, 4)


def test_b_merged_chunk_shows_the_range_and_keeps_each_title_as_a_first_line() -> None:
    specs = [("Alpha", "ONE", ["first body"]), ("Beta", "ONE", ["second body"]), ("Gamma", "ONE", ["third body"])]
    (c,) = _b(specs)
    assert c.heading_path == "Slides 1-3: Alpha"
    assert (c.page_start, c.page_end) == (1, 3)
    assert c.content.split("\n") == ["Alpha", "first body", "Beta", "second body", "Gamma", "third body"]


def test_b_a_single_slide_group_looks_like_variant_a() -> None:
    specs = [("Alpha", "ONE", [words("a", 200)]), ("Beta", "ONE", [words("b", 200)]), ("Gamma", "ONE", [words("c", 200)])]
    chunks = _b(specs)  # 200 + 200 > 380: every slide stays alone
    assert [c.heading_path for c in chunks] == ["Alpha", "Beta", "Gamma"]
    assert chunks[0].content.startswith("a0") and "Alpha" not in chunks[0].content


def test_b_never_goes_above_the_target_and_the_embedded_text_fits_the_model() -> None:
    specs = [(f"Title {i}", "ONE", [words(f"p{i}w", 90 + (i * 37) % 120)]) for i in range(1, 30)]
    chunks = cv.chunk_with_variant(deck(specs), COUNT, CFG, "B")
    assert max(c.token_count for c in chunks) <= CFG.target_tokens
    assert_chunks_within_model_limit(chunks, COUNT, CFG)
    # a sub-word tokenizer does not add up: the production packer itself may pass the target by a few tokens
    # (it measures the real text against the hard maximum), so only the hard bounds are asserted here
    small = [(f"Title {i}", "ONE", [words(f"p{i}w", 20 + (i * 7) % 40)]) for i in range(1, 30)]
    chunks = cv.chunk_with_variant(deck(small), subword, CFG, "B")
    assert_chunks_within_model_limit(chunks, subword, CFG)
    merged = [c for c in chunks if c.page_start != c.page_end]
    assert merged and max(c.token_count for c in merged) <= CFG.target_tokens


def test_b_keeps_every_word_of_every_slide_except_the_stripped_ones() -> None:
    specs = [(f"Title {i}", "ONE", [f"alpha{i} beta{i}", f"gamma{i}"]) for i in range(1, 8)]
    text = " ".join(c.content for c in _b(specs))
    for i in range(1, 8):
        for w in (f"Title {i}", f"alpha{i}", f"beta{i}", f"gamma{i}"):
            assert w in text
    assert "ONE" not in text.split()


def test_b_a_slide_over_the_target_alone_is_still_split_by_the_chunker_and_bounded() -> None:
    specs = [("Big", "ONE", [sentence_text(900)]), ("Small", "ONE", ["tiny body"])]
    chunks = _b(specs)
    assert all(c.token_count <= CFG.max_tokens for c in chunks)
    assert_chunks_within_model_limit(chunks, COUNT, CFG)


# ── variant C ────────────────────────────────────────────────────────────────────────────────────────


def docx(*parts: tuple[str, int | None, str]):  # type: ignore[no-untyped-def]
    """('heading', level, text) or ('para', None, text) triples."""
    blocks = [(t, text, level) if t == "heading" else (t, text) for t, level, text in parts]
    return flow_doc(blocks, kind="docx")  # type: ignore[arg-type]


def sec(level: int, title: str, n_words: int, tag: str):  # type: ignore[no-untyped-def]
    return [("heading", level, title), ("para", None, words(tag, n_words) + ".")]


def test_c_merges_small_siblings_under_their_parent_and_keeps_each_heading_as_a_first_line() -> None:
    d = docx(
        ("heading", 1, "Chapter"),
        *sec(2, "One", 60, "a"),
        *sec(2, "Two", 60, "b"),
        *sec(2, "Three", 60, "c"),
    )
    (c,) = cv.chunk_with_variant(d, COUNT, CFG, "C")
    assert c.heading_path == "Chapter"
    lines = c.content.split("\n")
    assert lines[0] == "One" and "Two" in lines and "Three" in lines
    assert c.token_count <= CFG.target_tokens


def test_c_does_not_merge_sections_with_different_parents() -> None:
    d = docx(
        ("heading", 1, "Ch1"), *sec(2, "A", 50, "a"),
        ("heading", 1, "Ch2"), *sec(2, "B", 50, "b"),
    )
    chunks = cv.chunk_with_variant(d, COUNT, CFG, "C")
    assert [c.heading_path for c in chunks] == ["Ch1 > A", "Ch2 > B"]


def test_c_a_small_chapter_intro_merges_with_its_first_children() -> None:
    d = docx(
        ("heading", 1, "Chapter"), ("para", None, "Short intro text here."),
        *sec(2, "First", 50, "a"),
        *sec(2, "Second", 50, "b"),
    )
    (c,) = cv.chunk_with_variant(d, COUNT, CFG, "C")
    assert c.heading_path == "Chapter"
    assert c.content.split("\n")[0] == "Chapter"  # the intro keeps its own heading line
    assert "First" in c.content and "Second" in c.content


def test_c_never_merges_two_sections_that_are_both_large() -> None:
    d = docx(("heading", 1, "Ch"), *sec(2, "A", 160, "a"), *sec(2, "B", 160, "b"))
    chunks = cv.chunk_with_variant(d, COUNT, CFG, "C")
    assert [c.heading_path for c in chunks] == ["Ch > A", "Ch > B"]


def test_c_stops_at_the_target_and_starts_a_new_group() -> None:
    d = docx(("heading", 1, "Ch"), *[x for i in range(6) for x in sec(2, f"S{i}", 120, f"s{i}w")])
    chunks = cv.chunk_with_variant(d, COUNT, CFG, "C")
    assert len(chunks) >= 2
    assert max(c.token_count for c in chunks) <= CFG.target_tokens
    assert all(c.heading_path == "Ch" for c in chunks)


def test_c_a_small_section_next_to_a_big_one_joins_it_when_it_fits() -> None:
    d = docx(("heading", 1, "Ch"), *sec(2, "A", 200, "a"), *sec(2, "B", 100, "b"))
    (c,) = cv.chunk_with_variant(d, COUNT, CFG, "C")
    assert c.token_count <= CFG.target_tokens and "A" in c.content.split("\n") and "B" in c.content.split("\n")


def test_c_text_before_the_first_heading_stays_alone() -> None:
    d = docx(("para", None, "Front matter words."), ("heading", 1, "H"), ("para", None, "Body words."))
    chunks = cv.chunk_with_variant(d, COUNT, CFG, "C")
    assert [c.heading_path for c in chunks] == ["", "H"]


def test_c_top_level_siblings_use_the_first_heading_when_there_is_no_parent() -> None:
    d = docx(("heading", 1, "First"), ("para", None, "one two three."), ("heading", 1, "Second"), ("para", None, "four five six."))
    (c,) = cv.chunk_with_variant(d, COUNT, CFG, "C")
    assert c.heading_path == "First"
    assert c.content.split("\n") == ["First", "one two three.", "Second", "four five six."]


def test_c_merged_chunks_stay_inside_the_model_limit_with_a_long_heading() -> None:
    long_heading = " ".join(["विद्यार्थी"] * 30)
    d = docx(("heading", 1, long_heading), *[x for i in range(8) for x in sec(2, f"S{i}", 80, f"w{i}x")])
    for count in (COUNT, subword):
        chunks = cv.chunk_with_variant(d, count, CFG, "C")
        assert_chunks_within_model_limit(chunks, count, CFG)


def test_c_without_small_sections_equals_production() -> None:
    d = docx(("heading", 1, "Ch"), *sec(2, "A", 200, "a"), *sec(2, "B", 220, "b"), *sec(2, "C", 300, "c"))
    assert cv.chunk_with_variant(d, COUNT, CFG, "C") == chunk_document(d, COUNT, CFG)


def test_c_keeps_all_words_and_adds_nothing_but_the_heading_lines() -> None:
    d = docx(("heading", 1, "Ch"), *sec(2, "A", 40, "a"), *sec(2, "B", 40, "b"), *sec(2, "C", 40, "c"))
    out = " ".join(c.content for c in cv.chunk_with_variant(d, COUNT, CFG, "C")).split()
    for tag in "abc":
        assert sum(1 for w in out if w.startswith(tag) and w[1:].rstrip(".").isdigit()) == 40


# ── no state between documents, no cross-document text ───────────────────────────────────────────────


def test_two_documents_never_share_text_and_the_result_is_repeatable() -> None:
    d1 = deck([(f"Alpha {i}", "ONE", [f"alphabody{i}"]) for i in range(1, 5)])
    d2 = deck([(f"Omega {i}", "ONE", [f"omegabody{i}"]) for i in range(1, 5)])
    first = cv.chunk_with_variant(d1, COUNT, CFG, "B")
    second = cv.chunk_with_variant(d2, COUNT, CFG, "B")
    again = cv.chunk_with_variant(d1, COUNT, CFG, "B")
    assert first == again
    assert all("omega" not in (c.content + c.heading_path).lower() for c in first)
    assert all("alpha" not in (c.content + c.heading_path).lower() for c in second)


# ── numbers about the shaping (for the report) ───────────────────────────────────────────────────────


def test_shape_stats_count_slides_titles_categories_and_numbers() -> None:
    doc = deck(FOUR_FOUNDATIONS)
    stats = cv.shape_stats(doc, COUNT, "A")
    assert stats == {"file_kind": "pptx", "slides": 4, "slides_with_title": 4, "title_from_placeholder": 0, "title_from_first_line": 4,
                     "category_words": ["FOUNDATIONS"], "slides_with_category_removed": 4, "slide_numbers_removed": 4}


def test_shape_stats_for_docx_count_sections_and_groups() -> None:
    d = docx(("heading", 1, "Ch"), *sec(2, "A", 40, "a"), *sec(2, "B", 40, "b"), *sec(2, "C", 200, "c"))
    stats = cv.shape_stats(d, COUNT, "C")
    assert stats["file_kind"] == "docx" and stats["sections"] == 3 and stats["merged_groups"] == 1 and stats["sections_merged"] == 3


# ── the variant is a script switch only ──────────────────────────────────────────────────────────────


def test_applied_patches_the_chunker_inside_the_block_and_restores_it() -> None:
    original = chunker.chunk_document
    doc = deck(FOUR_FOUNDATIONS)
    with cv.applied("A"):
        assert chunker.chunk_document is not original
        assert [c.heading_path for c in chunker.chunk_document(doc, COUNT, CFG)] == ["Title 1", "Title 2", "Title 3", "Title 4"]
    assert chunker.chunk_document is original


def test_applied_restores_the_chunker_after_an_error() -> None:
    original = chunker.chunk_document
    with pytest.raises(RuntimeError), cv.applied("B"):
        raise RuntimeError("boom")
    assert chunker.chunk_document is original


def test_applied_prod_changes_nothing() -> None:
    original = chunker.chunk_document
    with cv.applied("prod"):
        assert chunker.chunk_document is original


def test_applied_collects_the_numbers_of_every_document_it_chunks() -> None:
    sink: list[dict[str, object]] = []
    with cv.applied("A", sink=sink):
        chunker.chunk_document(deck(FOUR_FOUNDATIONS), COUNT, CFG)
    assert len(sink) == 1 and sink[0]["slides"] == 4


def test_an_unknown_variant_is_refused_before_anything_is_patched() -> None:
    original = chunker.chunk_document
    with pytest.raises(ValueError), cv.applied("Z"):
        pass
    assert chunker.chunk_document is original


@pytest.mark.security
def test_the_environment_cannot_choose_a_variant(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("CHUNK_VARIANT", "CHUNKER_VARIANT", "CHUNKING_VARIANT", "EVAL_CHUNK_VARIANT"):
        monkeypatch.setenv(name, "B+C")
    doc = deck(FOUR_FOUNDATIONS)
    assert chunk_document(doc, COUNT, CFG) == chunk_document(doc, COUNT, CFG)
    assert all(c.heading_path == "" for c in chunk_document(doc, COUNT, CFG))  # production: no title heading


@pytest.mark.security
def test_no_module_outside_the_scripts_imports_the_variants() -> None:
    root = pathlib.Path(__file__).resolve().parents[1] / "app"
    offenders = []
    for path in root.rglob("*.py"):
        rel = path.relative_to(root).parts
        if rel[0] == "scripts":
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            names = [a.name for a in node.names] if isinstance(node, ast.Import | ast.ImportFrom) else []
            module = getattr(node, "module", "") or ""
            if "chunk_variants" in module or any("chunk_variants" in n for n in names):
                offenders.append(str(path))
    assert offenders == []


# ── the revised variant (S and L): a category in the same slot on most slides, and a lighter DOCX merge ──────────


def test_variant_letters_s_and_l() -> None:
    assert cv.parse_variant("A+S") == cv.VariantSpec("A", False, slot=True)
    assert cv.parse_variant("B+S+L") == cv.VariantSpec("B", True, slot=True, light=True)
    assert cv.parse_variant("A+S+L") == cv.VariantSpec("A", True, slot=True, light=True)
    assert cv.parse_variant("L") == cv.VariantSpec(None, True, light=True)


@pytest.mark.parametrize("bad", ["S", "S+C", "L+C", "S+L", "A+S+S"])
def test_s_needs_a_slide_variant_and_l_replaces_c(bad: str) -> None:
    with pytest.raises(ValueError):
        cv.parse_variant(bad)


def _slot_deck():  # type: ignore[no-untyped-def]
    # four slides with a category in the slot after the title; only FOUNDATIONS repeats three times
    specs = [("T1", "FOUNDATIONS", ["a b"]), ("T2", "FOUNDATIONS", ["a b"]), ("T3", "FOUNDATIONS", ["a b"]), ("T4", "SETUP", ["a b"]), ("T5", "END", ["a b"])]
    return deck(specs)


def test_without_s_a_category_that_repeats_fewer_than_three_times_stays() -> None:
    infos = cv.analyse_slides(_slot_deck())
    assert [i.category for i in infos] == ["FOUNDATIONS"] * 3 + [None, None]
    assert ("para", "SETUP") in infos[3].body


def test_with_s_a_slot_category_goes_even_when_it_is_alone() -> None:
    infos = cv.analyse_slides(_slot_deck(), slot=True)
    assert [i.category for i in infos] == ["FOUNDATIONS"] * 3 + ["SETUP", "END"]
    assert all(("para", "SETUP") not in i.body and ("para", "END") not in i.body for i in infos)


def test_s_does_nothing_when_the_slot_line_is_not_on_most_slides() -> None:
    specs = [("T1", "ONE", ["a b"]), ("T2", "ONE", ["a b"]), ("T3", "ONE", ["a b"]), ("T4", None, ["x y"]), ("T5", None, ["x y"]), ("T6", None, ["x y"]), ("T7", "LONELY", ["a b"])]
    infos = cv.analyse_slides(deck(specs), slot=True)  # 4 of 7 slides have a slot line, but see the next test for the 50 percent line
    assert infos[6].category == "LONELY"  # 4 of 7 is above half
    specs2 = [(f"T{i}", None, ["x y"]) for i in range(1, 8)] + [("T8", "LONELY", ["a b"])]
    infos2 = cv.analyse_slides(deck(specs2), slot=True)
    assert infos2[7].category is None and ("para", "LONELY") in infos2[7].body


def test_s_only_looks_at_the_slot_after_the_title() -> None:
    specs = [(f"T{i}", "ONE", ["a b", f"DEEP LINE {i}"]) for i in range(1, 5)]
    infos = cv.analyse_slides(deck(specs), slot=True)
    assert all(("para", f"DEEP LINE {i.n}") in i.body for i in infos)


def test_a_slot_line_with_a_sentence_end_or_lower_case_is_not_a_category() -> None:
    specs = [(f"T{i}", c, ["a b"]) for i, c in enumerate(["Mixed Case", "ALL CAPS DONE.", "Another one", "Plain"], start=1)]
    infos = cv.analyse_slides(deck(specs), slot=True)
    assert all(i.category is None for i in infos)


def test_light_merge_only_joins_tiny_sections_up_to_200_tokens() -> None:
    d = docx(("heading", 1, "Ch"), *sec(2, "A", 40, "a"), *sec(2, "B", 40, "b"), *sec(2, "C", 120, "c"), *sec(2, "D", 100, "d"))
    heavy = cv.chunk_with_variant(d, COUNT, CFG, "C")
    light = cv.chunk_with_variant(d, COUNT, CFG, "L")
    assert len(light) > len(heavy)  # C joins everything that fits, L only the tiny ones
    assert max(c.token_count for c in light) <= cv.LIGHT_CAP_TOKENS
    assert any("A" in c.content.split("\n") and "B" in c.content.split("\n") for c in light)  # the two tiny ones joined
    # sections of 100 and 120 tokens are not tiny: they stay on their own
    assert any(c.heading_path == "Ch > C" for c in light) and any(c.heading_path == "Ch > D" for c in light)


def test_light_merge_never_joins_two_sections_that_are_both_over_the_small_line() -> None:
    d = docx(("heading", 1, "Ch"), *sec(2, "A", 90, "a"), *sec(2, "B", 90, "b"))
    assert [c.heading_path for c in cv.chunk_with_variant(d, COUNT, CFG, "L")] == ["Ch > A", "Ch > B"]


def test_shape_stats_name_the_rules_in_use() -> None:
    doc = _slot_deck()
    stats = cv.shape_stats(doc, COUNT, "A+S")
    assert stats["slides_with_category_removed"] == 5


# ── gaps found by the break-and-restore check ────────────────────────────────────────────────────────


def test_b_a_group_that_reached_the_floor_stops_growing_even_if_one_more_slide_would_fit() -> None:
    specs = [("Big", "ONE", [words("a", 309)]), ("Small", "ONE", [words("b", 40)]), ("Tail", "ONE", ["x y z"])]
    chunks = _b(specs)
    # slide 1 alone is 310 tokens (title included): over the 300 floor, so slide 2 (310 + 41 = 351 < 380) is NOT added
    assert (chunks[0].page_start, chunks[0].page_end) == (1, 1)
    assert (chunks[1].page_start, chunks[1].page_end) == (2, 3)


def test_c_never_forms_a_group_above_the_target_before_the_packer_sees_it() -> None:
    d = docx(("heading", 1, "Ch"), *[x for i in range(6) for x in sec(2, f"S{i}", 120, f"s{i}w")])
    sections = cv.docx_sections(d, COUNT, CFG)
    assert len(sections) >= 2
    for s in sections:
        assert COUNT("\n".join(text for text, _ in s.blocks)) <= CFG.target_tokens


def test_l_stops_at_200_tokens_where_c_would_go_on() -> None:
    d = docx(("heading", 1, "Ch"), *sec(2, "A", 70, "a"), *sec(2, "B", 70, "b"), *sec(2, "C", 70, "c"))
    assert len(cv.chunk_with_variant(d, COUNT, CFG, "C")) == 1
    light = cv.chunk_with_variant(d, COUNT, CFG, "L")
    assert len(light) == 2 and max(c.token_count for c in light) <= cv.LIGHT_CAP_TOKENS

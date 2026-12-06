"""
app/scripts/chunk_variants.py
─────────────────────────────
The chunking variants of the real-document evaluation (step 6c-3). SCRIPT ONLY: nothing under app/ outside
app/scripts imports this module, and the variant is chosen by the `--chunk-variant` argument of
app.scripts.eval_corpus, never by an environment variable, a setting or a request field
(tests/test_chunk_variants.py checks all three).

A variant is a "+"-joined set of letters (or "prod", the production chunker):

  A  PPTX. The slide title (the title placeholder, else the first short line: at most 12 words and no sentence-ending
     full stop) becomes the chunk heading. The category word (a short all-caps single line that repeats on at least
     3 slides) and the trailing slide number (a lone integer equal to the slide index, the last line before the
     notes) leave the chunk text. One chunk per slide.
  B  PPTX. As A, then adjacent slides of the same category are merged into one chunk until the chunk reaches about
     300 tokens, never above the 380-token target and never across a category change. The heading shows the slide
     range ("Slides 2-3: <first title>"), the page range of the chunk is the slide range, and every slide's title is
     the first line of its part. A group of one slide looks like A.
  C  DOCX. Small sibling sections (under about 150 tokens) are merged into a neighbour under the same parent heading
     up to the 380-token target. A small chapter intro may join its first sub-sections. Every merged section's own
     heading is the first line of its part; the chunk heading is the parent (or, with no parent, the first heading).

Revised variant (proposed after the first round, same module, measured on retrieval only):
  S  with A or B: a category word is also an all-caps short line that sits right after the title when at least half
     of the slides have such a line there (so a category that repeats fewer than 3 times is removed too).
  L  DOCX, instead of C: only tiny sections (under 80 tokens) are merged, up to 200 tokens.

A and B exclude each other (C and L too). The shaped sections go through the production packer (chunker._Chunker), so every chunk is
measured on the text that is embedded and stays inside the model's input length. A document is shaped on its own: no
state is kept between documents. Other file kinds go through the production chunker untouched.

`applied(name)` patches chunker.chunk_document for one `with` block (the worker looks it up at call time) and puts it
back when the block ends, whatever happens inside it. It has an effect only inside the evaluation process that opens it.
"""

from __future__ import annotations

from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any, Final

from app.services import chunker
from app.services.chunker import PASSAGE_RESERVED_TOKENS, ChunkingConfig, CountTokens, TextChunk
from app.services.parsed_document import ParsedDocument

_PRODUCTION = chunker.chunk_document  # captured at import, before any patch

TITLE_MAX_WORDS: Final = 12
CATEGORY_MIN_SLIDES: Final = 3
CATEGORY_MAX_WORDS: Final = 4
CATEGORY_MAX_CHARS: Final = 40
SLIDE_MERGE_FLOOR_TOKENS: Final = 300  # a slide group stops growing once it holds this much
DOCX_SMALL_TOKENS: Final = 150  # a section under this is "small" and is merged into a neighbour
_SENTENCE_ENDS: Final = (".", "।", "॥")
_BULLETS: Final = "•●▪◦‣·■□➢➤✓-–—*"
SLOT_MIN_SHARE: Final = 0.5  # S: this share of the slides must have a category-like line right after the title
LIGHT_SMALL_TOKENS: Final = 80  # L: a section under this is merged
LIGHT_CAP_TOKENS: Final = 200  # L: a merged chunk stays under this
_VALID_LETTERS: Final = ("A", "B", "C", "S", "L")


@dataclass(frozen=True)
class VariantSpec:
    pptx: str | None  # "A", "B" or None
    docx: bool  # variant C, or L when `light`
    slot: bool = False  # S: the category in the slot after the title
    light: bool = False  # L: the lighter DOCX merge


def parse_variant(name: str) -> VariantSpec:
    """'prod', or a '+' mix of A, B, C, S, L (A and B not together, C and L not together, S needs A or B)."""
    if name == "prod":
        return VariantSpec(None, False)
    parts = name.split("+")
    bad = (
        any(p not in _VALID_LETTERS for p in parts)
        or len(set(parts)) != len(parts)
        or ("A" in parts and "B" in parts)
        or ("C" in parts and "L" in parts)
        or ("S" in parts and "A" not in parts and "B" not in parts)
    )
    if bad:
        raise ValueError(
            f"unknown chunk variant {name!r}; use prod or a mix of A, B, C, S, L "
            "(A and B do not combine, C and L do not combine, S needs A or B)"
        )
    return VariantSpec("A" if "A" in parts else "B" if "B" in parts else None, "C" in parts or "L" in parts, "S" in parts, "L" in parts)


def _spec(variant: str | VariantSpec) -> VariantSpec:
    return variant if isinstance(variant, VariantSpec) else parse_variant(variant)


@dataclass(frozen=True)
class Section:
    """What the packer receives: a heading stack (texts, outermost first) and the blocks under it as (text, page)."""

    heading: tuple[str, ...]
    blocks: tuple[tuple[str, int | None], ...]


# ── slides ──────────────────────────────────────────────────────────────────────────────────────────


def looks_like_title(text: str) -> bool:
    """A short line that is not a sentence: at most 12 words, no sentence-ending full stop, not a bullet, not a number."""
    t = text.strip()
    if not t or len(t.split()) > TITLE_MAX_WORDS:
        return False
    return not (t.endswith(_SENTENCE_ENDS) or t[0] in _BULLETS or t.isdigit())


def is_category_candidate(text: str) -> bool:
    """A short all-caps single line (letters with no lower case), at most 4 words, not a sentence."""
    t = text.strip()
    return (
        t == text
        and "\n" not in t
        and t.isupper()
        and len(t) <= CATEGORY_MAX_CHARS
        and len(t.split()) <= CATEGORY_MAX_WORDS
        and not t.endswith(_SENTENCE_ENDS)
    )


def find_category_words(document: ParsedDocument) -> frozenset[str]:
    """All-caps short lines that appear (as a whole paragraph) on at least 3 different slides."""
    if document.file_kind != "pptx":
        return frozenset()
    slides_with: dict[str, int] = {}
    for page in document.pages:
        for text in {b.text for b in page.blocks if b.t == "para" and is_category_candidate(b.text)}:
            slides_with[text] = slides_with.get(text, 0) + 1
    return frozenset(t for t, n in slides_with.items() if n >= CATEGORY_MIN_SLIDES)


@dataclass
class SlideInfo:
    n: int
    title: str | None
    title_source: str | None  # "placeholder" | "first_line" | None
    category: str | None
    body: list[tuple[str, str]]  # (block type, text) without the title, the category word and the slide number
    number_removed: bool
    title_in_body: bool  # a slide with nothing but its title keeps the title as content too


def _slot_categories(document: ParsedDocument) -> frozenset[str]:
    """Variant S: the category-like lines that sit right after the title, when at least half of the slides have one."""
    if document.file_kind != "pptx":
        return frozenset()
    slots: list[str] = []
    for page in document.pages:
        blocks = page.blocks
        first_ok = bool(blocks) and (
            (blocks[0].t == "slide_title" and bool(blocks[0].text.strip()))
            or (blocks[0].t == "para" and looks_like_title(blocks[0].text))
        )
        if first_ok and len(blocks) > 1 and blocks[1].t == "para" and is_category_candidate(blocks[1].text):
            slots.append(blocks[1].text)
    return frozenset(slots) if len(slots) >= SLOT_MIN_SHARE * len(document.pages) else frozenset()


def analyse_slides(document: ParsedDocument, *, slot: bool = False) -> list[SlideInfo]:
    categories = find_category_words(document)
    if slot:
        categories = categories | _slot_categories(document)
    infos: list[SlideInfo] = []
    for page in document.pages:
        kept: list[tuple[str, str]] = []
        category: str | None = None
        for b in page.blocks:
            if b.t == "para" and b.text in categories:
                category = category or b.text
            else:
                kept.append((b.t, b.text))
        number_removed = False
        last = max((i for i, (t, _) in enumerate(kept) if t != "notes"), default=None)
        if last is not None and kept[last][0] == "para" and kept[last][1].strip() == str(page.n):
            del kept[last]
            number_removed = True
        title: str | None = None
        source: str | None = None
        if kept and kept[0][0] == "slide_title":
            placeholder = kept.pop(0)[1].strip()
            if placeholder:
                title, source = placeholder, "placeholder"
        if title is None and kept and kept[0][0] == "para" and looks_like_title(kept[0][1]):
            title, source = kept.pop(0)[1].strip(), "first_line"
        body = kept
        title_in_body = False
        if not body and title:
            body = [("para", title)]
            title_in_body = True
        infos.append(SlideInfo(page.n, title, source, category, body, number_removed, title_in_body))
    return infos


def _budget(heading: Sequence[str], count: CountTokens, cfg: ChunkingConfig) -> int:
    """The content tokens the production packer allows next to this heading (the same formula as chunker._pack)."""
    head = chunker.cap_heading_path(list(heading), count) if heading else ""
    head_tokens = (count(head) + 1) if head else 0
    limit = min(cfg.max_tokens, cfg.model_max_tokens - PASSAGE_RESERVED_TOKENS - head_tokens)
    return min(cfg.target_tokens, limit)


def _slide_lines(info: SlideInfo, *, with_title: bool) -> list[str]:
    lines = [text for _, text in info.body]
    if with_title and info.title and not info.title_in_body:
        lines.insert(0, info.title)
    return lines


def _slide_heading(group: Sequence[SlideInfo]) -> tuple[str, ...]:
    first = group[0]
    if len(group) == 1:
        return (first.title,) if first.title else ()
    head = f"Slides {first.n}-{group[-1].n}"
    return (f"{head}: {first.title}",) if first.title else (head,)


def _slide_section(group: Sequence[SlideInfo]) -> Section:
    if len(group) == 1:
        info = group[0]
        return Section(_slide_heading(group), tuple((text, info.n) for _, text in info.body))
    blocks: list[tuple[str, int | None]] = []
    for info in group:
        blocks += [(line, info.n) for line in _slide_lines(info, with_title=True)]
    return Section(_slide_heading(group), tuple(blocks))


def slide_groups(infos: Sequence[SlideInfo], count: CountTokens, cfg: ChunkingConfig, *, merge: bool) -> list[list[SlideInfo]]:
    if not merge:
        return [[i] for i in infos]
    groups: list[list[SlideInfo]] = []
    index = 0
    while index < len(infos):
        group = [infos[index]]
        index += 1

        def tokens(g: Sequence[SlideInfo]) -> int:
            return count("\n".join(line for i in g for line in _slide_lines(i, with_title=True)))

        while index < len(infos) and infos[index].category == group[0].category:
            if tokens(group) >= SLIDE_MERGE_FLOOR_TOKENS:
                break
            candidate = [*group, infos[index]]
            if tokens(candidate) > _budget(_slide_heading(candidate), count, cfg):
                break
            group = candidate
            index += 1
        groups.append(group)
    return groups


def pptx_sections(document: ParsedDocument, mode: str, count: CountTokens, cfg: ChunkingConfig, *, slot: bool = False) -> list[Section]:
    groups = slide_groups(analyse_slides(document, slot=slot), count, cfg, merge=mode == "B")
    return [_slide_section(g) for g in groups]


# ── DOCX ────────────────────────────────────────────────────────────────────────────────────────────


@dataclass
class _Raw:
    path: tuple[str, ...]  # the heading stack above and including the section's own heading
    blocks: list[tuple[str, int | None]]

    @property
    def own(self) -> str | None:
        return self.path[-1] if self.path else None


def _raw_sections(document: ParsedDocument) -> list[_Raw]:
    """The sections of the document exactly as the production chunker cuts them: a heading ends the one before it."""
    out: list[_Raw] = []
    stack: list[tuple[int, str]] = []
    blocks: list[tuple[str, int | None]] = []

    def flush() -> None:
        nonlocal blocks
        if blocks:
            out.append(_Raw(tuple(t for _, t in stack), blocks))
        blocks = []

    for page in document.pages:
        for block in page.blocks:
            if block.t == "heading":
                flush()
                level = block.level or 1
                while stack and stack[-1][0] >= level:
                    stack.pop()
                stack.append((level, block.text))
            elif block.t == "slide_title":
                flush()
                stack = [(1, block.text)]
            else:
                blocks.append((block.text, None))
    flush()
    return out


def _lines(raw: _Raw, *, with_heading: bool) -> list[str]:
    head = [raw.own] if (with_heading and raw.own) else []
    return head + [text for text, _ in raw.blocks]


def docx_groups(
    raws: Sequence[_Raw], count: CountTokens, cfg: ChunkingConfig, *, light: bool = False
) -> list[tuple[tuple[str, ...], list[_Raw]]]:
    """(heading stack, members) for every output chunk group, in document order."""
    small = LIGHT_SMALL_TOKENS if light else DOCX_SMALL_TOKENS
    body = {id(r): count("\n".join(_lines(r, with_heading=False))) for r in raws}
    groups: list[tuple[tuple[str, ...], list[_Raw]]] = []
    index = 0
    while index < len(raws):
        first = raws[index]
        index += 1
        group = [first]
        anchor = first.path[:-1]
        while first.path and index < len(raws):
            nxt = raws[index]
            if not nxt.path:
                break
            if nxt.path[:-1] == anchor:
                new_anchor = anchor
            elif len(group) == 1 and nxt.path[:-1] == first.path:
                new_anchor = first.path  # a chapter intro joins its first sub-sections
            else:
                break
            group_tokens = sum(body[id(r)] for r in group)
            if group_tokens >= small and body[id(nxt)] >= small:
                break
            candidate = [*group, nxt]
            heading = new_anchor or first.path
            content = "\n".join(line for r in candidate for line in _lines(r, with_heading=True))
            limit = _budget(heading, count, cfg)
            if count(content) > (min(limit, LIGHT_CAP_TOKENS) if light else limit):
                break
            group, anchor = candidate, new_anchor
            index += 1
        heading = (anchor or first.path) if len(group) > 1 else first.path
        groups.append((heading, group))
    return groups


def docx_sections(document: ParsedDocument, count: CountTokens, cfg: ChunkingConfig, *, light: bool = False) -> list[Section]:
    out: list[Section] = []
    for heading, members in docx_groups(_raw_sections(document), count, cfg, light=light):
        if len(members) == 1:
            out.append(Section(heading, tuple(members[0].blocks)))
            continue
        blocks: list[tuple[str, int | None]] = []
        for raw in members:
            if raw.own:
                blocks.append((raw.own, None))
            blocks += raw.blocks
        out.append(Section(heading, tuple(blocks)))
    return out


# ── running ─────────────────────────────────────────────────────────────────────────────────────────


def chunks_from_sections(sections: Sequence[Section], count: CountTokens, cfg: ChunkingConfig) -> list[TextChunk]:
    """Pack sections with the production packer (one section never flows into the next)."""
    packer = chunker._Chunker(count, cfg)  # noqa: SLF001 (the same package family; this module is script-only)
    for section in sections:
        packer._stack = [(1, text) for text in section.heading]  # noqa: SLF001
        for text, page in section.blocks:
            packer._add_block(text, page)  # noqa: SLF001
        packer._end_section()  # noqa: SLF001
    return packer.chunks


def _sections_for(document: ParsedDocument, spec: VariantSpec, count: CountTokens, cfg: ChunkingConfig) -> list[Section] | None:
    if document.file_kind == "pptx" and spec.pptx:
        return pptx_sections(document, spec.pptx, count, cfg, slot=spec.slot)
    if document.file_kind == "docx" and spec.docx:
        return docx_sections(document, count, cfg, light=spec.light)
    return None


def chunk_with_variant(
    document: ParsedDocument, count_tokens: CountTokens, config: ChunkingConfig | None, variant: str | VariantSpec
) -> list[TextChunk]:
    cfg = config or ChunkingConfig()
    sections = _sections_for(document, _spec(variant), count_tokens, cfg)
    if sections is None:
        return _PRODUCTION(document, count_tokens, cfg)
    return chunks_from_sections(sections, count_tokens, cfg)


def shape_stats(
    document: ParsedDocument, count_tokens: CountTokens, variant: str | VariantSpec, config: ChunkingConfig | None = None
) -> dict[str, Any]:
    """Numbers only (no text) about what the variant did to one document."""
    cfg = config or ChunkingConfig()
    spec = _spec(variant)
    kind = document.file_kind
    if kind == "pptx" and spec.pptx:
        infos = analyse_slides(document, slot=spec.slot)
        stats: dict[str, Any] = {
            "file_kind": kind,
            "slides": len(infos),
            "slides_with_title": sum(1 for i in infos if i.title),
            "title_from_placeholder": sum(1 for i in infos if i.title_source == "placeholder"),
            "title_from_first_line": sum(1 for i in infos if i.title_source == "first_line"),
            "category_words": sorted(find_category_words(document)),
            "slides_with_category_removed": sum(1 for i in infos if i.category),
            "slide_numbers_removed": sum(1 for i in infos if i.number_removed),
        }
        if spec.pptx == "B":
            groups = slide_groups(infos, count_tokens, cfg, merge=True)
            stats["groups"] = len(groups)
            stats["merged_groups"] = sum(1 for g in groups if len(g) > 1)
            stats["slides_merged"] = sum(len(g) for g in groups if len(g) > 1)
        return stats
    if kind == "docx" and spec.docx:
        raws = _raw_sections(document)
        groups_d = docx_groups(raws, count_tokens, cfg, light=spec.light)
        return {
            "file_kind": kind,
            "sections": len(raws),
            "merged_groups": sum(1 for _, m in groups_d if len(m) > 1),
            "sections_merged": sum(len(m) for _, m in groups_d if len(m) > 1),
        }
    return {"file_kind": kind, "shaped": False}


@contextmanager
def applied(name: str, sink: list[dict[str, Any]] | None = None) -> Iterator[None]:
    """Run the `with` block with the named variant in the production chunker slot. ValueError for an unknown name
    (raised before anything is patched). `sink` receives the numbers of every document chunked inside the block."""
    spec = parse_variant(name)
    if spec == VariantSpec(None, False):
        yield
        return
    saved = chunker.chunk_document

    def patched(document: ParsedDocument, count_tokens: CountTokens, config: ChunkingConfig | None = None) -> list[TextChunk]:
        cfg = config or ChunkingConfig()
        if sink is not None:
            sink.append(shape_stats(document, count_tokens, spec, cfg))
        return chunk_with_variant(document, count_tokens, cfg, spec)

    chunker.chunk_document = patched
    try:
        yield
    finally:
        chunker.chunk_document = saved

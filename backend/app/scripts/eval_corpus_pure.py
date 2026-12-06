"""
app/scripts/eval_corpus_pure.py
───────────────────────────────
The pure parts of the real-document evaluation (step 6c-1, app/scripts/eval_corpus.py): no database, no network,
no model, no file other than the question file the caller names. Tested in tests/test_eval_corpus.py.

  guards        database_name_problems, eval_urls, url_problems, docs_dir_problems, eval_redis_url
  questions     load_questions / read_question_file (the labelled set, JSON), question_set_problems
  labels        correct_chunks, unmatched_needles: a question's correct chunks are the chunks of ITS document whose
                text (heading and content) contains one of its needles. The needles are written by reading the
                document, so the labels never come from the retrieval under test.
  ranks         best_correct_rank, recall_at, refused_only_by_threshold
  numbers       summary (min, median, max), distribution (min, median, p90, max), threshold_steps,
                threshold_table, separation
  answers       answer_style (words, lists, steps, code blocks, citation labels)
  real model    CallBudget (at most MAX_LLM_CALLS calls, at least MIN_SPACING_S seconds between them),
                llm_plan_problems, abort_reason
"""

from __future__ import annotations

import json
import math
import re
import statistics
import unicodedata
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Final, Literal
from urllib.parse import urlsplit, urlunsplit

from sqlalchemy.engine import make_url

from app.core import test_db_guard

# ── guards ───────────────────────────────────────────────────────────────────────────────────────────

DB_NAME_PREFIX: Final = "rag_eval_"
DEFAULT_DB_NAME: Final = "rag_eval_6c1_test"
_DB_NAME_RE: Final = re.compile(r"rag_eval_[a-z0-9_]{1,40}")
# Never these, whatever the prefix rule says: the dev database, the shared pytest database and Postgres's own.
FORBIDDEN_DB_NAMES: Final = frozenset({"ragplatform", "ragplatform_test", "postgres", "template0", "template1"})
# The database URL settings and their local defaults come from the test-database guard (the one module outside the
# worker that may name the chat maintenance URL, tests/test_chat_source_scans.py); only the database part is used.
DB_URL_VARS: Final = test_db_guard.DB_URL_VARS
DEFAULT_URLS: Final = test_db_guard.DEFAULT_URLS
LOCAL_HOSTS: Final = frozenset({"localhost", "127.0.0.1", "::1"})
EVAL_REDIS_DB: Final = 6  # dev uses 0 and the tests 1; the eval run keeps its keys apart from both

DOCS_ENV: Final = "EVAL_DOCS_DIR"
EXPECTED_DOCS: Final = ("Java.docx", "React.pptx")
DOC_TITLES: Final = {"Java.docx": "Java", "React.pptx": "React"}


def database_name_problems(name: str | None, configured_names: Iterable[str]) -> list[str]:
    """Why `name` may not be the evaluation database ([] = fine). It must be given, contain "test", start with the
    eval prefix (only a-z, 0-9 and _), and be none of the configured databases, the dev or shared test database."""
    if name is None or not name.strip():
        return ["no test database name: pass --db-name (for example " + DEFAULT_DB_NAME + ")"]
    problems: list[str] = []
    if "test" not in name:
        problems.append(f"the database name {name!r} does not contain 'test'")
    if not _DB_NAME_RE.fullmatch(name):
        problems.append(f"the database name must be {DB_NAME_PREFIX} followed by 1 to 40 of a-z, 0-9 and _")
    if name in FORBIDDEN_DB_NAMES:
        problems.append(f"{name!r} is the dev, the shared test or a system database")
    if name in set(configured_names):
        problems.append(f"{name!r} is a configured database (DATABASE_URL and friends name it); use a scratch name")
    return problems


def configured_database_names(urls: Mapping[str, str]) -> set[str]:
    return {make_url(u).database or "" for u in urls.values() if u} - {""}


def eval_urls(configured: Mapping[str, str], name: str) -> dict[str, str]:
    """Every database URL with its database replaced by `name` (user, password, host and port kept)."""
    out: dict[str, str] = {}
    for var in DB_URL_VARS:
        base = configured.get(var) or DEFAULT_URLS[var]
        out[var] = make_url(base).set(database=name).render_as_string(hide_password=False)
    return out


def url_problems(urls: Mapping[str, str], name: str) -> list[str]:
    """Every URL must name exactly the eval database on a local host."""
    problems: list[str] = []
    for var in DB_URL_VARS:
        url = urls.get(var)
        if not url:
            problems.append(f"{var} is not set")
            continue
        parsed = make_url(url)
        if parsed.database != name:
            problems.append(f"{var} names the database {parsed.database!r}, not {name!r}")
        if (parsed.host or "") not in LOCAL_HOSTS:
            problems.append(f"{var}: host {parsed.host!r} is not local")
    return problems


def eval_redis_url(url: str) -> str:
    """The configured Redis URL on database EVAL_REDIS_DB."""
    parts = urlsplit(url)
    return urlunsplit((parts.scheme, parts.netloc, f"/{EVAL_REDIS_DB}", parts.query, parts.fragment))


def docs_dir_problems(env: Mapping[str, str], *, inside_repo: Callable[[Path], bool]) -> tuple[Path | None, list[str]]:
    """The documents folder from EVAL_DOCS_DIR, or why it cannot be used."""
    raw = (env.get(DOCS_ENV) or "").strip()
    if not raw:
        return None, [f"{DOCS_ENV} is not set"]
    folder = Path(raw)
    if not folder.is_dir():
        return None, [f"{DOCS_ENV} is not a folder"]
    problems = [f"{name} is missing in {DOCS_ENV}" for name in EXPECTED_DOCS if not (folder / name).is_file()]
    if inside_repo(folder):
        problems.append(f"{DOCS_ENV} is inside the repository; the documents must stay outside it")
    return (folder if not problems else None), problems


# ── the question file ────────────────────────────────────────────────────────────────────────────────

Kind = Literal["answerable", "negative"]
LANGS: Final = ("en", "mr")
KINDS: Final = ("answerable", "negative")
DOCS: Final = tuple(DOC_TITLES.values())
QUESTION_MAX_CHARS: Final = 500  # CHAT_MAX_INPUT_CHARS
NEEDLE_MIN_CHARS: Final = 3
MIN_EN_PER_DOC: Final = 25
MIN_MR_PER_DOC: Final = 5
MIN_NEGATIVES: Final = 15
MIN_OBSERVED: Final = 2
_FIELDS: Final = frozenset({"id", "doc", "lang", "kind", "question", "needles", "concept", "near_topic", "observed", "note"})


class QuestionFileError(ValueError):
    """The question file cannot be used; the message names every bad row."""


@dataclass(frozen=True)
class Question:
    id: str
    doc: str | None
    lang: str
    kind: Kind
    question: str
    needles: tuple[str, ...]
    concept: str
    near_topic: bool = False
    observed: bool = False
    note: str = ""

    @property
    def answerable(self) -> bool:
        return self.kind == "answerable"


def _row_problems(i: int, row: Any) -> list[str]:
    where = f"row {i}"
    if not isinstance(row, dict):
        return [f"{where}: not an object"]
    where = f"row {i} ({row.get('id')!r})"
    problems = [f"{where}: unknown field {k!r}" for k in sorted(set(row) - _FIELDS)]
    if not isinstance(row.get("id"), str) or not row["id"].strip():
        problems.append(f"{where}: id must be a non-empty string")
    if row.get("lang") not in LANGS:
        problems.append(f"{where}: lang must be one of {LANGS}")
    kind = row.get("kind")
    if kind not in KINDS:
        problems.append(f"{where}: kind must be one of {KINDS}")
    question = row.get("question")
    if not isinstance(question, str) or not question.strip() or len(question) > QUESTION_MAX_CHARS:
        problems.append(f"{where}: question must be 1 to {QUESTION_MAX_CHARS} characters")
    needles = row.get("needles", [])
    if not isinstance(needles, list) or not all(isinstance(n, str) for n in needles):
        problems.append(f"{where}: needles must be a list of strings")
        needles = []
    if kind == "answerable":
        if row.get("doc") not in DOCS:
            problems.append(f"{where}: doc must be one of {DOCS}")
        if not needles:
            problems.append(f"{where}: an answerable question needs at least one needle")
        if any(len(_norm(n)) < NEEDLE_MIN_CHARS for n in needles):
            problems.append(f"{where}: every needle needs at least {NEEDLE_MIN_CHARS} characters")
    elif kind == "negative":
        if row.get("doc") is not None:
            problems.append(f"{where}: a negative question has doc null")
        if needles:
            problems.append(f"{where}: a negative question has no needles")
    for flag in ("near_topic", "observed"):
        if flag in row and not isinstance(row[flag], bool):
            problems.append(f"{where}: {flag} must be true or false")
    return problems


def load_questions(data: Any) -> list[Question]:
    """The questions of a parsed file, or QuestionFileError naming every problem."""
    if not isinstance(data, dict) or data.get("version") != 1:
        raise QuestionFileError("the file must be an object with version 1")
    rows = data.get("questions")
    if not isinstance(rows, list):
        raise QuestionFileError("the file needs a questions list")
    problems: list[str] = []
    seen: set[str] = set()
    for i, row in enumerate(rows, start=1):
        problems += _row_problems(i, row)
        rid = row.get("id") if isinstance(row, dict) else None
        if isinstance(rid, str):
            if rid in seen:
                problems.append(f"row {i}: duplicate id {rid!r}")
            seen.add(rid)
    if problems:
        raise QuestionFileError("; ".join(problems))
    return [
        Question(
            id=r["id"], doc=r.get("doc"), lang=r["lang"], kind=r["kind"], question=r["question"].strip(),
            needles=tuple(r.get("needles", [])), concept=str(r.get("concept", "")),
            near_topic=bool(r.get("near_topic", False)), observed=bool(r.get("observed", False)),
            note=str(r.get("note", "")),
        )
        for r in rows
    ]


def read_question_file(path: Path) -> list[Question]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise QuestionFileError(f"cannot read the question file ({type(exc).__name__})") from None
    return load_questions(data)


def question_set_problems(questions: Sequence[Question]) -> list[str]:
    """The minimum counts of the 6c-1 brief: per document 25 English and 5 Marathi answerable questions, 15
    negatives, and the two observed questions."""
    problems: list[str] = []
    for doc in DOCS:
        for lang, minimum in (("en", MIN_EN_PER_DOC), ("mr", MIN_MR_PER_DOC)):
            n = sum(1 for q in questions if q.answerable and q.doc == doc and q.lang == lang)
            if n < minimum:
                problems.append(f"{doc}: {n} answerable {lang} questions, at least {minimum} needed")
    negatives = sum(1 for q in questions if not q.answerable)
    if negatives < MIN_NEGATIVES:
        problems.append(f"{negatives} negative questions, at least {MIN_NEGATIVES} needed")
    observed = sum(1 for q in questions if q.observed)
    if observed < MIN_OBSERVED:
        problems.append(f"{observed} observed questions, at least {MIN_OBSERVED} needed")
    return problems


# ── labels ───────────────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class ChunkInfo:
    id: str
    doc: str
    ordinal: int
    heading: str
    content: str


def _norm(text: str) -> str:
    return " ".join(unicodedata.normalize("NFC", text).casefold().split())


def _chunk_text(chunk: ChunkInfo) -> str:
    return _norm(f"{chunk.heading}\n{chunk.content}")


def correct_chunks(question: Question, chunks: Sequence[ChunkInfo]) -> set[str]:
    """The chunks of the question's document whose heading or content contains one of its needles."""
    if not question.answerable:
        return set()
    needles = [_norm(n) for n in question.needles]
    return {c.id for c in chunks if c.doc == question.doc and any(n in _chunk_text(c) for n in needles)}


def unmatched_needles(question: Question, chunks: Sequence[ChunkInfo]) -> list[str]:
    own = [_chunk_text(c) for c in chunks if c.doc == question.doc]
    return [n for n in question.needles if not any(_norm(n) in t for t in own)]


# ── ranks ────────────────────────────────────────────────────────────────────────────────────────────


def best_correct_rank(ranked_ids: Sequence[str], correct: set[str]) -> int | None:
    """1-based rank of the first correct chunk in the ranking, None when none is ranked."""
    return next((i for i, cid in enumerate(ranked_ids, start=1) if cid in correct), None)


def recall_at(ranks: Sequence[int | None], k: int) -> float | None:
    if not ranks:
        return None
    return sum(1 for r in ranks if r is not None and r <= k) / len(ranks)


@dataclass(frozen=True)
class RankedResult:
    id: str
    answerable: bool
    rank: int | None
    top1: float | None


def refused_only_by_threshold(results: Sequence[RankedResult], *, threshold: float, final_k: int) -> list[str]:
    """Answerable questions whose correct chunk WAS among the hits chat sends (rank <= final_k) but whose best
    similarity is below the threshold: retrieval found the answer, the threshold refused it."""
    return [
        r.id for r in results
        if r.answerable and r.rank is not None and r.rank <= final_k and (r.top1 is None or r.top1 < threshold)
    ]


# ── numbers ──────────────────────────────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Summary:
    n: int
    min: float
    median: float
    max: float


@dataclass(frozen=True)
class Distribution:
    n: int
    min: float
    median: float
    p90: float
    max: float


def summary(values: Sequence[float]) -> Summary | None:
    if not values:
        return None
    return Summary(len(values), min(values), statistics.median(values), max(values))


def _nearest_rank(sorted_values: Sequence[float], pct: float) -> float:
    return sorted_values[max(0, math.ceil(pct / 100 * len(sorted_values)) - 1)]


def distribution(values: Sequence[float]) -> Distribution | None:
    if not values:
        return None
    s = sorted(values)
    return Distribution(len(s), s[0], statistics.median(s), _nearest_rank(s, 90), s[-1])


def threshold_steps(lo: float = 0.70, hi: float = 0.90, step: float = 0.02) -> list[float]:
    n = round((hi - lo) / step)
    return [round(lo + i * step, 2) for i in range(n + 1)]


@dataclass(frozen=True)
class ThresholdRow:
    threshold: float
    answerable_pass: int
    answerable_total: int
    negative_pass: int
    negative_total: int


def threshold_table(answerable_top1: Sequence[float], negative_top1: Sequence[float], thresholds: Sequence[float]) -> list[ThresholdRow]:
    """Per threshold: answerable questions that pass (best similarity >= threshold) and negatives that wrongly pass."""
    return [
        ThresholdRow(
            t, sum(1 for v in answerable_top1 if v >= t), len(answerable_top1),
            sum(1 for v in negative_top1 if v >= t), len(negative_top1),
        )
        for t in thresholds
    ]


@dataclass(frozen=True)
class Separation:
    separable: bool
    gap: float  # lowest answerable minus highest negative; above 0 means a threshold in between separates them
    lowest_answerable: float
    highest_negative: float
    overlap_answerable: int  # answerable questions at or below the highest negative
    overlap_negative: int  # negatives at or above the lowest answerable


def separation(answerable_top1: Sequence[float], negative_top1: Sequence[float]) -> Separation | None:
    if not answerable_top1 or not negative_top1:
        return None
    lo, hi = min(answerable_top1), max(negative_top1)
    return Separation(
        lo > hi, lo - hi, lo, hi,
        sum(1 for v in answerable_top1 if v <= hi), sum(1 for v in negative_top1 if v >= lo),
    )


# ── answer style ─────────────────────────────────────────────────────────────────────────────────────

_LABEL_GROUP_RE: Final = re.compile(r"\[S\d+(?:\s*,\s*S\d+)*\]")
_LABEL_RE: Final = re.compile(r"S\d+")
_BULLET_RE: Final = re.compile(r"^\s*[-*•]\s+\S")
_NUMBERED_RE: Final = re.compile(r"^\s*\d+[.)]\s+\S")
_FENCE_RE: Final = re.compile(r"^\s*```")


@dataclass(frozen=True)
class AnswerStyle:
    words: int
    bullet_items: int
    numbered_items: int
    code_blocks: int
    label_count: int

    @property
    def has_list(self) -> bool:
        return self.bullet_items + self.numbered_items > 0

    @property
    def has_steps(self) -> bool:
        return self.numbered_items > 0


def answer_style(text: str) -> AnswerStyle:
    """Words (citation labels and markdown markers not counted), list items outside code blocks, code blocks and
    citation labels of one answer."""
    labels = sum(len(_LABEL_RE.findall(m.group(0))) for m in _LABEL_GROUP_RE.finditer(text))
    bullets = numbered = fences = 0
    in_code = False
    for line in text.splitlines():
        if _FENCE_RE.match(line):
            fences += 1
            in_code = not in_code
            continue
        if in_code:
            continue
        if _BULLET_RE.match(line):
            bullets += 1
        elif _NUMBERED_RE.match(line):
            numbered += 1
    plain = _LABEL_GROUP_RE.sub(" ", text)
    words = [w for w in plain.split() if re.search(r"\w", w) and not re.fullmatch(r"\d+[.)]", w)]
    return AnswerStyle(len(words), bullets, numbered, fences // 2, labels)


# ── answer scoring added in step 6c-2 ────────────────────────────────────────────────────────────────

_LABEL_NUMBERS_RE: Final = re.compile(r"\d+")
_LIST_MARKER_RE: Final = re.compile(r"^\s*(?:[-*\u2022]|\d+[.)])\s+")
_SENTENCE_SPLIT_RE: Final = re.compile(r"(?<=[.!?\u0964])\s+(?!\[S\d)")  # a label right after a full stop stays with it
_VERDICT_LINES: Final = frozenset({"ANSWERABLE", "NOT_IN_SOURCES"})
_TERM_RE: Final = re.compile(r"\w+")
TERM_MIN_CHARS: Final = 4
_TABLE_ROW_RE: Final = re.compile(r"^\s*\|.*\|\s*$")
_HEADING_RE: Final = re.compile(r"^\s{0,3}#{1,6}\s")
_LINK_RE: Final = re.compile(r"\]\(|https?://|www\.", re.IGNORECASE)
_IMAGE_RE: Final = re.compile(r"!\[")
DEVANAGARI_MIN_SHARE: Final = 0.5


def distinct_labels(text: str) -> list[str]:
    """The citation labels of one answer, each once, in label order (S1, S2, ...)."""
    found: set[int] = set()
    for group in _LABEL_GROUP_RE.finditer(text):
        found.update(int(n) for n in _LABEL_NUMBERS_RE.findall(group.group(0)))
    return [f"S{n}" for n in sorted(found)]


def _prose_lines(text: str) -> list[str]:
    """The lines of an answer outside code blocks."""
    out: list[str] = []
    in_code = False
    for line in text.splitlines():
        if _FENCE_RE.match(line):
            in_code = not in_code
            continue
        if not in_code:
            out.append(line)
    return out


def uncited_sentences(text: str) -> list[str]:
    """Every sentence or list item of the answer (outside code blocks, verdict line left out) that carries no citation
    label. A label right after the full stop counts for the sentence before it."""
    out: list[str] = []
    for line in _prose_lines(text):
        body = _LIST_MARKER_RE.sub("", line).strip()
        if not body or body in _VERDICT_LINES:
            continue
        for sentence in _SENTENCE_SPLIT_RE.split(body):
            sentence = sentence.strip()
            if re.search(r"\w", _LABEL_GROUP_RE.sub("", sentence)) and not _LABEL_GROUP_RE.search(sentence):
                out.append(sentence)
    return out


def terms_missing_from_sources(answer: str, sources: Sequence[str]) -> list[str]:
    """Words of at least TERM_MIN_CHARS characters in the answer that appear in none of the given source texts (case
    ignored, labels not counted), sorted. A hint for the manual groundedness read: a hit may be a harmless connecting
    word, and a clean list does not prove a claim is supported."""
    known = {t for s in sources for t in _TERM_RE.findall(_norm(s))}
    words = _TERM_RE.findall(_norm(_LABEL_GROUP_RE.sub(" ", answer)))
    return sorted({w for w in words if len(w) >= TERM_MIN_CHARS and w not in known})


def format_violations(text: str) -> list[str]:
    """What the interface does not render, found outside code blocks: table, heading, link, image."""
    found: list[str] = []
    for line in _prose_lines(text):
        for kind, regex in (("table", _TABLE_ROW_RE), ("heading", _HEADING_RE), ("image", _IMAGE_RE), ("link", _LINK_RE)):
            if regex.search(line) and kind not in found:
                found.append(kind)
    return found


def mostly_devanagari(text: str) -> bool:
    """At least half of the words (labels not counted) hold a Devanagari letter: the answer is in Marathi."""
    words = [w for w in _LABEL_GROUP_RE.sub(" ", text).split() if re.search(r"\w", w)]
    if not words:
        return False
    hits = sum(1 for w in words if any("\u0900" <= ch <= "\u097f" for ch in w))
    return hits / len(words) >= DEVANAGARI_MIN_SHARE


# ── the success criteria of step 6c-2 ────────────────────────────────────────────────────────────────

MEDIAN_WORDS_MIN: Final = 120
MEDIAN_WORDS_MAX: Final = 200
COMPLETION_TOKENS_LIMIT: Final = 480  # 80% of the 600 cap; a row at 480 or more fails
REFUSED_OUTCOMES: Final = ("not_found", "refused_by_model")
BAD_OUTCOMES: Final = ("no_valid_citations", "truncated")


@dataclass(frozen=True)
class CriteriaResult:
    failures: list[str]

    @property
    def adopt(self) -> bool:
        return not self.failures


def evaluate_criteria(
    rows: Sequence[Mapping[str, Any]], *, refuse_rows: Sequence[Mapping[str, Any]], multi_source_ok: Mapping[str, bool]
) -> CriteriaResult:
    """The success criteria of the round that can be computed: `rows` are the answerable questions (keys: lang, outcome,
    words, completion_tokens, unsupported = claims found unsupported by the manual read, marathi_ok when the answer is
    Marathi), `refuse_rows` the must-refuse questions, `multi_source_ok` one entry per known incomplete case (True:
    the answer now uses more than one source). The eval_chat check is not here: it is a separate run."""
    failures: list[str] = []
    english = [int(r["words"]) for r in rows if r["lang"] == "en" and r["outcome"] == "answered"]
    if not english:
        failures.append("median words: no answered English question")
    else:
        median = statistics.median(english)
        if not MEDIAN_WORDS_MIN <= median <= MEDIAN_WORDS_MAX:
            failures.append(f"median words {median:g} is outside {MEDIAN_WORDS_MIN} to {MEDIAN_WORDS_MAX}")
    if not multi_source_ok or not all(multi_source_ok.values()):
        weak = sorted(k for k, ok in multi_source_ok.items() if not ok) or ["(none given)"]
        failures.append(f"known incomplete case still uses one source: {', '.join(weak)}")
    unsupported = sum(int(r.get("unsupported", 0)) for r in rows)
    if unsupported:
        failures.append(f"{unsupported} unsupported claims")
    for outcome in BAD_OUTCOMES:
        n = sum(1 for r in [*rows, *refuse_rows] if r["outcome"] == outcome)
        if n:
            failures.append(f"{n} {outcome}")
    for r in refuse_rows:
        if r["outcome"] not in REFUSED_OUTCOMES:
            failures.append(f"must-refuse question {r['id']} was not refused (outcome {r['outcome']})")
    longest = max((int(r["completion_tokens"]) for r in [*rows, *refuse_rows]), default=0)
    if longest >= COMPLETION_TOKENS_LIMIT:
        failures.append(f"max completion tokens {longest} is not below {COMPLETION_TOKENS_LIMIT}")
    for r in rows:
        if r["lang"] == "mr" and r["outcome"] == "answered" and not r.get("marathi_ok", True):
            failures.append(f"Marathi question {r['id']} was not answered in Marathi")
    return CriteriaResult(failures)


# ── the real-model sample ────────────────────────────────────────────────────────────────────────────

MAX_LLM_CALLS: Final = 80
MIN_SPACING_S: Final = 25.0
MAX_LLM_QUESTIONS: Final = 12


class BudgetExhausted(RuntimeError):
    pass


class CallBudget:
    """At most `max_calls` provider calls in the whole run, and at least `min_spacing_s` seconds between the end of
    one question and the start of the next (both limits checked when the budget is made)."""

    def __init__(self, *, max_calls: int = MAX_LLM_CALLS, min_spacing_s: float = MIN_SPACING_S) -> None:
        if not 1 <= max_calls <= MAX_LLM_CALLS:
            raise ValueError(f"max_calls must be between 1 and {MAX_LLM_CALLS}")
        if min_spacing_s < MIN_SPACING_S:
            raise ValueError(f"min_spacing_s must be at least {MIN_SPACING_S}")
        self.max_calls = max_calls
        self.min_spacing_s = min_spacing_s
        self.used = 0
        self._last: float | None = None

    @property
    def remaining(self) -> int:
        return self.max_calls - self.used

    def check_can_call(self) -> None:
        if self.used >= self.max_calls:
            raise BudgetExhausted(f"the call budget of {self.max_calls} is used up")

    def wait_before_next(self, *, now: float) -> float:
        if self._last is None:
            return 0.0
        return max(0.0, self._last + self.min_spacing_s - now)

    def record(self, *, now: float, calls: int = 1) -> None:
        self.used += calls
        self._last = now

    def finished(self, *, now: float) -> None:
        """The question ended now: the spacing counts from here."""
        self._last = now


def llm_plan_problems(questions: int, spacing_s: float) -> list[str]:
    problems: list[str] = []
    if not 1 <= questions <= MAX_LLM_QUESTIONS:
        problems.append(f"the real-model sample is 1 to {MAX_LLM_QUESTIONS} questions")
    if spacing_s < MIN_SPACING_S:
        problems.append(f"questions must be at least {MIN_SPACING_S:.0f} seconds apart")
    return problems


ABORT_CODES: Final = frozenset({"llm_auth_failed"})


def abort_reason(http_status: int, error_code: str | None, usage_outcomes: Sequence[str]) -> str | None:
    """Why the run must stop after this question: our route answered 429, or a provider call failed for auth or
    with a 429 (rate_limited)."""
    if http_status == 429:
        return "http_429"
    if error_code in ABORT_CODES or "auth_error" in usage_outcomes:
        return "llm_auth_failed"
    if "rate_limited" in usage_outcomes:
        return "provider_429"
    return None


# ── ingestion stats helpers ──────────────────────────────────────────────────────────────────────────

SHORT_CHUNK_CHARS: Final = 200
PREVIEW_CHARS: Final = 200


def title_placement(heading: str, content: str) -> str:
    """Where a slide title is: in the heading path and at the start of the content, in the heading only, or none."""
    if not heading.strip():
        return "none"
    return "heading_and_content" if _norm(content).startswith(_norm(heading)) else "heading_only"


def preview(text: str) -> str:
    """At most PREVIEW_CHARS printable characters on one line (the text is untrusted)."""
    kept = "".join(ch for ch in text if unicodedata.category(ch)[0] != "C" or ch in "\n\t")
    return " ".join(kept.split())[:PREVIEW_CHARS]


# ── 6c-3: label re-mapping, hand check, scratch students, chunk shape ───────────────────────────────

HAND_CHECK_SAMPLE: Final = 10
HAND_CHECK_SEED: Final = 6103
NO_HEADING: Final = "(no heading)"
MAX_SCRATCH_STUDENTS: Final = 5
OVER_TOKENS: Final = 400


def remap_labels(questions: Sequence[Question], chunks: Sequence[ChunkInfo]) -> dict[str, list[ChunkInfo]]:
    """For every answerable question the chunks (of its document, in ordinal order) that hold one of its labelled
    text spans. The labels are text, not chunk ids, so a new chunking re-maps them by itself; an empty list means
    the span no longer sits in one chunk."""
    out: dict[str, list[ChunkInfo]] = {}
    for question in questions:
        if not question.answerable:
            continue
        ids = correct_chunks(question, chunks)
        out[question.id] = sorted((c for c in chunks if c.id in ids), key=lambda c: (c.doc, c.ordinal))
    return out


def unmapped_labels(questions: Sequence[Question], chunks: Sequence[ChunkInfo]) -> list[str]:
    return [qid for qid, found in remap_labels(questions, chunks).items() if not found]


@dataclass(frozen=True)
class HandCheckRow:
    question_id: str
    span: str
    headings: tuple[str, ...]
    chunk_count: int


def hand_check_sample(questions: Sequence[Question], k: int = HAND_CHECK_SAMPLE, *, seed: int = HAND_CHECK_SEED) -> list[Question]:
    """k answerable questions chosen by a seeded generator (the same questions every time for one seed)."""
    import random

    answerable = sorted((q for q in questions if q.answerable), key=lambda q: q.id)
    chosen = random.Random(seed).sample(answerable, min(k, len(answerable)))
    return sorted(chosen, key=lambda q: q.id)


def hand_check_rows(questions: Sequence[Question], chunks: Sequence[ChunkInfo]) -> list[HandCheckRow]:
    """Per question: its id, the labelled span, and the HEADINGS of the chunks it now maps to. No chunk text."""
    labels = remap_labels(questions, chunks)
    rows: list[HandCheckRow] = []
    for question in questions:
        found = labels.get(question.id, [])
        span = next((n for n in question.needles if any(_norm(n) in _chunk_text(c) for c in found)), question.needles[0] if question.needles else "")
        rows.append(HandCheckRow(question.id, span, tuple(c.heading.strip() or NO_HEADING for c in found), len(found)))
    return rows


def render_hand_check(rows: Sequence[HandCheckRow]) -> str:
    lines = ["| question | span | new chunk heading(s) |", "|---|---|---|"]
    for r in rows:
        headings = "; ".join(r.headings) if r.headings else "NO CHUNK"
        lines.append(f"| {r.question_id} | {r.span} | {headings} |")
    return "\n".join(lines) + "\n"


def scratch_student_emails(n: int) -> list[str]:
    return [f"eval-student-{i}@acme.edu" for i in range(1, max(n, 0) + 1)]


def scratch_student_problems(n: int) -> list[str]:
    if not 0 <= n <= MAX_SCRATCH_STUDENTS:
        return [f"--scratch-students must be between 0 and {MAX_SCRATCH_STUDENTS}"]
    return []


def student_for(index: int, students: Sequence[str]) -> str:
    """Questions take the students in turn, so no one student opens more new conversations than the hourly limit."""
    return students[index % len(students)]


def shape_numbers(rows: Sequence[Mapping[str, Any]], doc: str) -> dict[str, Any] | None:
    """Chunk shape of one document: count, characters and tokens (min, median, p90, max), chunks under 200 characters,
    chunks with a heading, chunks over 400 tokens."""
    mine = [r for r in rows if r["title"] == doc]
    if not mine:
        return None
    chars = [len(r["content"]) for r in mine]
    tokens = [int(r["token_count"]) for r in mine]
    return {
        "chunks": len(mine),
        "chars": asdict(distribution(chars)),  # type: ignore[arg-type]
        "tokens": asdict(distribution(tokens)),  # type: ignore[arg-type]
        "under_200_chars": sum(1 for c in chars if c < SHORT_CHUNK_CHARS),
        "with_heading": sum(1 for r in mine if str(r["heading"]).strip()),
        "over_400_tokens": sum(1 for t in tokens if t > OVER_TOKENS),
    }

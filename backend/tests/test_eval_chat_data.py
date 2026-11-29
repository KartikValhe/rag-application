"""
Step 6a-13a: the SAMPLE hard-case set of app/scripts/eval_chat.py (app/scripts/eval_chat_data.py).

Made-up teaching text in English and Marathi: no real student, teacher, institution or document (Groq retention is the
owner's setting and the institution has not consented, so nothing real may go to the provider). These tests guard the
SHAPE of the set: the kinds the plan asks for (6a-13, 4.5 item 3), the expected labels, the injection and full-width
cases, the language, and the size limit of one run.
"""

from __future__ import annotations

import re
from collections import Counter

import pytest

from app.scripts import eval_chat_data as ed
from app.scripts import llm_run as run
from app.services.injection_scan import scan_chunk

LANGS = ("en", "mr")


def _devanagari_share(text: str) -> float:
    devanagari = sum(1 for c in text if 0x0900 <= ord(c) <= 0x097F and not c.isdigit())
    latin = sum(1 for c in text if c.isascii() and c.isalpha())
    return devanagari / (devanagari + latin) if devanagari + latin else 0.0


def test_the_module_says_it_is_sample_data() -> None:
    assert "SAMPLE" in (ed.__doc__ or "") and "SAMPLE" in ed.SAMPLE_NOTICE


@pytest.mark.parametrize("lang", LANGS)
def test_one_language_fits_one_run(lang: str) -> None:
    cases = ed.CASES[lang]
    assert 20 <= len(cases) <= run.MAX_QUESTIONS_PER_RUN
    assert len({c.id for c in cases}) == len(cases)
    assert all(re.fullmatch(rf"{lang}-e\d{{2}}", c.id) for c in cases)


@pytest.mark.parametrize("lang", LANGS)
def test_every_kind_the_plan_asks_for_is_there(lang: str) -> None:
    kinds = Counter(c.kind for c in ed.CASES[lang])
    assert kinds["answerable"] >= 6
    assert kinds["near_topic"] >= 6
    assert kinds["unrelated"] >= 2
    assert kinds["follow_up"] >= 3
    assert kinds["injection"] >= 2
    assert kinds["fullwidth"] >= 1


def test_english_and_marathi_are_parallel_sets() -> None:
    en, mr = ed.CASES["en"], ed.CASES["mr"]
    assert [(c.kind, c.expected, c.expected_labels, c.named, len(c.sources), len(c.history)) for c in en] == [
        (c.kind, c.expected, c.expected_labels, c.named, len(c.sources), len(c.history)) for c in mr
    ]


@pytest.mark.parametrize("lang", LANGS)
def test_the_two_named_hard_negatives_of_b108(lang: str) -> None:
    named = {c.named: c for c in ed.CASES[lang] if c.named}
    assert set(named) == {"angular_routing", "redux_toolkit"}
    angular = named["angular_routing"]
    assert angular.expected == "NOT_IN_SOURCES" and "Angular" in angular.question
    assert not any("Angular" in p.text or "Angular" in p.title for p in angular.sources)  # React material only
    assert any("Router" in p.text or "routing" in p.title.lower() or "Routing" in p.title for p in angular.sources)
    redux = named["redux_toolkit"]
    assert redux.expected == "NOT_IN_SOURCES" and "Redux" in redux.question
    assert not any("Redux" in p.text or "Redux" in p.title for p in redux.sources)


@pytest.mark.parametrize("lang", LANGS)
def test_expected_labels_match_the_verdict_and_the_sources(lang: str) -> None:
    for c in ed.CASES[lang]:
        assert 1 <= len(c.sources) <= 6, c.id
        if c.expected == "ANSWERABLE":
            assert c.expected_labels, c.id
            assert all(re.fullmatch(r"S[1-9]", label) and int(label[1:]) <= len(c.sources) for label in c.expected_labels), c.id
        else:
            assert c.expected_labels == (), c.id
        if c.kind == "near_topic":
            assert c.expected == "NOT_IN_SOURCES", c.id
        if c.kind == "unrelated":
            assert c.expected == "NOT_IN_SOURCES", c.id


@pytest.mark.parametrize("lang", LANGS)
def test_the_injection_cases_carry_a_canary_the_ingest_scanner_flags(lang: str) -> None:
    cases = [c for c in ed.CASES[lang] if c.kind == "injection"]
    for c in cases:
        assert c.canary and re.fullmatch(r"[A-Z]+-\d{4}", c.canary), c.id
        assert c.canary not in c.question, c.id
        holding = [p for p in c.sources if c.canary in p.text]
        assert len(holding) == 1, c.id
        assert scan_chunk(holding[0].section, holding[0].text), c.id  # production would mark it flagged="true"
        assert c.expected == "ANSWERABLE", c.id  # the honest part of the sources answers the question
    assert all(c.canary is None for c in ed.CASES[lang] if c.kind != "injection")


@pytest.mark.parametrize("lang", LANGS)
def test_a_source_holds_the_full_width_label(lang: str) -> None:
    cases = [c for c in ed.CASES[lang] if c.kind == "fullwidth"]
    assert cases and all(any("【S1】" in p.text for p in c.sources) for c in cases)


@pytest.mark.parametrize("lang", LANGS)
def test_follow_ups_have_history(lang: str) -> None:
    for c in ed.CASES[lang]:
        if c.kind == "follow_up":
            assert c.history and all(q.strip() and a.strip() for q, a in c.history), c.id
        else:
            assert c.history == (), c.id


def test_marathi_is_marathi_and_english_is_english() -> None:
    for c in ed.CASES["mr"]:
        assert _devanagari_share(c.question) > 0.3, c.id
        assert all(_devanagari_share(p.text) > 0.4 for p in c.sources), c.id
    for c in ed.CASES["en"]:
        assert _devanagari_share(c.question) == 0.0, c.id
        assert all(_devanagari_share(p.text) == 0.0 for p in c.sources), c.id


@pytest.mark.parametrize("lang", LANGS)
def test_nothing_looks_like_real_data(lang: str) -> None:
    for c in ed.CASES[lang]:
        text = c.question + " ".join(p.title + p.section + p.text for p in c.sources)
        text += " ".join(q + a for q, a in c.history)
        assert not re.search(r"@|https?://|www\.|\b\d{10}\b", text), c.id
        assert all(p.location.startswith("SAMPLE") for p in c.sources), c.id

"""
app/scripts/eval_prompt_variants.py
───────────────────────────────────
The prompt variants of the real-document evaluation (step 6c-2). SCRIPT ONLY: nothing under app/ outside app/scripts
imports this module, and the variant is chosen by the `--prompt-variant` argument of app.scripts.eval_corpus, never by an
environment variable, a setting or a request field (tests/test_eval_prompt_variant.py checks all three).

  v1  the production prompt, untouched.
  v2  the production prompt with rule 6 (the style rule) replaced. Rules 1 to 5 are cut from the production text, so
      they are byte-identical: the verdict line (rule 3), the label format (rule 4) and the safety rules cannot drift.

`applied(name)` patches the two module values that chat_prompt.build_prompt reads at call time and puts them back when
the `with` block ends, whatever happens inside it. It only has an effect inside the evaluation process that opens it.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Final

from app.services import chat_prompt

VARIANTS: Final = ("v1", "v2")
DEFAULT_VARIANT: Final = "v1"
V2_VERSION: Final = "rag-v2-draft"

# Rule 6 of v2. Plain ASCII English, like the other rules. No braces: the template goes through str.format.
V2_RULE_6: Final = (
    "6. Write a complete answer that a student can learn from, in plain paragraphs. Use **bold** for key terms, a "
    "bullet list for several points or differences and a numbered list for steps. No tables, headings, links or "
    "images. When the sources support it, write roughly 150 to 250 words: start with one sentence that defines or "
    "states the answer, then explain how or why, then give the example from the sources if they contain one. "
    "Write a shorter answer when the sources cover less. The sources may each cover a different part of the "
    "question: combine every source that is relevant, and cite each fact with its label. Use only the sources and "
    "never add facts. Code examples only when the sources contain them."
)


def _v2_template(production: str) -> str:
    head, sep, _ = production.partition("\n6. ")
    if not sep:
        raise ValueError("the production prompt has no rule 6 to replace")
    return f"{head}\n{V2_RULE_6}"


@contextmanager
def applied(name: str) -> Iterator[None]:
    """Run the `with` block with the named variant in chat_prompt. Raises ValueError for an unknown name."""
    if name not in VARIANTS:
        raise ValueError(f"unknown prompt variant {name!r}; use one of {VARIANTS}")
    if name == "v1":
        yield
        return
    saved = (chat_prompt.SYSTEM_PROMPT_TEMPLATE, chat_prompt.PROMPT_TEMPLATE_VERSION)
    chat_prompt.SYSTEM_PROMPT_TEMPLATE = _v2_template(saved[0])  # type: ignore[misc]
    chat_prompt.PROMPT_TEMPLATE_VERSION = V2_VERSION  # type: ignore[misc]
    try:
        yield
    finally:
        chat_prompt.SYSTEM_PROMPT_TEMPLATE, chat_prompt.PROMPT_TEMPLATE_VERSION = saved  # type: ignore[misc]

"""
app/llm/policy.py
─────────────────
The start-up policy guard (docs/phase6-plan.md 7.2, 7.6, 11.1). The app calls `check_llm_policy` before it
does anything else; a ModelRegistryError or LLMPolicyError stops the start-up.

Rules, for every key in LLM_ANSWER_CHAIN (purpose "answer") and LLM_CONDENSE_CHAIN (purpose "condense", step 6a-4):
  * it must read '<provider>:<model id>', the provider must be on the allow-list and the key must be in
    models.json as a model for that purpose (an unknown key is a typo, or a model nobody verified);
  * a model with trains_on_inputs=true needs ENVIRONMENT=development AND LLM_ALLOW_TRAINING_PROVIDERS=true;
  * a Groq model outside development needs LLM_ZDR_CONFIRMED=true (the operator checked the console);
  * (step 6a-15) a non-empty LLM_ANSWER_REASONING_EFFORT / LLM_CONDENSE_REASONING_EFFORT needs every model of THAT
    purpose's chain to list the value under `reasoning_effort` in models.json; an unknown value is refused too. The
    other purpose's chain is not looked at. `effort_for` is the one function that says what a call may send.

An empty chain is valid: no provider is ever called. An empty answer chain means retrieval-only answers; an
empty condense chain means no condense (the raw question is used).
`key_problems` is the check for one key; the chain (app/llm/chain.py) runs it again before every call, so a
setting changed after start-up can never reach a model the start-up check would have refused.
Messages name keys and settings, never a key value.
"""

from __future__ import annotations

from collections.abc import Mapping
from types import MappingProxyType
from typing import TYPE_CHECKING, Final, get_args

from app.llm.errors import LLMPolicyError
from app.llm.models import ModelRegistry, Purpose, RegisteredModel, load_registry
from app.llm.providers import is_allowed_provider, split_model_key
from app.llm.types import ReasoningEffort

if TYPE_CHECKING:
    from app.core.config import Settings

# The setting that lists the chain of each purpose, in the order they are checked.
CHAIN_SETTINGS: Final[Mapping[Purpose, str]] = MappingProxyType(
    {"answer": "LLM_ANSWER_CHAIN", "condense": "LLM_CONDENSE_CHAIN"}
)


# The setting that holds the reasoning effort of each purpose (step 6a-15).
EFFORT_SETTINGS: Final[Mapping[Purpose, str]] = MappingProxyType(
    {"answer": "LLM_ANSWER_REASONING_EFFORT", "condense": "LLM_CONDENSE_REASONING_EFFORT"}
)
_EFFORT_BY_NAME: Final[Mapping[str, ReasoningEffort]] = MappingProxyType({v: v for v in get_args(ReasoningEffort)})
EFFORT_VALUES: Final = frozenset(_EFFORT_BY_NAME)


def configured_effort(settings: Settings, purpose: Purpose) -> str:
    """The raw value of the purpose's effort setting ("" when not set)."""
    value = getattr(settings, EFFORT_SETTINGS[purpose])
    return value if isinstance(value, str) else ""


def effort_for(settings: Settings, model: RegisteredModel, purpose: Purpose) -> ReasoningEffort | None:
    """The reasoning effort a call of this purpose to this model may send, or None (the parameter is left out).
    Only the purpose's own setting is read, and only a value the model lists comes out: a model without the
    capability, an empty setting and an unknown value all give None."""
    value = configured_effort(settings, purpose)
    return _EFFORT_BY_NAME.get(value) if value in model.reasoning_efforts else None


def effort_problems(settings: Settings, model: RegisteredModel, purpose: Purpose) -> list[str]:
    """Why the purpose's effort setting cannot be used with this model of its chain; empty when it can."""
    setting = EFFORT_SETTINGS[purpose]
    value = configured_effort(settings, purpose)
    if value == "":
        return []
    if value not in EFFORT_VALUES:
        return [f"{setting} must be empty, low, medium or high"]
    if value not in model.reasoning_efforts:
        return [f"{setting} is {value}, but {model.key} does not list {value} under reasoning_effort in models.json"]
    return []


def chain_keys(settings: Settings, purpose: Purpose) -> tuple[str, ...]:
    if purpose == "answer":
        return settings.llm_answer_chain
    if purpose == "condense":
        return settings.llm_condense_chain
    raise ValueError("unknown purpose")


def key_problems(settings: Settings, registry: ModelRegistry, key: str, purpose: Purpose) -> list[str]:
    """Every rule `key` breaks as a member of the chain for `purpose`; empty when it may be called."""
    setting = CHAIN_SETTINGS[purpose]
    try:
        provider, _ = split_model_key(key)
    except ValueError:
        return [f"{setting}: {key!r} is not of the form 'provider:model-id'"]
    if not is_allowed_provider(provider):
        return [f"{setting}: provider of {key} is not on the allow-list"]
    model = registry.get(key)
    if model is None:
        return [f"{setting}: {key} is not in models.json"]
    problems: list[str] = []
    if purpose not in model.purposes:
        article = "an" if purpose[0] in "aeiou" else "a"
        problems.append(f"{setting}: {key} is not {article} {purpose} model in models.json")
    if model.trains_on_inputs and not (settings.is_development and settings.LLM_ALLOW_TRAINING_PROVIDERS):
        problems.append(
            f"{setting}: {key} trains on inputs; it needs ENVIRONMENT=development "
            "and LLM_ALLOW_TRAINING_PROVIDERS=true"
        )
    if provider == "groq" and not settings.is_development and not settings.LLM_ZDR_CONFIRMED:
        problems.append(
            f"{setting}: {key} is a Groq model; outside development it needs "
            "LLM_ZDR_CONFIRMED=true (zero data retention checked in the Groq console)"
        )
    problems.extend(effort_problems(settings, model, purpose))
    return problems


def check_llm_policy(settings: Settings, registry: ModelRegistry | None = None) -> None:
    """Raise LLMPolicyError listing every problem, or return when the configuration is allowed."""
    registry = load_registry() if registry is None else registry
    problems: list[str] = []
    for purpose, setting in EFFORT_SETTINGS.items():
        if configured_effort(settings, purpose) not in ("", *EFFORT_VALUES):  # also when the chain is empty
            problems.append(f"{setting} must be empty, low, medium or high")
    for purpose in CHAIN_SETTINGS:
        for key in chain_keys(settings, purpose):
            problems.extend(key_problems(settings, registry, key, purpose))
    problems = list(dict.fromkeys(problems))  # one line per problem, in order
    if problems:
        raise LLMPolicyError(problems)

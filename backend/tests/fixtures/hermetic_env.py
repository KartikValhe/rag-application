"""
tests/fixtures/hermetic_env.py
──────────────────────────────
Tests are hermetic for chat and LLM settings (step 6a-15b).

A developer's backend/.env may switch chat on, hold a real provider key, name the model chains and set the
reasoning effort. None of that may reach a test: a default-value test would fail, and a test that wrongly built
a real client could call a real provider. The settings read the process environment first and the .env file
second, so one write of neutral values into the process environment, made before `app.core.config` builds the
first Settings object, hides everything the .env file or the shell holds for these names.

conftest.py calls `apply_hermetic_env(os.environ)` once, at the top, after the database guard and before any
other app import. Because the values stay in the environment, a rebuilt settings object (after
`get_settings.cache_clear()`) is neutral too. A test that needs a value sets it itself (monkeypatch, a
constructor argument, or an attribute override) and gets it.

Only these names are touched. Database, Redis, embedding model, retrieval and secret settings still come from
the environment as before. The dev scripts (llm_smoke, eval_chat, chat_e2e, chat_report, llm_run) are not tests,
never import this module, and read .env normally.
"""

from __future__ import annotations

from collections.abc import MutableMapping
from typing import Any

# Name -> neutral value, as the environment holds it (strings). CHAT_MAINT_DATABASE_URL is the one database URL
# in the list: it is the worker's maintenance connection, and a real password for it must never reach a test.
NEUTRAL_ENV: dict[str, str] = {
    "CHAT_RAG_ENABLED": "false",
    "LLM_ANSWER_CHAIN": "",
    "LLM_CONDENSE_CHAIN": "",
    "LLM_ANSWER_REASONING_EFFORT": "",
    "LLM_CONDENSE_REASONING_EFFORT": "",
    "GROQ_API_KEY": "",
    "OPENROUTER_API_KEY": "",
    "GEMINI_API_KEY": "",
    "LLM_ZDR_CONFIRMED": "false",
    "LLM_ALLOW_TRAINING_PROVIDERS": "false",
    "CHAT_MAINT_DATABASE_URL": "",
}


def apply_hermetic_env(env: MutableMapping[str, str]) -> None:
    """Set every name in NEUTRAL_ENV to its neutral value in `env`, replacing whatever it held.

    Settings names are case-insensitive, so a differently cased spelling in `env` (possible on Linux) is
    removed first; otherwise it could still be read."""
    for key in [k for k in env if k.upper() in NEUTRAL_ENV and k != k.upper()]:
        del env[key]
    env.update(NEUTRAL_ENV)


def _is_neutral(value: Any) -> bool:
    if hasattr(value, "get_secret_value"):
        return str(value.get_secret_value()) == ""
    if isinstance(value, bool):
        return value is False
    return value == ""


def non_neutral_fields(settings_obj: Any) -> list[str]:
    """Names from NEUTRAL_ENV whose value on `settings_obj` is not the neutral one (empty list = neutral)."""
    return [name for name in NEUTRAL_ENV if not _is_neutral(getattr(settings_obj, name))]

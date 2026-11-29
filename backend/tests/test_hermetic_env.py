"""
Step 6a-15b: the test suite is hermetic for chat and LLM settings.

A developer's backend/.env (chat switched on for the dev check, a real provider key, the two model chains, the
reasoning-effort values) must never reach a test. `tests/fixtures/hermetic_env.py` is the one place that makes
these names neutral in the test process, before the settings are first built. Everything else (database, Redis,
embedding model, retrieval, secrets) still comes from the environment. Fast: no database, no Redis, no model.
"""

from __future__ import annotations

import ast
import os
import re
from pathlib import Path
from typing import Any

import pytest
from pydantic import SecretStr

from app.core import config as config_module
from app.core.config import Settings
from tests.fixtures.hermetic_env import NEUTRAL_ENV, apply_hermetic_env, non_neutral_fields

BACKEND = Path(__file__).resolve().parent.parent
REPO = BACKEND.parent
CONFTEST = BACKEND / "tests" / "conftest.py"

# The owner's list (6a-15b brief), written out here on purpose: the module's table must equal it exactly.
EXPECTED_NEUTRAL = {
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

# What a developer's .env might hold: every name set to its "on" value.
HOSTILE = {
    "CHAT_RAG_ENABLED": "true",
    "LLM_ANSWER_CHAIN": "groq:openai/gpt-oss-120b",
    "LLM_CONDENSE_CHAIN": "groq:openai/gpt-oss-120b",
    "LLM_ANSWER_REASONING_EFFORT": "low",
    "LLM_CONDENSE_REASONING_EFFORT": "low",
    "GROQ_API_KEY": "gsk_hostile_not_a_real_key",
    "OPENROUTER_API_KEY": "sk-or-hostile-not-a-real-key",
    "GEMINI_API_KEY": "hostile-not-a-real-gemini-key",
    "LLM_ZDR_CONFIRMED": "true",
    "LLM_ALLOW_TRAINING_PROVIDERS": "true",
    "CHAT_MAINT_DATABASE_URL": "postgresql+asyncpg://app_chat_maint:hostile@db.example.com:5432/prod",
}

# Settings the neutralising must leave alone (they come from the environment as before).
LEFT_ALONE = {
    "DATABASE_URL": "postgresql+asyncpg://app_tenant:x@localhost:5433/ragplatform_test",
    "PLATFORM_DATABASE_URL": "postgresql+asyncpg://app_platform:x@localhost:5433/ragplatform_test",
    "WORKER_DATABASE_URL": "postgresql+asyncpg://app_worker:x@localhost:5433/ragplatform_test",
    "MIGRATION_DATABASE_URL": "postgresql+asyncpg://postgres:x@localhost:5433/ragplatform_test",
    "REDIS_URL": "redis://localhost:6379/1",
    "REDIS_PASSWORD": "pw",
    "SECRET_KEY": "a" * 64,
    "PLATFORM_SECRET_KEY": "b" * 64,
    "EMBEDDING_MODEL_DIR": "C:/models/e5-small",
    "RETRIEVAL_MIN_SIMILARITY": "0.84",
    "CHAT_MAX_OUTPUT_TOKENS": "600",
    "LLM_TENANT_DAILY_TOKENS": "300000",
    "ENVIRONMENT": "development",
}


def _write_env(directory: Path, values: dict[str, str]) -> None:
    (directory / ".env").write_text("".join(f"{k}={v}\n" for k, v in values.items()), encoding="utf-8")


def _restore_environ_afterwards(monkeypatch: pytest.MonkeyPatch) -> None:
    """Record the current value (or absence) of every neutralised name, so that a test that applies the
    neutralising to os.environ leaves the process exactly as it found it."""
    for name in NEUTRAL_ENV:
        monkeypatch.setenv(name, os.environ.get(name, ""))


# ── the table ────────────────────────────────────────────────────────────────────────────────────────

def test_the_neutral_table_is_exactly_the_owner_list() -> None:
    assert dict(NEUTRAL_ENV) == EXPECTED_NEUTRAL


def test_the_table_names_exist_in_settings_and_never_a_database_url_but_the_maintenance_one() -> None:
    names = {n.upper() for n in Settings.model_fields}
    assert set(NEUTRAL_ENV) <= names
    assert {n for n in NEUTRAL_ENV if n.endswith("DATABASE_URL")} == {"CHAT_MAINT_DATABASE_URL"}


# ── the function, on a plain dictionary ───────────────────────────────────────────────────────────

def test_a_hostile_environment_is_made_neutral() -> None:
    env = dict(HOSTILE)
    apply_hermetic_env(env)
    for name, value in EXPECTED_NEUTRAL.items():
        assert env[name] == value, name


def test_names_missing_from_the_environment_are_set_too() -> None:
    env: dict[str, str] = {}
    apply_hermetic_env(env)
    assert env == EXPECTED_NEUTRAL


def test_other_settings_are_left_exactly_as_they_were() -> None:
    env = {**LEFT_ALONE, **HOSTILE}
    apply_hermetic_env(env)
    for name, value in LEFT_ALONE.items():
        assert env[name] == value, f"{name} must not be touched"
    assert set(env) == set(LEFT_ALONE) | set(EXPECTED_NEUTRAL)


def test_a_differently_cased_name_cannot_slip_through() -> None:
    """Settings are case-insensitive, so `groq_api_key` in a Linux environment would be read as GROQ_API_KEY."""
    env = {"groq_api_key": "gsk_hostile", "Chat_Rag_Enabled": "true", "keep_me": "1"}
    apply_hermetic_env(env)
    assert {k.upper() for k in env} >= set(EXPECTED_NEUTRAL)
    assert "groq_api_key" not in env and "Chat_Rag_Enabled" not in env
    assert env["GROQ_API_KEY"] == "" and env["CHAT_RAG_ENABLED"] == "false"
    assert env["keep_me"] == "1"


def test_applying_twice_changes_nothing() -> None:
    env = dict(HOSTILE)
    apply_hermetic_env(env)
    once = dict(env)
    apply_hermetic_env(env)
    assert env == once


# ── the settings a test sees, with a hostile environment ───────────────────────────────────────────

def _assert_neutral(s: Settings) -> None:
    assert non_neutral_fields(s) == []
    assert s.CHAT_RAG_ENABLED is False
    assert s.LLM_ANSWER_CHAIN == "" and s.LLM_CONDENSE_CHAIN == ""
    assert s.LLM_ANSWER_REASONING_EFFORT == "" and s.LLM_CONDENSE_REASONING_EFFORT == ""
    for key in (s.GROQ_API_KEY, s.OPENROUTER_API_KEY, s.GEMINI_API_KEY, s.CHAT_MAINT_DATABASE_URL):
        assert key.get_secret_value() == ""
    assert s.LLM_ZDR_CONFIRMED is False and s.LLM_ALLOW_TRAINING_PROVIDERS is False


def test_the_checker_notices_every_name_in_the_table() -> None:
    """The checker itself must not be blind: each hostile value on its own is reported."""
    for name, value in HOSTILE.items():
        fields: dict[str, Any]
        if name.endswith(("_KEY", "_URL")):
            fields = {name: SecretStr(value)}
        elif value in ("true", "false"):
            fields = {name: value == "true"}
        else:
            fields = {name: value}
        assert non_neutral_fields(Settings.model_construct(**fields)) == [name], name


@pytest.mark.parametrize("where", ["process_env", "env_file", "both"])
def test_settings_stay_neutral_whatever_the_process_environment_and_the_env_file_hold(
    where: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The real .env is never read here: the working directory is a temp directory holding a hostile .env of
    its own. The hostile process-environment values are put in by monkeypatch (restored afterwards)."""
    monkeypatch.chdir(tmp_path)
    _restore_environ_afterwards(monkeypatch)
    if where in ("env_file", "both"):
        _write_env(tmp_path, HOSTILE)
    if where in ("process_env", "both"):
        for name, value in HOSTILE.items():
            monkeypatch.setenv(name, value)
    apply_hermetic_env(os.environ)  # type: ignore[arg-type]
    _assert_neutral(Settings())


def test_the_settings_cache_rebuilt_after_a_clear_is_neutral_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.chdir(tmp_path)
    _restore_environ_afterwards(monkeypatch)
    _write_env(tmp_path, HOSTILE)
    apply_hermetic_env(os.environ)  # type: ignore[arg-type]
    config_module.get_settings.cache_clear()
    try:
        _assert_neutral(config_module.get_settings())
    finally:
        config_module.get_settings.cache_clear()


def test_a_value_a_test_sets_on_purpose_is_still_used(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    _restore_environ_afterwards(monkeypatch)
    apply_hermetic_env(os.environ)  # type: ignore[arg-type]
    with monkeypatch.context() as m:
        m.setenv("CHAT_RAG_ENABLED", "true")
        m.setenv("LLM_ANSWER_REASONING_EFFORT", "medium")
        m.setenv("GROQ_API_KEY", "gsk_set_on_purpose")
        s = Settings()
        assert s.CHAT_RAG_ENABLED is True
        assert s.LLM_ANSWER_REASONING_EFFORT == "medium"
        assert s.GROQ_API_KEY.get_secret_value() == "gsk_set_on_purpose"
        assert set(non_neutral_fields(s)) == {"CHAT_RAG_ENABLED", "LLM_ANSWER_REASONING_EFFORT", "GROQ_API_KEY"}
    _assert_neutral(Settings())  # and it is neutral again once the test's own value is gone


def test_constructor_arguments_and_attribute_overrides_still_work() -> None:
    s = Settings(CHAT_RAG_ENABLED=True, LLM_ANSWER_CHAIN="groq:openai/gpt-oss-120b")  # type: ignore[arg-type]
    assert s.CHAT_RAG_ENABLED is True and s.LLM_ANSWER_CHAIN == "groq:openai/gpt-oss-120b"
    live = config_module.settings
    assert live.CHAT_RAG_ENABLED is False


# ── the live test process (the guard) ─────────────────────────────────────────────────────────────

def test_in_this_process_no_provider_key_is_set_and_no_chain_is_set() -> None:
    """Whatever backend/.env or the shell holds: the settings this process built at import are neutral, and so
    is one built now, and so is the environment itself. A test that needs a value sets it itself."""
    _assert_neutral(config_module.settings)
    _assert_neutral(Settings())
    upper = {k.upper(): v for k, v in os.environ.items()}
    for name, value in EXPECTED_NEUTRAL.items():
        assert upper.get(name) == value, f"{name} is not neutral in the process environment"
    for key in ("GROQ_API_KEY", "OPENROUTER_API_KEY", "GEMINI_API_KEY"):
        assert os.environ[key] == ""
    assert os.environ["LLM_ANSWER_CHAIN"] == "" and os.environ["LLM_CONDENSE_CHAIN"] == ""


def test_the_database_and_the_other_environment_settings_still_come_from_the_environment() -> None:
    """The four database URLs are still the `_test` database of the existing guard, Redis is the test Redis DB,
    and the secret keys are set: none of them was made neutral."""
    for name in ("DATABASE_URL", "PLATFORM_DATABASE_URL", "WORKER_DATABASE_URL", "MIGRATION_DATABASE_URL"):
        assert os.environ[name].endswith("_test"), name
        assert getattr(config_module.settings, name).endswith("_test"), name
    assert os.environ["REDIS_URL"] and os.environ["REDIS_URL"] == config_module.settings.REDIS_URL
    assert config_module.settings.SECRET_KEY and config_module.settings.PLATFORM_SECRET_KEY
    assert config_module.settings.SECRET_KEY != config_module.settings.PLATFORM_SECRET_KEY


# ── where the neutralising runs (before the settings are first built) ─────────────────────────────

def _top_level_calls_and_imports() -> list[tuple[int, str]]:
    """(line, text) of each top-level import of the app or tests packages and each top-level call in conftest."""
    tree = ast.parse(CONFTEST.read_text(encoding="utf-8"))
    out: list[tuple[int, str]] = []
    for node in tree.body:
        if isinstance(node, ast.ImportFrom) and node.module:
            out.append((node.lineno, f"from {node.module}"))
        elif isinstance(node, ast.Try):
            for sub in ast.walk(node):
                if isinstance(sub, ast.Call):
                    out.append((sub.lineno, ast.unparse(sub)))
        elif isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
            out.append((node.lineno, ast.unparse(node.value)))
    return out


def test_conftest_neutralises_before_any_app_module_that_builds_settings_is_imported() -> None:
    entries = _top_level_calls_and_imports()
    call_lines = [ln for ln, text in entries if text.startswith("apply_hermetic_env(")]
    assert len(call_lines) == 1, "conftest.py must call apply_hermetic_env exactly once, at the top level"
    call = call_lines[0]
    # Importing app.core.test_db_guard is fine (it builds no settings); every other app import must come after.
    risky = [ln for ln, text in entries if text.startswith("from app.") and "test_db_guard" not in text
             and ln < call]
    assert risky == [], f"conftest imports app modules (line {risky}) before the neutralising (line {call})"


def test_conftest_neutralises_after_the_database_guard_has_checked_its_urls() -> None:
    """The guard fills an empty CHAT_MAINT_DATABASE_URL with a default; the neutral (empty) value must win."""
    entries = _top_level_calls_and_imports()
    guard = [ln for ln, text in entries if text.startswith("apply_test_database_env(")]
    ours = [ln for ln, text in entries if text.startswith("apply_hermetic_env(")]
    assert guard and ours and guard[0] < ours[0]


# ── the dev scripts are not tests ──────────────────────────────────────────────────────────────

def test_no_app_code_or_dev_script_uses_the_test_neutralising() -> None:
    """llm_smoke, eval_chat, chat_e2e, chat_report and llm_run keep reading .env normally: nothing under app/
    may import the test helper or the test package."""
    offenders = []
    for path in (BACKEND / "app").rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        if re.search(r"hermetic_env|apply_hermetic|^\s*(from|import)\s+tests\b", text, flags=re.MULTILINE):
            offenders.append(str(path.relative_to(BACKEND)))
    assert offenders == []


# ── recommended effort values, step 6a-15b item 5 ─────────────────────────────────────────────────

@pytest.mark.parametrize("name", ["LLM_ANSWER_REASONING_EFFORT", "LLM_CONDENSE_REASONING_EFFORT"])
def test_the_code_default_stays_empty_and_env_example_recommends_low(name: str) -> None:
    assert Settings.model_fields[name].default == ""
    lines = (BACKEND / ".env.example").read_text(encoding="utf-8").splitlines()
    active = [ln for ln in lines if ln.startswith(f"{name}=")]
    assert active == [f"{name}=low"], f"{name} must be an active line with the value low in .env.example"


def test_env_example_explains_when_low_is_valid() -> None:
    text = (BACKEND / ".env.example").read_text(encoding="utf-8")
    i = text.index("LLM_ANSWER_REASONING_EFFORT=low")
    comment = text[max(0, i - 1500):i].lower()
    assert "recommended" in comment and "gpt-oss" in comment
    assert "refuses to start" in comment and "by design" in comment


def test_the_dev_runbook_says_the_same_in_its_settings_table() -> None:
    text = (REPO / "docs" / "dev-e2e-chat.md").read_text(encoding="utf-8")
    row = next(ln for ln in text.splitlines() if ln.startswith("| `LLM_ANSWER_REASONING_EFFORT`"))
    low = row.lower()
    assert "recommended" in low and "`low`" in row and "gpt-oss" in low
    assert "refuses to start" in low and "by design" in low


# ── the rule is written down ────────────────────────────────────────────────────────────────────────

def test_the_rule_is_in_the_test_documentation_and_the_backlog() -> None:
    claude = (REPO / "CLAUDE.md").read_text(encoding="utf-8").lower()
    readme = (REPO / "README.md").read_text(encoding="utf-8").lower()
    assert "tests are hermetic for chat and llm settings" in claude
    assert "tests are hermetic for chat and llm settings" in readme
    backlog = (REPO / "docs" / "backlog.md").read_text(encoding="utf-8")
    assert re.search(r"^\| B115 \| .*hermetic", backlog, flags=re.MULTILINE | re.IGNORECASE)

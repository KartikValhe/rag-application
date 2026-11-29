"""
tests/test_engine_config.py
───────────────────────────
Guard: the PRODUCTION engines keep asyncpg's statement cache OFF (statement_cache_size=0).

The API talks to Postgres through a transaction-mode pooler (Supavisor / pgBouncer), where a prepared
statement can land on a different server connection and fail with "prepared statement does not exist".
The test fixtures use the default cache for speed (see tests/conftest.py); this file makes sure nobody
"harmonises" the app engines with them by accident. It looks at the real asyncpg connection, not at the
source, so it also catches a changed `connect_args`.
"""

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from app.db.engine import engine, migration_engine, platform_engine

pytestmark = pytest.mark.asyncio


async def _stmt_cache_size(eng: AsyncEngine) -> int:
    async with eng.connect() as conn:
        raw = await conn.get_raw_connection()
        driver_conn = raw.driver_connection
        assert driver_conn is not None
        return int(driver_conn._config.statement_cache_size)  # type: ignore[attr-defined]


@pytest.mark.parametrize(
    "app_engine", [engine, platform_engine, migration_engine], ids=["api", "platform", "migration"]
)
async def test_app_engines_keep_the_statement_cache_off(app_engine: AsyncEngine) -> None:
    assert await _stmt_cache_size(app_engine) == 0


@pytest.mark.parametrize(
    "app_engine", [engine, platform_engine, migration_engine], ids=["api", "platform", "migration"]
)
async def test_app_engines_never_put_sql_parameters_into_an_error(app_engine: AsyncEngine) -> None:
    """Step 6a-13c (the chat log suite found it): a database error that escapes a route is logged by the server with
    its traceback, and SQLAlchemy's error text lists the statement's parameters, so a feedback comment (or any text a
    user sent) reached the log. With hide_parameters the error names the statement only."""
    import traceback
    import uuid

    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError

    canary = f"CANARYPARAM{uuid.uuid4().hex[:12]}"
    assert app_engine.sync_engine.hide_parameters is True
    async with app_engine.connect() as conn:
        with pytest.raises(DBAPIError) as caught:
            # division by zero: the server's own message holds no input, so only SQLAlchemy could add the value
            await conn.execute(text("SELECT CAST(:v AS text), 1 / 0"), {"v": canary})
    assert canary not in str(caught.value)
    assert canary not in "".join(traceback.format_exception(caught.value)), "the whole chain, as a server logs it"
    assert "SQL parameters hidden" in str(caught.value)


async def test_the_probe_can_tell_the_difference() -> None:
    """Meta-test: an engine WITHOUT the setting reports a non-zero cache, so the check above is real."""
    from app.core.config import settings

    plain = create_async_engine(settings.MIGRATION_DATABASE_URL)
    try:
        assert await _stmt_cache_size(plain) > 0
    finally:
        await plain.dispose()


# -- Step 6a-13d: every engine under app/ hides SQL parameters (the worker inserts chunk text) ------------------


def _parameter_hiding_engines() -> list[tuple[str, AsyncEngine]]:
    """One engine of each kind that is built by a function (not at import): worker claim, worker tenant, maintenance."""
    from app.core.config import settings
    from app.services.chat_maintenance import create_maintenance_engine
    from app.workers.db import WorkerDatabases

    url = settings.MIGRATION_DATABASE_URL
    databases = WorkerDatabases.from_urls(tenant_url=url, worker_url=url)
    return [
        ("worker_claim", databases.worker_engine),
        ("worker_tenant", databases.tenant_engine),
        ("maintenance", create_maintenance_engine(url)),
    ]


@pytest.mark.parametrize("kind", ["worker_claim", "worker_tenant", "maintenance"])
async def test_worker_and_maintenance_engines_never_put_sql_parameters_into_an_error(kind: str) -> None:
    """The worker inserts document chunks (tenant text) and the maintenance engine runs the chat clean-up: an error
    there is logged with its traceback too, so these engines hide the parameters like the API engines."""
    import traceback
    import uuid

    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError

    engines = dict(_parameter_hiding_engines())
    canary = f"CANARYWORKER{uuid.uuid4().hex[:12]}"
    try:
        eng = engines[kind]
        assert eng.sync_engine.hide_parameters is True
        async with eng.connect() as conn:
            with pytest.raises(DBAPIError) as caught:
                await conn.execute(text("SELECT CAST(:v AS text), 1 / 0"), {"v": canary})
        assert canary not in str(caught.value)
        assert canary not in "".join(traceback.format_exception(caught.value))
        assert "SQL parameters hidden" in str(caught.value)
    finally:
        for eng in engines.values():
            await eng.dispose()


async def test_every_engine_built_under_app_hides_sql_parameters() -> None:
    """Source guard: any call of create_async_engine or create_engine under app/ must say hide_parameters=True, so a
    new engine (a script, a worker, a reporting tool) cannot be added without it."""
    import ast
    from pathlib import Path

    app_dir = Path(__file__).resolve().parent.parent / "app"
    builders = {"create_async_engine", "create_engine"}
    seen = 0
    missing: list[str] = []
    for path in sorted(app_dir.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            func = node.func
            name = func.id if isinstance(func, ast.Name) else func.attr if isinstance(func, ast.Attribute) else ""
            if name not in builders:
                continue
            seen += 1
            ok = any(
                kw.arg == "hide_parameters" and isinstance(kw.value, ast.Constant) and kw.value.value is True
                for kw in node.keywords
            )
            if not ok:
                missing.append(f"{path.relative_to(app_dir)}:{node.lineno}")
    assert seen >= 5, f"the guard must really see the engines (it found {seen})"
    assert not missing, f"engines without hide_parameters=True: {missing}"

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

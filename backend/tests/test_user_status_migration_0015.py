"""
Migration 0015 (user status 'deleted'), read with a fake `op` (no database). Fast tier.

  - the upgrade swaps the users_status_check CHECK for one that also allows 'deleted' and issues no UPDATE, INSERT or
    DELETE: it never changes a row;
  - the downgrade restores the old CHECK, but refuses (changing nothing) while a row holds 'deleted', and needs a role
    that bypasses RLS to see every row.
The behaviour on a real database (a 'deleted' row is accepted) is in test_admin_user_lifecycle.py.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType, SimpleNamespace
from typing import Any

import pytest

VERSIONS = Path(__file__).resolve().parent.parent / "alembic" / "versions"


def _load() -> ModuleType:
    matches = sorted(VERSIONS.glob("0015_*.py"))
    assert len(matches) == 1, f"expected exactly one 0015 migration, found {matches}"
    spec = importlib.util.spec_from_file_location("migration_0015_static", matches[0])
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _FakeConn:
    def __init__(self, *, bypass: bool = True, deleted: int = 0) -> None:
        self.bypass = bypass
        self.deleted = deleted

    def execute(self, statement: Any, params: dict[str, Any] | None = None) -> Any:
        sql = " ".join(str(statement).split())
        if "rolsuper" in sql:
            return SimpleNamespace(scalar=lambda: self.bypass)
        if "status = 'deleted'" in sql:
            return SimpleNamespace(scalar=lambda: self.deleted)
        raise AssertionError(f"unexpected query: {sql}")


def _run(fn: str, monkeypatch: pytest.MonkeyPatch, conn: _FakeConn | None = None) -> list[str]:
    module = _load()
    executed: list[str] = []
    monkeypatch.setattr(
        module,
        "op",
        SimpleNamespace(
            get_bind=lambda: conn or _FakeConn(),
            execute=lambda stmt, *a, **k: executed.append(" ".join(str(stmt).split())),
        ),
    )
    getattr(module, fn)()
    return executed


def test_0015_follows_0014() -> None:
    module = _load()
    assert (module.revision, module.down_revision) == ("0015", "0014")


def test_upgrade_allows_deleted_and_never_changes_a_row(monkeypatch: pytest.MonkeyPatch) -> None:
    executed = _run("upgrade", monkeypatch)
    assert any("DROP CONSTRAINT users_status_check" in s for s in executed)
    add = [s for s in executed if "ADD CONSTRAINT users_status_check" in s]
    assert len(add) == 1
    assert "status IN ('pending', 'active', 'deactivated', 'deleted')" in add[0]
    for statement in executed:
        assert statement.upper().split()[0] not in {"UPDATE", "INSERT", "DELETE", "TRUNCATE"}, statement


def test_downgrade_restores_the_old_check_when_no_user_is_deleted(monkeypatch: pytest.MonkeyPatch) -> None:
    executed = _run("downgrade", monkeypatch)
    add = [s for s in executed if "ADD CONSTRAINT users_status_check" in s]
    assert len(add) == 1 and "'deleted'" not in add[0]


def test_downgrade_refuses_while_a_user_is_deleted_and_changes_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    module = _load()
    executed: list[str] = []
    monkeypatch.setattr(
        module,
        "op",
        SimpleNamespace(get_bind=lambda: _FakeConn(deleted=3), execute=lambda stmt, *a, **k: executed.append(str(stmt))),
    )
    with pytest.raises(RuntimeError, match="3 user row"):
        module.downgrade()
    assert executed == []


def test_downgrade_needs_a_role_that_bypasses_rls(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(RuntimeError, match="MIGRATION_DATABASE_URL"):
        _run("downgrade", monkeypatch, _FakeConn(bypass=False))

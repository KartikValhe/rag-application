"""
User lifecycle: a fourth user status, 'deleted' (soft delete with anonymisation).

  app.users.status was  CHECK (status IN ('pending', 'active', 'deactivated'))
                    is  CHECK (status IN ('pending', 'active', 'deactivated', 'deleted'))

Only the CHECK changes. No table, column, index, grant or policy is touched, and no row is changed: the upgrade is a
metadata swap that adds one allowed value. A deleted user keeps its row (so the audit log, the documents it uploaded
and every other foreign key stay valid); the application rewrites its name and e-mail and removes its sessions, roles,
enrolments and assignments (app/services/rbac.py, delete_user_safely).

The downgrade refuses to run while any row holds 'deleted'. Turning those rows into 'deactivated' would make them look
like ordinary deactivated accounts that an admin could reactivate, and deleting them would break foreign keys, so the
owner decides what happens to them first. Nothing is changed when it refuses.

Revision ID: 0015
Revises: 0014
"""

from collections.abc import Sequence

from sqlalchemy import text

from alembic import op

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CONSTRAINT = "users_status_check"


def _require_rls_bypass() -> None:
    conn = op.get_bind()
    ok = conn.execute(text("SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user")).scalar()
    if not ok:
        raise RuntimeError(
            "Migration 0015 must run as a role that is a superuser or has BYPASSRLS (use MIGRATION_DATABASE_URL). "
            "app.users has FORCE ROW LEVEL SECURITY, so any other role sees no row and the downgrade check for "
            "deleted users would pass without looking."
        )


def upgrade() -> None:
    op.execute(f"ALTER TABLE app.users DROP CONSTRAINT {CONSTRAINT}")
    op.execute(
        f"ALTER TABLE app.users ADD CONSTRAINT {CONSTRAINT} "
        "CHECK (status IN ('pending', 'active', 'deactivated', 'deleted'))"
    )


def downgrade() -> None:
    _require_rls_bypass()
    conn = op.get_bind()
    deleted = conn.execute(text("SELECT count(*) FROM app.users WHERE status = 'deleted'")).scalar()
    if deleted:
        raise RuntimeError(
            f"Migration 0015 cannot be undone: {deleted} user row(s) hold the status 'deleted', which the old CHECK "
            "does not allow. Nothing was changed. Turning them into 'deactivated' would make anonymised accounts look "
            "reactivatable, so the owner decides what those rows hold first."
        )
    op.execute(f"ALTER TABLE app.users DROP CONSTRAINT {CONSTRAINT}")
    op.execute(
        f"ALTER TABLE app.users ADD CONSTRAINT {CONSTRAINT} CHECK (status IN ('pending', 'active', 'deactivated'))"
    )

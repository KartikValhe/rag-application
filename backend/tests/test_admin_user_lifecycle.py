"""
tests/test_admin_user_lifecycle.py
──────────────────────────────────
Tenant-admin user lifecycle: ACTIVATE (undo a deactivation) and DELETE (soft delete with anonymisation).

  POST   /api/v1/admin/users/{id}/activate    deactivated -> active
  DELETE /api/v1/admin/users/{id}             any non-deleted status -> deleted, personal data removed
  PATCH  /api/v1/admin/users/{id}/deactivate  (existing) now also refuses a deleted user

Every rule has its own test. Rules and the test that guards each one are listed in docs/api/phase4.md section "User
lifecycle" and in the report of the step. Real Postgres (RLS) and Redis; no mocks for the database.
"""

import asyncio
import json
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import HTTPException
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import (
    create_access_token,
    generate_email_token,
    hash_email_token,
    hash_password,
)
from app.core.tenant_db import tenant_session_context
from app.db.models.academic import Enrollment, TeacherAssignment
from app.db.models.audit import AuditLog
from app.db.models.auth import EmailToken, Invitation, RefreshToken
from app.db.models.document import Document, DocumentVersion
from app.db.models.rbac import Role, UserRole
from app.db.models.tenant import PlatformAdmin, Tenant
from app.db.models.user import User
from app.services import auth as auth_service
from app.services.rbac import (
    assign_user_role,
    deactivate_user_safely,
    delete_user_safely,
)
from tests.fixtures.academic_world import AcademicWorld, create_document_graph

pytestmark = pytest.mark.asyncio

PASSWORD = "Password123!"


def _in_days(days: int) -> datetime:
    return datetime.now(UTC) + timedelta(days=days)


# ── Helpers ───────────────────────────────────────────────────────────────────


def _headers(tenant: Tenant, caller: User) -> dict[str, str]:
    token = create_access_token(tenant_id=str(tenant.id), user_id=str(caller.id), is_admin=caller.is_admin)
    return {"Authorization": f"Bearer {token}", "X-Tenant-Slug": tenant.slug}


async def _make_user(
    raw_db: AsyncSession,
    tenant: Tenant,
    *,
    status: str = "active",
    is_admin: bool = False,
    role: str | None = None,
    label: str = "u",
) -> User:
    user = User(
        tenant_id=tenant.id,
        email=f"{label}-{uuid.uuid4().hex}@example.com",
        full_name=f"Person {label} {uuid.uuid4().hex[:6]}",
        password_hash=hash_password(PASSWORD),
        status=status,
        is_admin=is_admin,
    )
    raw_db.add(user)
    await raw_db.flush()
    role_name = role or ("tenant_admin" if is_admin else None)
    if role_name:
        role_id = (
            await raw_db.execute(select(Role.id).where(Role.tenant_id == tenant.id, Role.name == role_name))
        ).scalar_one()
        raw_db.add(UserRole(tenant_id=tenant.id, user_id=user.id, role_id=role_id))
    await raw_db.commit()
    return user


async def _row(raw_db: AsyncSession, tenant: Tenant, user_id: uuid.UUID) -> User:
    return (await raw_db.execute(select(User).where(User.tenant_id == tenant.id, User.id == user_id).execution_options(populate_existing=True))).scalar_one()


async def _audit(raw_db: AsyncSession, tenant: Tenant, action: str, target: uuid.UUID) -> list[AuditLog]:
    res = await raw_db.execute(
        select(AuditLog).where(
            AuditLog.tenant_id == tenant.id, AuditLog.action == action, AuditLog.target_id == str(target)
        )
    )
    return list(res.scalars().all())


async def _login(client: AsyncClient, tenant: Tenant, email: str, password: str = PASSWORD):  # type: ignore[no-untyped-def]
    return await client.post(
        "/api/v1/auth/login", json={"email": email, "password": password, "tenant_slug": tenant.slug}
    )


async def _refresh(client: AsyncClient, tenant: Tenant, cookies):  # type: ignore[no-untyped-def]
    client.cookies.clear()
    client.cookies.update(cookies)
    return await client.post(
        "/api/v1/auth/refresh", headers={"X-Tenant-Slug": tenant.slug, "X-Requested-With": "XMLHttpRequest"}
    )


async def _active_admin_count(raw_db: AsyncSession, tenant: Tenant) -> int:
    return (
        await raw_db.execute(
            select(func.count()).select_from(User).where(
                User.tenant_id == tenant.id, User.status == "active", User.is_admin.is_(True)
            )
        )
    ).scalar_one()


# ══ A. ACTIVATE ═══════════════════════════════════════════════════════════════


async def test_activate_turns_a_deactivated_user_active(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    user = await _make_user(raw_db, tenant_a, status="deactivated")
    resp = await client.post(f"/api/v1/admin/users/{user.id}/activate", headers=_headers(tenant_a, admin_a))
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "active"
    assert body["id"] == str(user.id)
    assert (await _row(raw_db, tenant_a, user.id)).status == "active"


async def test_deactivated_user_cannot_log_in_and_activated_user_can(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User, user_a: User
) -> None:
    ok = await _login(client, tenant_a, user_a.email)
    assert ok.status_code == 200

    off = await client.patch(f"/api/v1/admin/users/{user_a.id}/deactivate", headers=_headers(tenant_a, admin_a))
    assert off.status_code == 200
    blocked = await _login(client, tenant_a, user_a.email)
    assert blocked.status_code == 403
    assert blocked.json()["detail"]["code"] == "account_deactivated"

    on = await client.post(f"/api/v1/admin/users/{user_a.id}/activate", headers=_headers(tenant_a, admin_a))
    assert on.status_code == 200
    again = await _login(client, tenant_a, user_a.email)
    assert again.status_code == 200
    assert "access_token" in again.json()


async def test_activate_does_not_bring_old_refresh_tokens_back(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User, user_a: User
) -> None:
    old_session = await _login(client, tenant_a, user_a.email)
    assert old_session.status_code == 200
    old_cookies = old_session.cookies

    off = await client.patch(f"/api/v1/admin/users/{user_a.id}/deactivate", headers=_headers(tenant_a, admin_a))
    on = await client.post(f"/api/v1/admin/users/{user_a.id}/activate", headers=_headers(tenant_a, admin_a))
    assert (off.status_code, on.status_code) == (200, 200)

    # No refresh token survives the deactivation, and activation did not create one.
    left = (
        await raw_db.execute(
            select(func.count()).select_from(RefreshToken).where(
                RefreshToken.tenant_id == tenant_a.id, RefreshToken.user_id == user_a.id
            )
        )
    ).scalar_one()
    assert left == 0
    stale = await _refresh(client, tenant_a, old_cookies)
    assert stale.status_code == 401


@pytest.mark.parametrize("status", ["active", "pending"])
async def test_activate_refuses_a_user_that_is_not_deactivated(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User, status: str
) -> None:
    user = await _make_user(raw_db, tenant_a, status=status)
    resp = await client.post(f"/api/v1/admin/users/{user.id}/activate", headers=_headers(tenant_a, admin_a))
    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "user_not_deactivated"
    assert (await _row(raw_db, tenant_a, user.id)).status == status


async def test_activate_can_never_bring_back_a_deleted_user(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    user = await _make_user(raw_db, tenant_a)
    assert (await client.delete(f"/api/v1/admin/users/{user.id}", headers=_headers(tenant_a, admin_a))).status_code == 204
    resp = await client.post(f"/api/v1/admin/users/{user.id}/activate", headers=_headers(tenant_a, admin_a))
    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "user_deleted"
    assert (await _row(raw_db, tenant_a, user.id)).status == "deleted"


async def test_activate_cross_tenant_id_is_the_generic_404(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, tenant_b: Tenant, admin_a: User
) -> None:
    other = await _make_user(raw_db, tenant_b, status="deactivated")
    cross = await client.post(f"/api/v1/admin/users/{other.id}/activate", headers=_headers(tenant_a, admin_a))
    missing = await client.post(f"/api/v1/admin/users/{uuid.uuid4()}/activate", headers=_headers(tenant_a, admin_a))
    assert cross.status_code == 404
    assert cross.json()["detail"]["code"] == "user_not_found"
    assert cross.json() == missing.json()
    assert (await _row(raw_db, tenant_b, other.id)).status == "deactivated"


async def test_activate_needs_user_manage(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User, user_a: User
) -> None:
    target = await _make_user(raw_db, tenant_a, status="deactivated")
    anonymous = await client.post(f"/api/v1/admin/users/{target.id}/activate")
    assert anonymous.status_code in (401, 403)
    as_student = await client.post(f"/api/v1/admin/users/{target.id}/activate", headers=_headers(tenant_a, user_a))
    assert as_student.status_code == 403
    assert (await _row(raw_db, tenant_a, target.id)).status == "deactivated"


async def test_activate_writes_an_audit_event_without_personal_data(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    user = await _make_user(raw_db, tenant_a, status="deactivated")
    email, name = user.email, user.full_name
    assert (await client.post(f"/api/v1/admin/users/{user.id}/activate", headers=_headers(tenant_a, admin_a))).status_code == 200
    rows = await _audit(raw_db, tenant_a, "user:activate", user.id)
    assert len(rows) == 1
    assert rows[0].actor_id == admin_a.id
    assert rows[0].target_type == "user"
    dump = json.dumps(rows[0].details)
    assert email not in dump and name not in dump


# ══ Users list exposes the status ═════════════════════════════════════════════


async def test_user_list_shows_status_and_hides_deleted_by_default(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    active = await _make_user(raw_db, tenant_a, label="act")
    off = await _make_user(raw_db, tenant_a, status="deactivated", label="off")
    gone = await _make_user(raw_db, tenant_a, label="gone")
    assert (await client.delete(f"/api/v1/admin/users/{gone.id}", headers=_headers(tenant_a, admin_a))).status_code == 204

    resp = await client.get("/api/v1/admin/users?limit=200", headers=_headers(tenant_a, admin_a))
    assert resp.status_code == 200
    data = resp.json()
    by_id = {u["id"]: u for u in data["items"]}
    assert by_id[str(active.id)]["status"] == "active"
    assert by_id[str(off.id)]["status"] == "deactivated"
    assert str(gone.id) not in by_id
    # The total agrees with the visible rows: a deleted user is not counted either.
    assert data["total"] == len(data["items"])
    assert all(u["status"] != "deleted" for u in data["items"])

    only_deleted = await client.get("/api/v1/admin/users?status_filter=deleted", headers=_headers(tenant_a, admin_a))
    assert [u["id"] for u in only_deleted.json()["items"]] == [str(gone.id)]
    assert only_deleted.json()["total"] == 1


# ══ B. DELETE ═════════════════════════════════════════════════════════════════


async def test_delete_anonymises_the_row_and_keeps_it(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    user = await _make_user(raw_db, tenant_a, role="teacher", label="victim")
    old_email, old_name = user.email, user.full_name
    resp = await client.delete(f"/api/v1/admin/users/{user.id}", headers=_headers(tenant_a, admin_a))
    assert resp.status_code == 204
    assert resp.content == b""

    row = await _row(raw_db, tenant_a, user.id)  # the row is kept: other tables still point at it
    assert row.status == "deleted"
    assert row.password_hash is None
    assert row.is_admin is False
    assert row.full_name != old_name
    assert row.email != old_email
    assert row.email.endswith("@deleted.invalid")  # reserved, non-routable
    assert str(user.id) in row.email  # unique per user, so two deletions never collide
    assert old_email.split("@")[0] not in row.email
    assert old_name not in (row.full_name, row.email)
    # No row of the tenant still carries the old address.
    still = (await raw_db.execute(select(func.count()).select_from(User).where(User.email == old_email))).scalar_one()
    assert still == 0


async def test_delete_removes_sessions_tokens_roles_enrolments_and_assignments(
    client: AsyncClient, raw_db: AsyncSession, academic_world: AcademicWorld
) -> None:
    wt = academic_world.a
    headers = {"Authorization": f"Bearer {wt.token(wt.admin)}", "X-Tenant-Slug": wt.tenant.slug}
    # Give the teacher a refresh token and an e-mail token, like a user that has been active.
    raw_db.add(
        RefreshToken(
            tenant_id=wt.id, user_id=wt.t1.id, token_hash=uuid.uuid4().hex, expires_at=_in_days(1)
        )
    )
    raw_db.add(
        EmailToken(
            tenant_id=wt.id, user_id=wt.t1.id, token_hash=uuid.uuid4().hex, purpose="reset_password",
            expires_at=_in_days(1),
        )
    )
    await raw_db.commit()

    async def counts(user: User) -> dict[str, int]:
        out = {}
        for name, model in (
            ("refresh", RefreshToken), ("email_tokens", EmailToken), ("roles", UserRole),
            ("assignments", TeacherAssignment), ("enrolments", Enrollment),
        ):
            out[name] = (
                await raw_db.execute(select(func.count()).select_from(model).where(model.tenant_id == wt.id, model.user_id == user.id))
            ).scalar_one()
        return out

    before_t = await counts(wt.t1)
    assert before_t["refresh"] == 1 and before_t["email_tokens"] == 1 and before_t["roles"] == 1 and before_t["assignments"] == 3
    before_s = await counts(wt.s1)
    assert before_s["roles"] == 1 and before_s["enrolments"] == 2

    assert (await client.delete(f"/api/v1/admin/users/{wt.t1.id}", headers=headers)).status_code == 204
    assert (await client.delete(f"/api/v1/admin/users/{wt.s1.id}", headers=headers)).status_code == 204
    assert set((await counts(wt.t1)).values()) == {0}
    assert set((await counts(wt.s1)).values()) == {0}
    # Other people are untouched.
    assert (await counts(wt.t2))["assignments"] == 2
    assert (await counts(wt.s2))["enrolments"] == 1


async def test_delete_keeps_the_documents_the_user_uploaded(
    client: AsyncClient, raw_db: AsyncSession, academic_world: AcademicWorld
) -> None:
    wt = academic_world.a
    graph = await create_document_graph(
        raw_db, wt, subject_name="Math", class_names=("10-A",), uploader=wt.t1
    )
    await raw_db.commit()
    headers = {"Authorization": f"Bearer {wt.token(wt.admin)}", "X-Tenant-Slug": wt.tenant.slug}
    assert (await client.delete(f"/api/v1/admin/users/{wt.t1.id}", headers=headers)).status_code == 204

    doc = (await raw_db.execute(select(Document).where(Document.tenant_id == wt.id, Document.id == graph.document.id).execution_options(populate_existing=True))).scalar_one()
    assert doc.deleted_at is None
    assert doc.created_by == wt.t1.id  # authorship stays by id
    version = (
        await raw_db.execute(select(DocumentVersion).where(DocumentVersion.tenant_id == wt.id, DocumentVersion.document_id == doc.id).execution_options(populate_existing=True))
    ).scalar_one()
    assert version.uploaded_by == wt.t1.id
    assert version.status == "published"


async def test_deleted_user_cannot_use_an_old_access_token_or_refresh_or_log_in(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User, user_a: User
) -> None:
    session = await _login(client, tenant_a, user_a.email)
    assert session.status_code == 200
    access = session.json()["access_token"]
    cookies = session.cookies

    assert (await client.delete(f"/api/v1/admin/users/{user_a.id}", headers=_headers(tenant_a, admin_a))).status_code == 204

    me = await client.get("/api/v1/admin/users", headers={"Authorization": f"Bearer {access}", "X-Tenant-Slug": tenant_a.slug})
    assert me.status_code == 401
    assert (await _refresh(client, tenant_a, cookies)).status_code == 401
    assert (await _login(client, tenant_a, user_a.email)).status_code == 401  # old address is gone
    # The placeholder address is not even accepted as an e-mail by the login schema (422); 401 would be fine too.
    assert (await _login(client, tenant_a, (await _row(raw_db, tenant_a, user_a.id)).email)).status_code in (401, 422)


async def test_a_deleted_row_cannot_log_in_even_if_it_somehow_has_a_password(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant
) -> None:
    """Defence in depth: a password reset could write a hash onto the placeholder row. Login must still refuse."""
    ghost = await _make_user(raw_db, tenant_a, status="deleted", label="ghost")
    resp = await _login(client, tenant_a, ghost.email)
    assert resp.status_code in (401, 403)
    assert "access_token" not in resp.json()


async def test_password_reset_and_email_verification_never_touch_a_deleted_user(
    raw_db: AsyncSession, tenant_a: Tenant
) -> None:
    ghost = await _make_user(raw_db, tenant_a, status="deleted", label="ghost2")
    # Reset request for the placeholder address: no token is created.
    async with tenant_session_context(str(tenant_a.id)) as db:
        await auth_service.request_password_reset(email=ghost.email, tenant=tenant_a, db=db)
    tokens = (await raw_db.execute(select(func.count()).select_from(EmailToken).where(EmailToken.user_id == ghost.id))).scalar_one()
    assert tokens == 0

    # A leftover verify token must not turn the deleted row active.
    raw = generate_email_token()
    raw_db.add(
        EmailToken(
            tenant_id=tenant_a.id, user_id=ghost.id, token_hash=hash_email_token(raw), purpose="verify_email",
            expires_at=_in_days(1),
        )
    )
    await raw_db.commit()
    with pytest.raises(HTTPException) as err:
        async with tenant_session_context(str(tenant_a.id)) as db:
            await auth_service.verify_email(raw_token=raw, db=db)
    assert err.value.status_code == 400
    assert (await _row(raw_db, tenant_a, ghost.id)).status == "deleted"


async def test_a_reset_link_never_sets_a_password_on_a_deleted_user(raw_db: AsyncSession, tenant_a: Tenant) -> None:
    ghost = await _make_user(raw_db, tenant_a, status="deleted", label="ghost4")
    await raw_db.execute(update(User).where(User.tenant_id == tenant_a.id, User.id == ghost.id).values(password_hash=None))
    raw = generate_email_token()
    raw_db.add(
        EmailToken(
            tenant_id=tenant_a.id, user_id=ghost.id, token_hash=hash_email_token(raw), purpose="reset_password",
            expires_at=_in_days(1),
        )
    )
    await raw_db.commit()
    async with tenant_session_context(str(tenant_a.id)) as db:
        await auth_service.reset_password(raw_token=raw, new_password="BrandNewPassw0rd!", db=db)
    row = await _row(raw_db, tenant_a, ghost.id)
    assert row.password_hash is None and row.status == "deleted"


async def test_old_email_can_be_registered_or_invited_again_after_delete(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    await raw_db.execute(update(Tenant).where(Tenant.id == tenant_a.id).values(registration_mode="open"))
    await raw_db.commit()
    first = await _make_user(raw_db, tenant_a, label="again")
    second = await _make_user(raw_db, tenant_a, label="again2")
    assert (await client.delete(f"/api/v1/admin/users/{first.id}", headers=_headers(tenant_a, admin_a))).status_code == 204
    assert (await client.delete(f"/api/v1/admin/users/{second.id}", headers=_headers(tenant_a, admin_a))).status_code == 204

    reg = await client.post(
        "/api/v1/auth/register",
        json={"email": first.email, "full_name": "Back Again", "password": PASSWORD, "tenant_slug": tenant_a.slug},
    )
    assert reg.status_code == 201, reg.text
    assert reg.json()["user_id"] != str(first.id)  # a new account, not the old one

    inv = await client.post(
        "/api/v1/admin/users/invite", headers=_headers(tenant_a, admin_a), json={"email": second.email, "role_name": "student"}
    )
    assert inv.status_code == 201, inv.text


async def test_delete_cancels_and_scrubs_invitations_to_the_old_address(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    user = await _make_user(raw_db, tenant_a, label="inv")
    old_email = user.email
    raw_db.add_all(
        [
            Invitation(
                tenant_id=tenant_a.id, email=old_email, token_hash=uuid.uuid4().hex, status=s, invited_by=admin_a.id,
                expires_at=_in_days(7),
            )
            for s in ("pending", "accepted")
        ]
    )
    await raw_db.commit()
    assert (await client.delete(f"/api/v1/admin/users/{user.id}", headers=_headers(tenant_a, admin_a))).status_code == 204
    rows = (await raw_db.execute(select(Invitation).where(Invitation.tenant_id == tenant_a.id, Invitation.invited_by == admin_a.id).execution_options(populate_existing=True))).scalars().all()
    assert all(r.email != old_email for r in rows)
    assert not [r for r in rows if r.status == "pending" and r.email.endswith("@deleted.invalid")]


async def test_delete_writes_an_audit_event_with_ids_only(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    user = await _make_user(raw_db, tenant_a, label="audited")
    old_email, old_name = user.email, user.full_name
    assert (await client.delete(f"/api/v1/admin/users/{user.id}", headers=_headers(tenant_a, admin_a))).status_code == 204
    rows = await _audit(raw_db, tenant_a, "user:delete", user.id)
    assert len(rows) == 1
    row = rows[0]
    assert row.actor_id == admin_a.id and row.target_type == "user" and row.target_id == str(user.id)
    dump = json.dumps(row.details) + str(row.target_id)
    assert old_email not in dump and old_name not in dump and old_email.split("@")[0] not in dump
    assert "@" not in json.dumps(row.details)


async def test_delete_can_remove_a_deactivated_or_pending_user(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    for status in ("deactivated", "pending"):
        user = await _make_user(raw_db, tenant_a, status=status)
        assert (await client.delete(f"/api/v1/admin/users/{user.id}", headers=_headers(tenant_a, admin_a))).status_code == 204
        assert (await _row(raw_db, tenant_a, user.id)).status == "deleted"


# ── Delete: guards (each rule has its own test) ───────────────────────────────


async def test_admin_cannot_delete_self(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    resp = await client.delete(f"/api/v1/admin/users/{admin_a.id}", headers=_headers(tenant_a, admin_a))
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "cannot_delete_self"
    row = await _row(raw_db, tenant_a, admin_a.id)
    assert row.status == "active" and row.email == admin_a.email


async def test_admin_cannot_deactivate_self_has_a_stable_code(
    client: AsyncClient, tenant_a: Tenant, admin_a: User
) -> None:
    resp = await client.patch(f"/api/v1/admin/users/{admin_a.id}/deactivate", headers=_headers(tenant_a, admin_a))
    assert resp.status_code == 400
    assert resp.json()["detail"]["code"] == "cannot_deactivate_self"


async def test_delete_of_the_last_active_admin_is_refused(
    raw_db: AsyncSession, tenant_a: Tenant, admin_a: User, user_a: User
) -> None:
    async with tenant_session_context(str(tenant_a.id)) as db:
        caller = (await db.execute(select(User).where(User.id == user_a.id))).scalar_one()
        with pytest.raises(HTTPException) as err:
            await delete_user_safely(tenant_id=tenant_a.id, caller=caller, target_user_id=admin_a.id, db=db)
    assert err.value.status_code == 400
    assert err.value.detail["code"] == "last_admin_protection"  # type: ignore[index]
    row = await _row(raw_db, tenant_a, admin_a.id)
    assert row.status == "active" and row.is_admin is True


async def test_deactivate_of_the_last_active_admin_is_refused(
    raw_db: AsyncSession, tenant_a: Tenant, admin_a: User, user_a: User
) -> None:
    async with tenant_session_context(str(tenant_a.id)) as db:
        caller = (await db.execute(select(User).where(User.id == user_a.id))).scalar_one()
        with pytest.raises(HTTPException) as err:
            await deactivate_user_safely(tenant_id=tenant_a.id, caller=caller, target_user_id=admin_a.id, db=db)
    assert err.value.detail["code"] == "last_admin_protection"  # type: ignore[index]
    assert (await _row(raw_db, tenant_a, admin_a.id)).status == "active"


async def test_a_second_admin_can_be_deleted_while_one_other_admin_remains(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    other = await _make_user(raw_db, tenant_a, is_admin=True, label="admin2")
    assert (await client.delete(f"/api/v1/admin/users/{other.id}", headers=_headers(tenant_a, admin_a))).status_code == 204
    gone = await _row(raw_db, tenant_a, other.id)
    assert gone.status == "deleted" and gone.is_admin is False
    assert await _active_admin_count(raw_db, tenant_a) == 1
    roles = (await raw_db.execute(select(func.count()).select_from(UserRole).where(UserRole.user_id == other.id))).scalar_one()
    assert roles == 0


async def test_a_deactivated_admin_can_be_deleted_even_when_only_one_active_admin_is_left(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    """The last-admin rule protects ACTIVE admins; an already deactivated admin is not one of them."""
    off = await _make_user(raw_db, tenant_a, status="deactivated", is_admin=True, label="admin-off")
    resp = await client.delete(f"/api/v1/admin/users/{off.id}", headers=_headers(tenant_a, admin_a))
    assert resp.status_code == 204, resp.text
    assert (await _row(raw_db, tenant_a, off.id)).status == "deleted"


async def test_two_admins_deleting_each_other_at_once_leave_one_admin(
    raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    """Deterministic race: the first delete is still open (uncommitted) when the second one starts."""
    admin_b = await _make_user(raw_db, tenant_a, is_admin=True, label="admin-b")

    async def second() -> None:
        async with tenant_session_context(str(tenant_a.id)) as db2:
            caller2 = (await db2.execute(select(User).where(User.id == admin_b.id))).scalar_one()
            await delete_user_safely(tenant_id=tenant_a.id, caller=caller2, target_user_id=admin_a.id, db=db2)

    async with tenant_session_context(str(tenant_a.id)) as db1:
        caller1 = (await db1.execute(select(User).where(User.id == admin_a.id))).scalar_one()
        await delete_user_safely(tenant_id=tenant_a.id, caller=caller1, target_user_id=admin_b.id, db=db1)
        task = asyncio.create_task(second())
        await asyncio.sleep(0.5)
        assert not task.done(), "the second delete must wait for the first one (tenant admin lock)"
    with pytest.raises(HTTPException) as err:
        await task
    assert err.value.detail["code"] == "last_admin_protection"  # type: ignore[index]
    assert await _active_admin_count(raw_db, tenant_a) == 1


async def test_two_admins_deleting_the_same_user_at_once_delete_it_only_once(
    raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    """The target row is locked: the second delete waits, re-reads the committed status and is refused."""
    admin_b = await _make_user(raw_db, tenant_a, is_admin=True, label="admin-b3")
    victim = await _make_user(raw_db, tenant_a, label="victim2")

    async def second() -> None:
        async with tenant_session_context(str(tenant_a.id)) as db2:
            caller2 = (await db2.execute(select(User).where(User.id == admin_b.id))).scalar_one()
            await delete_user_safely(tenant_id=tenant_a.id, caller=caller2, target_user_id=victim.id, db=db2)

    async with tenant_session_context(str(tenant_a.id)) as db1:
        caller1 = (await db1.execute(select(User).where(User.id == admin_a.id))).scalar_one()
        await delete_user_safely(tenant_id=tenant_a.id, caller=caller1, target_user_id=victim.id, db=db1)
        task = asyncio.create_task(second())
        await asyncio.sleep(0.5)
        assert not task.done(), "the second delete must wait for the row lock of the first one"
    with pytest.raises(HTTPException) as err:
        await task
    assert err.value.detail["code"] == "user_already_deleted"  # type: ignore[index]
    assert len(await _audit(raw_db, tenant_a, "user:delete", victim.id)) == 1


async def test_two_admins_deleting_each_other_over_http_never_leave_zero_admins(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    admin_b = await _make_user(raw_db, tenant_a, is_admin=True, label="admin-b2")
    r1, r2 = await asyncio.gather(
        client.delete(f"/api/v1/admin/users/{admin_b.id}", headers=_headers(tenant_a, admin_a)),
        client.delete(f"/api/v1/admin/users/{admin_a.id}", headers=_headers(tenant_a, admin_b)),
    )
    assert sorted([r1.status_code, r2.status_code])[0] == 204
    assert await _active_admin_count(raw_db, tenant_a) == 1


async def test_platform_accounts_are_not_reachable_through_the_tenant_routes(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User, platform_admin: PlatformAdmin, platform_token: str
) -> None:
    # A platform admin id is not a tenant user id: same generic 404 as any unknown id, nothing changes.
    for method, path in (
        ("DELETE", f"/api/v1/admin/users/{platform_admin.id}"),
        ("POST", f"/api/v1/admin/users/{platform_admin.id}/activate"),
        ("PATCH", f"/api/v1/admin/users/{platform_admin.id}/deactivate"),
    ):
        resp = await client.request(method, path, headers=_headers(tenant_a, admin_a))
        assert resp.status_code == 404, (method, resp.text)
        assert resp.json()["detail"]["code"] == "user_not_found"
    row = (await raw_db.execute(select(PlatformAdmin).where(PlatformAdmin.id == platform_admin.id).execution_options(populate_existing=True))).scalar_one()
    assert row.is_active is True and row.full_name == "Platform Superadmin"

    # And a platform token does not open the tenant route at all.
    victim = await _make_user(raw_db, tenant_a)
    resp = await client.delete(
        f"/api/v1/admin/users/{victim.id}",
        headers={"Authorization": f"Bearer {platform_token}", "X-Tenant-Slug": tenant_a.slug},
    )
    assert resp.status_code in (401, 403)
    assert (await _row(raw_db, tenant_a, victim.id)).status == "active"


async def test_delete_of_an_already_deleted_user_is_a_clear_error(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    user = await _make_user(raw_db, tenant_a)
    assert (await client.delete(f"/api/v1/admin/users/{user.id}", headers=_headers(tenant_a, admin_a))).status_code == 204
    again = await client.delete(f"/api/v1/admin/users/{user.id}", headers=_headers(tenant_a, admin_a))
    assert again.status_code == 409
    assert again.json()["detail"]["code"] == "user_already_deleted"
    assert len(await _audit(raw_db, tenant_a, "user:delete", user.id)) == 1  # the refusal wrote nothing


async def test_deactivate_refuses_a_deleted_user_so_it_cannot_be_reactivated_later(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    user = await _make_user(raw_db, tenant_a)
    await client.delete(f"/api/v1/admin/users/{user.id}", headers=_headers(tenant_a, admin_a))
    resp = await client.patch(f"/api/v1/admin/users/{user.id}/deactivate", headers=_headers(tenant_a, admin_a))
    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "user_deleted"
    assert (await _row(raw_db, tenant_a, user.id)).status == "deleted"


async def test_delete_cross_tenant_id_is_the_generic_404(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, tenant_b: Tenant, admin_a: User, user_b: User
) -> None:
    cross = await client.delete(f"/api/v1/admin/users/{user_b.id}", headers=_headers(tenant_a, admin_a))
    missing = await client.delete(f"/api/v1/admin/users/{uuid.uuid4()}", headers=_headers(tenant_a, admin_a))
    assert cross.status_code == 404
    assert cross.json()["detail"]["code"] == "user_not_found"
    assert cross.json() == missing.json()
    row = await _row(raw_db, tenant_b, user_b.id)
    assert row.status == "active" and row.email == user_b.email and row.password_hash is not None


async def test_delete_needs_user_manage(
    client: AsyncClient, raw_db: AsyncSession, tenant_a: Tenant, admin_a: User, user_a: User
) -> None:
    victim = await _make_user(raw_db, tenant_a)
    assert (await client.delete(f"/api/v1/admin/users/{victim.id}")).status_code in (401, 403)
    as_student = await client.delete(f"/api/v1/admin/users/{victim.id}", headers=_headers(tenant_a, user_a))
    assert as_student.status_code == 403
    assert (await _row(raw_db, tenant_a, victim.id)).status == "active"


async def test_a_role_cannot_be_assigned_to_a_deleted_user(
    raw_db: AsyncSession, tenant_a: Tenant, admin_a: User
) -> None:
    ghost = await _make_user(raw_db, tenant_a, status="deleted", label="ghost3")
    teacher_role = (await raw_db.execute(select(Role.id).where(Role.tenant_id == tenant_a.id, Role.name == "teacher"))).scalar_one()
    async with tenant_session_context(str(tenant_a.id)) as db:
        caller = (await db.execute(select(User).where(User.id == admin_a.id))).scalar_one()
        with pytest.raises(HTTPException) as err:
            await assign_user_role(
                tenant_id=tenant_a.id, caller=caller, target_user_id=ghost.id, role_id=teacher_role, db=db
            )
    assert err.value.status_code == 404
    assert err.value.detail["code"] == "user_not_found"  # type: ignore[index]

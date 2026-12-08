"""
app/api/v1/admin.py
────────────────────
Tenant-admin routes.  All routes require is_admin=True on the current user.

Routes:
  GET    /admin/users
  PATCH  /admin/users/{user_id}/deactivate
  POST   /admin/users/{user_id}/activate
  DELETE /admin/users/{user_id}            (soft delete with anonymisation)
  POST   /admin/users/invite
  GET    /admin/invitations/accept   (public — no auth, token in query param)
  POST   /admin/users/import
  GET    /admin/settings/registration-mode
  PATCH  /admin/settings/registration-mode
  GET    /admin/pending-approvals
  POST   /admin/pending-approvals/{user_id}/approve
  POST   /admin/pending-approvals/{user_id}/reject
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, status
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AdminUser, TenantDB
from app.core.authz import public_endpoint, require
from app.core.tenant_db import get_platform_session
from app.db.models.tenant import Tenant
from app.db.models.user import User
from app.services.audit import record_audit_event
from app.services.invitation import accept_invitation, bulk_import_users, create_invitation
from app.services.rbac import activate_user, deactivate_user_safely, delete_user_safely

router = APIRouter(prefix="/admin", tags=["admin"])


# ── Schemas ───────────────────────────────────────────────────────────────────

class UserResponse(BaseModel):
    id: str
    email: str
    full_name: str
    is_admin: bool
    status: str
    created_at: str


class UserListResponse(BaseModel):
    items: list[UserResponse]
    total: int


class InviteRequest(BaseModel):
    email: EmailStr
    role_name: str = Field("student", pattern=r"^(student|teacher|admin)$")


class InviteResponse(BaseModel):
    invitation_id: str
    email: str
    message: str


class AcceptInvitationRequest(BaseModel):
    token: str
    full_name: str = Field(..., min_length=1, max_length=200)
    password: str = Field(..., min_length=8, max_length=128)


class RegistrationModeResponse(BaseModel):
    registration_mode: str


class RegistrationModeUpdateRequest(BaseModel):
    registration_mode: str = Field(..., pattern=r"^(open|approval|invite_only)$")


class ImportResultRow(BaseModel):
    row_number: int
    email: str
    full_name: str
    role_name: str
    success: bool
    error: str | None


class ImportResponse(BaseModel):
    total: int
    succeeded: int
    failed: int
    rows: list[ImportResultRow]


class TimezoneResponse(BaseModel):
    timezone: str


class TimezoneUpdateRequest(BaseModel):
    timezone: str = Field(..., max_length=64, description="Valid IANA timezone, e.g. 'Asia/Kolkata'")


# ── Routes ────────────────────────────────────────────────────────────────────

@router.get("/users", response_model=UserListResponse, dependencies=[Depends(require("user:manage"))])
async def list_users(
    admin: AdminUser,
    db: TenantDB,
    status_filter: str | None = Query(None),
    skip: int = Query(0, ge=0),
    limit: int = Query(50, ge=1, le=200),
) -> UserListResponse:
    """
    List the users of this tenant. Deleted (anonymised) users are hidden unless status_filter=deleted asks for them.
    """
    # One condition for the page and for the total, so the two always agree.
    status_condition = User.status == status_filter if status_filter else User.status != "deleted"
    query = select(User).where(User.tenant_id == admin.tenant_id, status_condition)
    result = await db.execute(query.offset(skip).limit(limit))
    users = result.scalars().all()
    # Total count without pagination.
    count_stmt = select(func.count()).select_from(User).where(User.tenant_id == admin.tenant_id, status_condition)
    count_result = await db.execute(count_stmt)
    total = count_result.scalar_one()
    return UserListResponse(
        items=[_to_user_response(u) for u in users],
        total=total,
    )


@router.patch("/users/{user_id}/deactivate", response_model=UserResponse, dependencies=[Depends(require("user:manage"))])
async def deactivate_user(
    user_id: uuid.UUID,
    admin: AdminUser,
    db: TenantDB,
) -> UserResponse:
    """Deactivate a user with last-admin and self-deactivation protection."""
    user = await deactivate_user_safely(
        tenant_id=admin.tenant_id,
        caller=admin,
        target_user_id=user_id,
        db=db,
    )
    return _to_user_response(user)


@router.post("/users/{user_id}/activate", response_model=UserResponse, dependencies=[Depends(require("user:manage"))])
async def activate_user_route(
    user_id: uuid.UUID,
    request: Request,
    admin: AdminUser,
    db: TenantDB,
) -> UserResponse:
    """Activate a deactivated user again. Old sessions stay revoked: the user logs in again."""
    user = await activate_user(
        tenant_id=admin.tenant_id,
        caller=admin,
        target_user_id=user_id,
        request=request,
        db=db,
    )
    return _to_user_response(user)


@router.delete(
    "/users/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require("user:manage"))],
)
async def delete_user_route(
    user_id: uuid.UUID,
    request: Request,
    admin: AdminUser,
    db: TenantDB,
) -> None:
    """
    Delete a user: soft delete with anonymisation. The row stays so the audit log and uploaded documents stay valid;
    name, e-mail, password, sessions, roles, enrolments and assignments are removed.
    """
    await delete_user_safely(
        tenant_id=admin.tenant_id,
        caller=admin,
        target_user_id=user_id,
        request=request,
        db=db,
    )


@router.post("/users/invite", response_model=InviteResponse, status_code=status.HTTP_201_CREATED, dependencies=[Depends(require("user:manage"))])
async def invite_user(
    body: InviteRequest,
    admin: AdminUser,
    db: TenantDB,
    platform_db: AsyncSession = Depends(get_platform_session),
) -> InviteResponse:
    """Send an invitation email to a new user."""
    # Fetch tenant metadata (need the name for the email).
    tenant_result = await platform_db.execute(
        select(Tenant).where(Tenant.id == admin.tenant_id)
    )
    tenant = tenant_result.scalar_one()

    invitation = await create_invitation(
        tenant=tenant,
        email=body.email,
        role_name=body.role_name,
        invited_by_user=admin,
        db=db,
    )
    return InviteResponse(
        invitation_id=str(invitation.id),
        email=invitation.email,
        message="Invitation sent.",
    )


@router.post("/invitations/accept", response_model=dict, dependencies=[Depends(public_endpoint())])
async def accept_invitation_route(
    body: AcceptInvitationRequest,
    platform_db: AsyncSession = Depends(get_platform_session),
) -> dict[str, str]:
    """
    Public endpoint: accept an invitation link.
    Works without an existing user session by finding the invitation's tenant.
    """
    from app.core.security import hash_email_token
    from app.core.tenant_db import tenant_session_context
    from app.db.models.auth import Invitation

    token_h = hash_email_token(body.token)
    result = await platform_db.execute(
        select(Invitation).where(Invitation.token_hash == token_h)
    )
    invitation = result.scalar_one_or_none()
    if invitation is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"code": "invalid_token", "message": "Invitation is invalid or expired."},
        )

    async with tenant_session_context(str(invitation.tenant_id)) as tenant_db:
        user = await accept_invitation(
            raw_token=body.token, full_name=body.full_name, password=body.password, db=tenant_db
        )
    return {"message": "Account created. You can now log in.", "user_id": str(user.id)}


@router.post("/users/import", response_model=ImportResponse, dependencies=[Depends(require("user:manage"))])
async def import_users(
    admin: AdminUser,
    db: TenantDB,
    platform_db: AsyncSession = Depends(get_platform_session),
    file: UploadFile = File(..., description="CSV with columns: email, full_name, role_name"),
) -> ImportResponse:
    """Bulk-import users from a CSV file."""
    if not file.filename or not file.filename.lower().endswith(".csv"):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"code": "invalid_file_type", "message": "File must be a .csv."},
        )
    contents = await file.read()
    MAX_FILE_BYTES = 2 * 1024 * 1024  # 2MB
    if len(contents) > MAX_FILE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail={"code": "file_too_large", "message": "CSV file exceeds maximum limit of 2MB."},
        )

    tenant_result = await platform_db.execute(
        select(Tenant).where(Tenant.id == admin.tenant_id)
    )
    tenant = tenant_result.scalar_one()

    rows = await bulk_import_users(
        csv_content=contents, tenant=tenant, imported_by=admin, db=db
    )
    succeeded = sum(1 for r in rows if r.success)
    return ImportResponse(
        total=len(rows),
        succeeded=succeeded,
        failed=len(rows) - succeeded,
        rows=[
            ImportResultRow(
                row_number=r.row_number,
                email=r.email,
                full_name=r.full_name,
                role_name=r.role_name,
                success=r.success,
                error=r.error,
            )
            for r in rows
        ],
    )


@router.get("/settings/registration-mode", response_model=RegistrationModeResponse, dependencies=[Depends(require("branding:manage"))])
async def get_registration_mode(
    admin: AdminUser,
    platform_db: AsyncSession = Depends(get_platform_session),
) -> RegistrationModeResponse:
    result = await platform_db.execute(
        select(Tenant).where(Tenant.id == admin.tenant_id)
    )
    tenant = result.scalar_one()
    return RegistrationModeResponse(registration_mode=tenant.registration_mode)


@router.patch("/settings/registration-mode", response_model=RegistrationModeResponse, dependencies=[Depends(require("branding:manage"))])
async def set_registration_mode(
    body: RegistrationModeUpdateRequest,
    admin: AdminUser,
    request: Request,
    db: TenantDB,
    platform_db: AsyncSession = Depends(get_platform_session),
) -> RegistrationModeResponse:
    """
    Change how people can register. The tenants row is still written on the platform pool
    (app_platform); the audit entry goes through the tenant session, which is the only one
    allowed to write the tenant's audit log. The audit write comes after the update, so a failed
    audit write raises and both sessions roll back (the two commits are separate, see backlog).
    """
    old_mode = (
        await platform_db.execute(select(Tenant.registration_mode).where(Tenant.id == admin.tenant_id))
    ).scalar_one()
    await platform_db.execute(
        update(Tenant)
        .where(Tenant.id == admin.tenant_id)
        .values(registration_mode=body.registration_mode)
    )
    await record_audit_event(
        tenant_id=admin.tenant_id,
        action="tenant:update_registration_mode",
        target_type="tenant",
        target_id=str(admin.tenant_id),
        details={"previous_mode": old_mode, "new_mode": body.registration_mode},
        actor_id=admin.id,
        request=request,
        db=db,
    )
    return RegistrationModeResponse(registration_mode=body.registration_mode)


@router.get("/settings/timezone", response_model=TimezoneResponse)
async def get_tenant_timezone_setting(
    admin: Annotated[User, Depends(require("settings:manage"))],
    db: TenantDB,
) -> TimezoneResponse:
    """Get the configured timezone for this tenant."""
    # scalar_one(): the caller's own row must be visible; no silent default timezone.
    result = await db.execute(select(Tenant.timezone).where(Tenant.id == admin.tenant_id))
    return TimezoneResponse(timezone=result.scalar_one())


@router.patch("/settings/timezone", response_model=TimezoneResponse)
async def set_tenant_timezone_setting(
    body: TimezoneUpdateRequest,
    admin: Annotated[User, Depends(require("settings:manage"))],
    request: Request,
    db: TenantDB,
) -> TimezoneResponse:
    """
    Update the tenant timezone, validated against IANA zoneinfo.
    The change and its audit event share the tenant session's single transaction:
    if the audit write fails, the change is rolled back.
    """
    tz_clean = body.timezone.strip()
    try:
        from zoneinfo import ZoneInfo
        ZoneInfo(tz_clean)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"code": "invalid_timezone", "message": f"'{tz_clean}' is not a valid IANA timezone name."},
        ) from None

    old_tz = (await db.execute(select(Tenant.timezone).where(Tenant.id == admin.tenant_id))).scalar_one()
    await db.execute(update(Tenant).where(Tenant.id == admin.tenant_id).values(timezone=tz_clean))

    await record_audit_event(
        tenant_id=admin.tenant_id,
        action="tenant:update_timezone",
        target_type="tenant",
        target_id=str(admin.tenant_id),
        details={"previous_timezone": old_tz, "new_timezone": tz_clean},
        actor_id=admin.id,
        request=request,
        db=db,
    )

    return TimezoneResponse(timezone=tz_clean)


@router.get("/pending-approvals", response_model=UserListResponse, dependencies=[Depends(require("user:manage"))])
async def list_pending_approvals(
    admin: AdminUser,
    db: TenantDB,
) -> UserListResponse:
    query = select(User).where(User.tenant_id == admin.tenant_id, User.status == "pending")
    result = await db.execute(query)
    users = result.scalars().all()
    count_stmt = select(func.count()).select_from(User).where(User.tenant_id == admin.tenant_id, User.status == "pending")
    count_result = await db.execute(count_stmt)
    total = count_result.scalar_one()
    return UserListResponse(items=[_to_user_response(u) for u in users], total=total)


@router.post("/pending-approvals/{user_id}/approve", response_model=UserResponse, dependencies=[Depends(require("user:manage"))])
async def approve_user(
    user_id: uuid.UUID,
    admin: AdminUser,
    db: TenantDB,
) -> UserResponse:
    result = await db.execute(
        select(User).where(User.tenant_id == admin.tenant_id, User.id == user_id)
    )
    user = result.scalar_one_or_none()
    if user is None or user.status != "pending":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    await db.execute(
        update(User)
        .where(User.tenant_id == admin.tenant_id, User.id == user_id)
        .values(status="active")
    )
    await db.refresh(user)
    return _to_user_response(user)


@router.post("/pending-approvals/{user_id}/reject", response_model=UserResponse, dependencies=[Depends(require("user:manage"))])
async def reject_user(
    user_id: uuid.UUID,
    admin: AdminUser,
    db: TenantDB,
) -> UserResponse:
    result = await db.execute(
        select(User).where(User.tenant_id == admin.tenant_id, User.id == user_id)
    )
    user = result.scalar_one_or_none()
    if user is None or user.status != "pending":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    await db.execute(
        update(User)
        .where(User.tenant_id == admin.tenant_id, User.id == user_id)
        .values(status="deactivated")
    )
    await db.refresh(user)
    return _to_user_response(user)


# ── Helpers ───────────────────────────────────────────────────────────────────

def _to_user_response(user: User) -> UserResponse:
    return UserResponse(
        id=str(user.id),
        email=user.email,
        full_name=user.full_name,
        is_admin=user.is_admin,
        status=user.status,
        created_at=str(user.created_at),
    )


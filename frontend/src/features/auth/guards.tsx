import React from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./AuthContext";
import { usePermission } from "@/hooks/usePermission";
import { getPlatformToken } from "@/api/client";
import { Spinner } from "@/components/ui";
import { AppShell } from "@/components/layout/AppShell";
import { ForbiddenState } from "@/components/layout/ForbiddenState";
import { forbiddenBack, postLoginPath } from "./landing";
import { loginRedirectState } from "./loginRedirect";
import { hasPortalRole, isAdminUser, isStudentOrAdminUser, isStudentRole, isTeacherOrAdminUser, isTeacherRole } from "./routeAccess";

// The button of every 403 page is the user's OWN portal, or the no-access page for a user with no role (step 6b-15). It is never a
// fixed portal: a student used to be offered the teacher portal.
const ForbiddenPage: React.FC<{ title: string; description: string }> = ({ title, description }) => {
  const { user } = useAuth();
  const back = forbiddenBack(user);
  return (
    <AppShell>
      <ForbiddenState title={title} description={description} backPath={back.path} backLabel={back.label} />
    </AppShell>
  );
};

export const ProtectedRoute: React.FC<{
  children: React.ReactNode;
  /** Only users who hold a role with a portal (B195, step 6b-12b: the member dashboard). A user with no role gets the 403 page. */
  portalOnly?: boolean;
}> = ({ children, portalOnly = false }) => {
  const { user, isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={loginRedirectState(location)} replace />;
  }

  if (portalOnly && !hasPortalRole(user)) {
    return <ForbiddenPage title="Access Required (403)" description="Your account does not have access to this page." />;
  }

  return <>{children}</>;
};

export const AdminRoute: React.FC<{
  children: React.ReactNode;
  permission?: string;
}> = ({ children, permission }) => {
  const { user, isAuthenticated, isLoading } = useAuth();
  const { can } = usePermission();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={loginRedirectState(location)} replace />;
  }

  if (!isAdminUser(user)) {
    return (
      <ForbiddenPage title="Administrative Access Required (403)" description="You do not have administrative permissions to view or manage this academic section." />
    );
  }

  if (permission && !can(permission)) {
    return (
      <ForbiddenPage title="Administrative Access Required (403)" description="You do not have permission to view or manage this section." />
    );
  }

  return <>{children}</>;
};

export const TeacherRoute: React.FC<{
  children: React.ReactNode;
  permission?: string;
  /** Only users with the teacher role (step 6b-14, the Settings page). A tenant admin without the role is refused, like a student. */
  teacherOnly?: boolean;
}> = ({ children, permission, teacherOnly = false }) => {
  const { user, isAuthenticated, isLoading } = useAuth();
  const { can } = usePermission();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={loginRedirectState(location)} replace />;
  }

  if (teacherOnly && !isTeacherRole(user)) {
    return (
      <ForbiddenPage title="Faculty Access Required (403)" description="These settings are available to teachers only." />
    );
  }

  if (!isTeacherOrAdminUser(user)) {
    return (
      <ForbiddenPage title="Faculty Access Required (403)" description="You do not have permission to access the teaching faculty portal." />
    );
  }

  if (permission && !can(permission)) {
    return (
      <ForbiddenPage title="Faculty Access Required (403)" description="You do not have permission to access this section." />
    );
  }

  return <>{children}</>;
};

export const StudentRoute: React.FC<{
  children: React.ReactNode;
  /**
   * Only users with the student role (step 6b-6, the chat page). Tenant admins, who may enter the other student pages, are refused
   * here, and so are teachers: teacher and admin preview of the chat comes in a later step.
   */
  studentOnly?: boolean;
}> = ({ children, studentOnly = false }) => {
  const { user, isAuthenticated, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={loginRedirectState(location)} replace />;
  }

  if (studentOnly && !isStudentRole(user)) {
    return (
      <ForbiddenPage title="Student Access Required (403)" description="The study assistant is available to students only." />
    );
  }

  if (!isStudentOrAdminUser(user)) {
    return (
      <ForbiddenPage title="Student Access Required (403)" description="You do not have permission to access the student learning portal." />
    );
  }

  return <>{children}</>;
};

export const PublicRoute: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { isAuthenticated, user, isLoading } = useAuth();
  const location = useLocation();

  if (isLoading) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Spinner size="lg" />
      </div>
    );
  }

  if (isAuthenticated) {
    // One place decides (landing.ts): admin, teacher or student page; a student with a saved deep link goes there.
    const from = (location.state as { from?: unknown } | null)?.from;
    return <Navigate to={postLoginPath(user, from)} replace />;
  }

  return <>{children}</>;
};

export const PlatformRoute: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const token = getPlatformToken();
  const location = useLocation();

  if (!token) {
    return <Navigate to="/platform/login" state={{ from: location }} replace />;
  }

  return <>{children}</>;
};


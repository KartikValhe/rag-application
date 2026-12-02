import React from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./AuthContext";
import { usePermission } from "@/hooks/usePermission";
import { getPlatformToken } from "@/api/client";
import { Spinner } from "@/components/ui";
import { AppShell } from "@/components/layout/AppShell";
import { ForbiddenState } from "@/components/layout/ForbiddenState";
import { postLoginPath } from "./landing";
import { loginRedirectState } from "./loginRedirect";
import { isAdminUser, isStudentOrAdminUser, isStudentRole, isTeacherOrAdminUser, isTeacherRole } from "./routeAccess";

export const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { isAuthenticated, isLoading } = useAuth();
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
    const isTeacher = isTeacherRole(user);
    return (
      <AppShell>
        <ForbiddenState
          title="Administrative Access Required (403)"
          description="You do not have administrative permissions to view or manage this academic section."
          backPath={isTeacher ? "/teacher/dashboard" : "/student/dashboard"}
          backLabel={isTeacher ? "Return to Teacher Portal" : "Return to Student Portal"}
        />
      </AppShell>
    );
  }

  if (permission && !can(permission)) {
    return (
      <AppShell>
        <ForbiddenState
          title="Administrative Access Required (403)"
          description="You do not have permission to view or manage this section."
          backPath="/admin"
          backLabel="Return to Admin Overview"
        />
      </AppShell>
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
    const isAdmin = isAdminUser(user);
    return (
      <AppShell>
        <ForbiddenState
          title="Faculty Access Required (403)"
          description="These settings are available to teachers only."
          backPath={isAdmin ? "/admin" : "/student/dashboard"}
          backLabel={isAdmin ? "Return to Admin Overview" : "Return to Student Portal"}
        />
      </AppShell>
    );
  }

  if (!isTeacherOrAdminUser(user)) {
    return (
      <AppShell>
        <ForbiddenState
          title="Faculty Access Required (403)"
          description="You do not have permission to access the teaching faculty portal."
          backPath="/student/dashboard"
          backLabel="Return to Student Portal"
        />
      </AppShell>
    );
  }

  if (permission && !can(permission)) {
    return (
      <AppShell>
        <ForbiddenState
          title="Faculty Access Required (403)"
          description="You do not have permission to access this section."
          backPath="/teacher/dashboard"
          backLabel="Return to Teacher Portal"
        />
      </AppShell>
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
    const isAdmin = isAdminUser(user);
    return (
      <AppShell>
        <ForbiddenState
          title="Student Access Required (403)"
          description="The study assistant is available to students only."
          backPath={isAdmin ? "/admin" : "/teacher/dashboard"}
          backLabel={isAdmin ? "Return to Admin Overview" : "Return to Teacher Portal"}
        />
      </AppShell>
    );
  }

  if (!isStudentOrAdminUser(user)) {
    return (
      <AppShell>
        <ForbiddenState
          title="Student Access Required (403)"
          description="You do not have permission to access the student learning portal."
          backPath="/teacher/dashboard"
          backLabel="Return to Teacher Portal"
        />
      </AppShell>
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


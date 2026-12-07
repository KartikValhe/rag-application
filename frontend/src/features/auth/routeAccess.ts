// Which signed-in role may open which in-app area (fix 6b-6b). Pure: no React, no router, no imports, so node:test can run it.
//
// This is the ONE place that says who may open a page. The route guards in guards.tsx call the role predicates below (they no
// longer repeat the role lists), and landing.ts uses ROUTE_ACCESS to decide whether a saved deep link may be followed.
// A test reads App.tsx and fails when a guarded route is missing here or has another guard than the one written here.
// Default is deny: a path that is not in the table is not allowed.

export interface AccessUser {
  isAdmin?: boolean;
  roles?: string[];
}

type MaybeUser = AccessUser | null | undefined;

/** A tenant admin (the flag or the role). */
export function isAdminUser(user: MaybeUser): boolean {
  return Boolean(user?.isAdmin || user?.roles?.includes("tenant_admin"));
}

export function isTeacherRole(user: MaybeUser): boolean {
  return Boolean(user?.roles?.includes("teacher"));
}

export function isStudentRole(user: MaybeUser): boolean {
  return Boolean(user?.roles?.includes("student"));
}

/** Does this user hold a role that has a portal (tenant admin, teacher or student)? A user with no role, or only an unknown one, does not (step 6b-15). */
export function hasPortalRole(user: MaybeUser): boolean {
  return isAdminUser(user) || isTeacherRole(user) || isStudentRole(user);
}

export function isTeacherOrAdminUser(user: MaybeUser): boolean {
  return isAdminUser(user) || isTeacherRole(user);
}

export function isStudentOrAdminUser(user: MaybeUser): boolean {
  return isAdminUser(user) || isStudentRole(user);
}

/** The page of a signed-in user who holds no role with a portal (step 6b-15). */
export const NO_ACCESS_PATH = "/no-access";

/** The guard that protects a route: AdminRoute, TeacherRoute, TeacherRoute teacherOnly, StudentRoute, StudentRoute studentOnly, ProtectedRoute, ProtectedRoute portalOnly. */
export type RouteGuard = "admin" | "teacher" | "teacherOnly" | "student" | "studentOnly" | "member" | "portal";

export const GUARD_RULES: Readonly<Record<RouteGuard, (user: MaybeUser) => boolean>> = {
  admin: isAdminUser,
  teacher: isTeacherOrAdminUser,
  teacherOnly: isTeacherRole,
  student: isStudentOrAdminUser,
  studentOnly: isStudentRole,
  member: (user) => user != null,
  // B195 (step 6b-12b): any user who holds a role with a portal. A user with no role, or only an unknown one, is refused.
  portal: hasPortalRole,
};

/** Every guarded route of App.tsx. ":name" matches one non-empty segment. Public, platform and development routes are absent on purpose. */
export const ROUTE_ACCESS: ReadonlyArray<{ readonly path: string; readonly guard: RouteGuard }> = [
  { path: "/admin", guard: "admin" },
  { path: "/admin/roles", guard: "admin" },
  { path: "/admin/academic", guard: "admin" },
  { path: "/admin/enrollments", guard: "admin" },
  { path: "/admin/assignments", guard: "admin" },
  { path: "/admin/users", guard: "admin" },
  { path: "/admin/audit", guard: "admin" },
  { path: "/admin/branding", guard: "admin" },
  { path: "/admin/timetables", guard: "admin" },
  { path: "/admin/schedule", guard: "admin" },
  { path: "/admin/materials", guard: "admin" },
  { path: "/admin/materials/usage", guard: "admin" },
  { path: "/admin/materials/:documentId", guard: "admin" },
  // The Settings page (6b-14), one address per portal. Each is open to its own role only, so a role never reaches another role's settings.
  { path: "/admin/settings", guard: "admin" },
  // B195 (6b-12b): the member dashboard is for users who hold a portal role. A user with no role has /no-access and nothing else.
  { path: "/dashboard", guard: "portal" },
  // The neutral page for a signed-in user with no role or an unknown role (6b-15). Open to every signed-in user, to nobody else.
  { path: NO_ACCESS_PATH, guard: "member" },
  { path: "/teacher/dashboard", guard: "teacher" },
  { path: "/teacher/classes", guard: "teacher" },
  { path: "/teacher/classes/:classId", guard: "teacher" },
  { path: "/teacher/schedule", guard: "teacher" },
  { path: "/teacher/timetables", guard: "teacher" },
  { path: "/teacher/materials", guard: "teacher" },
  { path: "/teacher/materials/:documentId", guard: "teacher" },
  { path: "/teacher/settings", guard: "teacherOnly" },
  { path: "/student/dashboard", guard: "student" },
  { path: "/student/classes", guard: "student" },
  { path: "/student/classes/:classId", guard: "student" },
  { path: "/student/schedule", guard: "student" },
  { path: "/student/settings", guard: "studentOnly" },
  { path: "/chat", guard: "studentOnly" },
  { path: "/chat/:conversationId", guard: "studentOnly" },
  // The teacher and admin preview of the chat (6b-12a): the same page under its own address. A student never opens it, and
  // a teacher or admin never opens the student-only /chat above.
  { path: "/preview/chat", guard: "teacher" },
  { path: "/preview/chat/:conversationId", guard: "teacher" },
];

/** The address of the preview chat page (teachers and tenant admins). */
export const PREVIEW_CHAT_PATH = "/preview/chat";

const PARAM_VALUE = /^[A-Za-z0-9_-]{1,128}$/;

function matches(pattern: string, segments: string[]): boolean {
  const parts = pattern.split("/").slice(1);
  if (parts.length !== segments.length) return false;
  return parts.every((part, i) => (part.startsWith(":") ? PARAM_VALUE.test(segments[i]) : part === segments[i]));
}

/**
 * May this signed-in user open this path? `pathname` is the path part only (no query, no hash). Whole segments are compared,
 * never prefixes, so "/chatter" is not "/chat". Anything odd (no leading slash, an empty segment, a dot segment, a percent
 * sign, a backslash, a space or control character) is refused, and so is every path that is not in the table.
 */
export function canOpenPath(user: MaybeUser, pathname: unknown): boolean {
  if (typeof pathname !== "string" || !pathname.startsWith("/") || pathname.length > 2048) return false;
  if (/[\s\u0000-\u001f\u007f\\%]/.test(pathname)) return false;
  const segments = pathname.slice(1).split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return false;
  const rule = ROUTE_ACCESS.find((entry) => matches(entry.path, segments));
  return rule !== undefined && GUARD_RULES[rule.guard](user);
}

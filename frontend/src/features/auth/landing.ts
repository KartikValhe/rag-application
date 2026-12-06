// Where a signed-in user lands (step 6b-6). Pure: no React, no router, so node:test can run it. The only import is routeAccess.ts,
// which says which role may open which page (fix 6b-6b: a saved link is followed only when the role may open it).
//
// Before 6b-6 this choice was written twice (LoginPage, PublicRoute) and was: admin to /admin, teacher to /teacher/dashboard,
// everybody else to /student/dashboard. Step 6b-6 sent a student to the chat page. Step 6b-15: a user who holds no role with a
// portal (no role, or only an unknown one) is no longer sent to the student dashboard, where the 403 page met them. They land on
// the neutral no-access page. This file is also the ONE source of "the portal of this user" (portalFor), which the 403 page uses
// for its button, so the two can never name different places.

import { canOpenPath, isAdminUser, isStudentRole, isTeacherRole, NO_ACCESS_PATH, PREVIEW_CHAT_PATH } from "./routeAccess.ts";

export { NO_ACCESS_PATH };
export const STUDENT_CHAT_PATH = "/chat";
/** The student's other main page. The chat page links to it, and it never redirects back to the chat page. */
export const STUDENT_HOME_PATH = "/student/dashboard";
/** The platform administrator's portal (a separate sign-in; it never goes through this file's saved-link rules). */
export const PLATFORM_PORTAL_PATH = "/platform";

export interface LandingUser {
  isAdmin?: boolean;
  roles?: string[];
  /** True only for a platform administrator. Tenant sessions never carry it; kept so the one table covers all four portals. */
  isPlatformAdmin?: boolean;
}

const isAdmin = isAdminUser;
const isTeacher = isTeacherRole;

/** A student and nothing else: not an admin, not a teacher. */
export function isStudentOnly(user: LandingUser | null | undefined): boolean {
  return isStudentRole(user) && !isAdmin(user) && !isTeacher(user);
}

export type PortalKind = "platform" | "admin" | "teacher" | "student";

export interface Portal {
  kind: PortalKind;
  path: string;
  /** The text of a button that leads there. */
  label: string;
}

const PORTALS: Readonly<Record<PortalKind, Portal>> = {
  platform: { kind: "platform", path: PLATFORM_PORTAL_PATH, label: "Go to platform portal" },
  admin: { kind: "admin", path: "/admin", label: "Go to admin portal" },
  teacher: { kind: "teacher", path: "/teacher/dashboard", label: "Go to teacher portal" },
  student: { kind: "student", path: STUDENT_CHAT_PATH, label: "Go to student portal" },
};

/** The portal a user belongs to, or null when they hold no role with a portal. Priority: platform, admin, teacher, student. */
export function portalFor(user: LandingUser | null | undefined): Portal | null {
  if (user?.isPlatformAdmin) return PORTALS.platform;
  if (isAdmin(user)) return PORTALS.admin;
  if (isTeacher(user)) return PORTALS.teacher;
  if (isStudentRole(user)) return PORTALS.student;
  return null;
}

/** The default page of a signed-in user: their portal, or the neutral no-access page when they have none. */
export function landingPath(user: LandingUser | null | undefined): string {
  return portalFor(user)?.path ?? NO_ACCESS_PATH;
}

/** The button of a 403 page: the user's own portal, or, with no role, the no-access page (never a portal they cannot open). */
export function forbiddenBack(user: LandingUser | null | undefined): { path: string; label: string } {
  const portal = portalFor(user);
  return portal ? { path: portal.path, label: portal.label } : { path: NO_ACCESS_PATH, label: "Go to the start page" };
}

const MAX_LINK_CHARS = 2048;
// Pages a saved link must never point to: signing in again from them would loop or make no sense.
const NEVER_SAVED = ["/", "/login", "/register", "/forgot-password", "/reset-password", "/verify-email", "/accept-invitation", "/platform", NO_ACCESS_PATH];

/**
 * A saved "where the user was heading" link (the router stores it as `state.from` when a guard sends a visitor to the login page).
 * Returns a path inside this app, or null. Accepts a router location object or a string. Refuses anything that could leave the
 * app (another host, a scheme, a double slash, a backslash), control characters, very long values and the auth pages.
 */
export function safeDeepLink(from: unknown): string | null {
  let pathname: unknown;
  let search = "";
  let hash = "";
  if (typeof from === "string") {
    const cut = from.search(/[?#]/);
    pathname = cut === -1 ? from : from.slice(0, cut);
    const rest = cut === -1 ? "" : from.slice(cut);
    const hashAt = rest.indexOf("#");
    search = hashAt === -1 ? rest : rest.slice(0, hashAt);
    hash = hashAt === -1 ? "" : rest.slice(hashAt);
  } else if (typeof from === "object" && from !== null) {
    const loc = from as { pathname?: unknown; search?: unknown; hash?: unknown };
    pathname = loc.pathname;
    if (typeof loc.search === "string") search = loc.search;
    if (typeof loc.hash === "string") hash = loc.hash;
  }
  if (typeof pathname !== "string") return null;
  const full = pathname + search + hash;
  if (full.length === 0 || full.length > MAX_LINK_CHARS) return null;
  if (/[\u0000-\u001f\u007f\\]/.test(full)) return null;
  if (!pathname.startsWith("/") || pathname.startsWith("//")) return null;
  if (/[\s%]/.test(pathname) || /\s/.test(search + hash)) return null;
  if (search !== "" && (!search.startsWith("?") || search.includes("#"))) return null;
  if (hash !== "" && !hash.startsWith("#")) return null;
  if (pathname.split("/").slice(1).some((s) => s === "" || s === "." || s === "..")) return null;
  for (const bad of NEVER_SAVED) {
    if (pathname === bad || (bad !== "/" && pathname.startsWith(`${bad}/`))) return null;
  }
  return full;
}

/** Is this path the preview chat page or one stored chat of it? Whole segments only. */
function isPreviewChatPath(pathname: string): boolean {
  return pathname === PREVIEW_CHAT_PATH || (pathname.startsWith(`${PREVIEW_CHAT_PATH}/`) && pathname.slice(PREVIEW_CHAT_PATH.length + 1).split("/").length === 1);
}

function withoutQueryAndHash(link: string): string {
  const cut = link.search(/[?#]/);
  return cut === -1 ? link : link.slice(0, cut);
}

/**
 * The page after a successful sign-in. A student who was heading somewhere goes there, but only when a student may open that
 * page (fix 6b-6b); otherwise, and with no link, the chat page, silently. Everyone else goes to their landing page: teachers
 * and admins ignore a saved link, as they always did, with one exception (6b-12a): a link to the preview chat page is kept,
 * when the role may open it.
 */
export function postLoginPath(user: LandingUser | null | undefined, from: unknown): string {
  const link = safeDeepLink(from);
  if (!isStudentOnly(user)) {
    if (link !== null && isPreviewChatPath(withoutQueryAndHash(link)) && canOpenPath(user, withoutQueryAndHash(link))) return link;
    return landingPath(user);
  }
  if (link === null) return STUDENT_CHAT_PATH;
  return canOpenPath(user, withoutQueryAndHash(link)) ? link : STUDENT_CHAT_PATH;
}

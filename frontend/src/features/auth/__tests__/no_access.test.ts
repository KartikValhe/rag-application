import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  forbiddenBack,
  landingPath,
  portalFor,
  postLoginPath,
  safeDeepLink,
  NO_ACCESS_PATH,
} from "../landing.ts";
import { canOpenPath, hasPortalRole, ROUTE_ACCESS } from "../routeAccess.ts";

// Step 6b-15. A signed-in account that holds no role (the admin list shows it as "Member") used to land on the student dashboard
// and meet a 403 page that offered the teacher portal. Now it lands on a neutral page, and the 403 page offers only a portal that
// the user can open. routeAccess.ts stays the one default-deny table; landing.ts is the one place that names a user's portal.

const admin = { isAdmin: true, roles: ["tenant_admin"] };
const adminByRoleOnly = { isAdmin: false, roles: ["tenant_admin"] };
const teacher = { isAdmin: false, roles: ["teacher"] };
const student = { isAdmin: false, roles: ["student"] };
const roleless = { isAdmin: false, roles: [] as string[] };
const unknownRole = { isAdmin: false, roles: ["librarian"] };
const platform = { isPlatformAdmin: true };

const read = (rel: string) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");

test("the no-access page has its own address", () => {
  assert.equal(NO_ACCESS_PATH, "/no-access");
});

test("hasPortalRole: only an admin, a teacher or a student holds a portal", () => {
  assert.equal(hasPortalRole(admin), true);
  assert.equal(hasPortalRole(adminByRoleOnly), true);
  assert.equal(hasPortalRole(teacher), true);
  assert.equal(hasPortalRole(student), true);
  assert.equal(hasPortalRole(roleless), false);
  assert.equal(hasPortalRole(unknownRole), false);
  assert.equal(hasPortalRole({}), false);
  assert.equal(hasPortalRole(null), false);
  assert.equal(hasPortalRole(undefined), false);
});

test("landing: a user with no role or an unknown role goes to the no-access page, not to any portal", () => {
  for (const user of [roleless, unknownRole, { isAdmin: false }, {}, null, undefined]) assert.equal(landingPath(user), "/no-access");
});

test("landing: every user with a role lands where they did before", () => {
  assert.equal(landingPath(student), "/chat");
  assert.equal(landingPath(teacher), "/teacher/dashboard");
  assert.equal(landingPath(admin), "/admin");
  assert.equal(landingPath(adminByRoleOnly), "/admin");
  assert.equal(landingPath(platform), "/platform");
});

test("the portal of a user (one source for the landing page and the 403 page)", () => {
  assert.deepEqual(portalFor(student), { kind: "student", path: "/chat", label: "Go to student portal" });
  assert.deepEqual(portalFor(teacher), { kind: "teacher", path: "/teacher/dashboard", label: "Go to teacher portal" });
  assert.deepEqual(portalFor(admin), { kind: "admin", path: "/admin", label: "Go to admin portal" });
  assert.deepEqual(portalFor(platform), { kind: "platform", path: "/platform", label: "Go to platform portal" });
  assert.equal(portalFor(roleless), null);
  assert.equal(portalFor(unknownRole), null);
  assert.equal(portalFor(null), null);
});

test("the portal path of every user is the landing path (cannot drift apart)", () => {
  for (const user of [student, teacher, admin, adminByRoleOnly, platform, roleless, unknownRole, null]) {
    assert.equal(portalFor(user)?.path ?? NO_ACCESS_PATH, landingPath(user));
  }
});

test("the 403 page button: label and target follow the real role", () => {
  assert.deepEqual(forbiddenBack(student), { path: "/chat", label: "Go to student portal" });
  assert.deepEqual(forbiddenBack(teacher), { path: "/teacher/dashboard", label: "Go to teacher portal" });
  assert.deepEqual(forbiddenBack(admin), { path: "/admin", label: "Go to admin portal" });
  assert.deepEqual(forbiddenBack(platform), { path: "/platform", label: "Go to platform portal" });
});

test("the 403 page button of a user with no role leads to the no-access page, never to a portal", () => {
  for (const user of [roleless, unknownRole, null]) {
    const back = forbiddenBack(user);
    assert.equal(back.path, "/no-access");
    assert.doesNotMatch(back.label, /portal/i);
  }
});

test("the 403 page never offers a portal the user cannot open", () => {
  for (const user of [student, teacher, admin, adminByRoleOnly, roleless, unknownRole]) {
    const back = forbiddenBack(user);
    assert.equal(canOpenPath(user, back.path), true, `${JSON.stringify(user)} -> ${back.path}`);
  }
});

test("routeAccess: /no-access is allowed for every signed-in user and for nobody who is signed out", () => {
  assert.ok(ROUTE_ACCESS.some((e) => e.path === "/no-access"));
  for (const user of [student, teacher, admin, roleless, unknownRole]) assert.equal(canOpenPath(user, "/no-access"), true);
  assert.equal(canOpenPath(null, "/no-access"), false);
  assert.equal(canOpenPath(undefined, "/no-access"), false);
});

test("routeAccess: /no-access is matched on the whole segment only", () => {
  for (const bad of ["/no-access/", "/no-access/x", "/no-accessx", "/no-acces", "/NO-ACCESS", "/no-access%2f", "//no-access"]) {
    assert.equal(canOpenPath(roleless, bad), false, bad);
  }
});

test("a user with no role cannot open any portal route (default deny); only the member pages stay open", () => {
  const open = ROUTE_ACCESS.filter((e) => canOpenPath(roleless, e.path.replace(/:\w+/g, "abc-123"))).map((e) => e.path);
  // B195 (step 6b-12b): /dashboard is refused too; the no-access page is the only route a user with no role may open.
  assert.deepEqual(open.sort(), ["/no-access"]);
  for (const user of [roleless, unknownRole]) {
    for (const path of ["/dashboard", "/admin", "/admin/users", "/teacher/dashboard", "/teacher/classes", "/student/dashboard", "/student/classes", "/chat", "/preview/chat", "/admin/settings", "/teacher/settings", "/student/settings"]) {
      assert.equal(canOpenPath(user, path), false, path);
    }
  }
});

test("saved link: the no-access page is never saved as a place somebody was heading to", () => {
  assert.equal(safeDeepLink("/no-access"), null);
  assert.equal(safeDeepLink({ pathname: "/no-access", search: "", hash: "" }), null);
  assert.equal(safeDeepLink("/no-access/x"), null);
});

test("after sign-in a user with no role goes to the no-access page, whatever link was saved", () => {
  for (const from of [undefined, null, "/student/classes/abc", "/admin", "/chat", "/no-access", { pathname: "/teacher/dashboard", search: "", hash: "" }, "//evil.example"]) {
    assert.equal(postLoginPath(roleless, from), "/no-access", JSON.stringify(from));
    assert.equal(postLoginPath(unknownRole, from), "/no-access", JSON.stringify(from));
  }
});

test("after sign-in the saved-link rule is unchanged: a link is followed only when the role may open it", () => {
  assert.equal(postLoginPath(student, "/student/classes/abc"), "/student/classes/abc");
  assert.equal(postLoginPath(student, "/admin"), "/chat");
  assert.equal(postLoginPath(student, "/teacher/dashboard"), "/chat");
  assert.equal(postLoginPath(teacher, "/student/classes/abc"), "/teacher/dashboard");
  assert.equal(postLoginPath(admin, "/chat"), "/admin");
  assert.equal(postLoginPath(teacher, "/preview/chat"), "/preview/chat");
  assert.equal(postLoginPath(roleless, "/preview/chat"), "/no-access");
});

test("source: the guards take the 403 button from landing.ts and no longer write a portal path or label themselves", () => {
  const guards = read("features/auth/guards.tsx");
  assert.match(guards, /forbiddenBack/);
  assert.doesNotMatch(guards, /backPath="\//, "no fixed portal path in a guard");
  assert.doesNotMatch(guards, /Return to (Teacher|Student) Portal/);
  assert.doesNotMatch(guards, /backLabel="/, "no fixed label in a guard");
});

test("source: the no-access page shows nothing about the account and makes no request", () => {
  const page = read("features/auth/NoAccessPage.tsx");
  assert.doesNotMatch(page, /user\??\.(email|roles|tenantId|id)\b/);
  assert.doesNotMatch(page, /useBranding|useTheme|tenantSlug|display_name/);
  assert.doesNotMatch(page, /useQuery|apiClient|axios|fetch\(|localStorage|sessionStorage|console\.|dangerouslySetInnerHTML|innerHTML/);
  assert.match(page, /ask your administrator to assign you a role/i);
});

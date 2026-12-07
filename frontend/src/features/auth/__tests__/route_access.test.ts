import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canOpenPath, GUARD_RULES, ROUTE_ACCESS, type RouteGuard } from "../routeAccess.ts";

// Fix 6b-6b. The role map (routeAccess.ts) and the route table (App.tsx) must say the same thing, or a saved link could point
// somewhere the map allows and the guard refuses (the screenshot), or the other way round.

const read = (rel: string) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");
const GUARD_OF: Record<string, RouteGuard> = { AdminRoute: "admin", TeacherRoute: "teacher", StudentRoute: "student", ProtectedRoute: "member" };

function appRoutes(): Map<string, RouteGuard> {
  const found = new Map<string, RouteGuard>();
  const re = /<Route\s+path="([^"]+)"\s+element=\{\s*<(AdminRoute|TeacherRoute|StudentRoute|ProtectedRoute)\b([^>]*)>/g;
  for (const m of read("App.tsx").matchAll(re)) {
    // 6b-14: TeacherRoute teacherOnly is its own guard (the Settings page), like StudentRoute studentOnly.
    // 6b-12b (B195): ProtectedRoute portalOnly is its own guard (a role with a portal), used by /dashboard.
    const kind =
      m[2] === "StudentRoute" && /\bstudentOnly\b/.test(m[3])
        ? "studentOnly"
        : m[2] === "TeacherRoute" && /\bteacherOnly\b/.test(m[3])
          ? "teacherOnly"
          : m[2] === "ProtectedRoute" && /\bportalOnly\b/.test(m[3])
            ? "portal"
            : GUARD_OF[m[2]];
    found.set(m[1], kind);
  }
  return found;
}

test("every guarded route of App.tsx is in the role map with the same guard, and the map has no extra route", () => {
  const app = appRoutes();
  assert.ok(app.size >= 20, `found ${app.size} guarded routes`);
  for (const [path, guard] of app) {
    const entry = ROUTE_ACCESS.find((e) => e.path === path);
    assert.ok(entry, `route ${path} (${guard}) is in App.tsx but not in ROUTE_ACCESS`);
    assert.equal(entry.guard, guard, `route ${path}: App.tsx uses ${guard}, ROUTE_ACCESS says ${entry.guard}`);
  }
  for (const entry of ROUTE_ACCESS) assert.ok(app.has(entry.path), `ROUTE_ACCESS has ${entry.path}, which App.tsx does not guard`);
  assert.equal(new Set(ROUTE_ACCESS.map((e) => e.path)).size, ROUTE_ACCESS.length, "no path twice");
});

test("the route guards use the shared role predicates, not their own role lists", () => {
  const guards = read("features/auth/guards.tsx");
  assert.match(guards, /from "\.\/routeAccess"/);
  assert.doesNotMatch(guards, /roles\?\.includes\(/);
  assert.doesNotMatch(guards, /user\?\.isAdmin/);
  const landing = read("features/auth/landing.ts");
  assert.doesNotMatch(landing, /roles\?\.includes\(/);
});

test("the map allows what each guard allows (all role combinations, all routes)", () => {
  const users = [
    null,
    { isAdmin: false, roles: [] as string[] },
    { isAdmin: false, roles: ["student"] },
    { isAdmin: false, roles: ["teacher"] },
    { isAdmin: false, roles: ["tenant_admin"] },
    { isAdmin: true, roles: [] as string[] },
    { isAdmin: false, roles: ["student", "teacher"] },
  ];
  for (const entry of ROUTE_ACCESS) {
    const path = entry.path.replace(/:\w+/g, "abc-123");
    for (const user of users) assert.equal(canOpenPath(user, path), GUARD_RULES[entry.guard](user), `${path} ${JSON.stringify(user)}`);
  }
});

test("a student may open student routes, the chat and the member dashboard, and nothing of the teacher or admin areas", () => {
  const student = { isAdmin: false, roles: ["student"] };
  for (const e of ROUTE_ACCESS) {
    const path = e.path.replace(/:\w+/g, "abc-123");
    const expected = path.startsWith("/student/") || path === "/chat" || path.startsWith("/chat/") || path === "/dashboard" || path === "/no-access";
    assert.equal(canOpenPath(student, path), expected, path);
  }
});

test("matching is on whole segments", () => {
  const student = { roles: ["student"] };
  assert.equal(canOpenPath(student, "/chat"), true);
  assert.equal(canOpenPath(student, "/chatter"), false);
  assert.equal(canOpenPath(student, "/chat/x"), true, "the route /chat/:conversationId exists since 6b-10; the page itself checks the id");
  assert.equal(canOpenPath(student, "/chat/x/y"), false);
  assert.equal(canOpenPath(student, "/chat/"), false);
  assert.equal(canOpenPath(student, "/chat/a%2fb"), false);
  assert.equal(canOpenPath(student, "/chat/.."), false);
  assert.equal(canOpenPath(student, "/students-evil"), false);
  assert.equal(canOpenPath(student, "/student"), false);
  assert.equal(canOpenPath(student, "/student/classes/abc/extra"), false);
  assert.equal(canOpenPath(student, "/student/classes/a.b"), false);
  assert.equal(canOpenPath(student, "/student/classes/%61"), false);
  assert.equal(canOpenPath(student, "/student/classes/"), false);
  assert.equal(canOpenPath(student, "chat"), false);
  assert.equal(canOpenPath(null, "/chat"), false);
  assert.equal(canOpenPath(student, undefined), false);
});

test("the platform, login and development pages are never in the map", () => {
  for (const e of ROUTE_ACCESS) assert.doesNotMatch(e.path, /^\/(platform|login|register|dev|forgot|reset|verify|accept)/);
});

test("platform admin login ignores saved links and does not use the landing rules (unchanged)", () => {
  const platform = read("features/platform/PlatformLoginPage.tsx");
  assert.match(platform, /navigate\("\/platform"\)/);
  assert.doesNotMatch(platform, /postLoginPath|safeDeepLink|location\.state/);
});

test("logout marks the tab and the login redirect saves nothing until the login page has been shown", () => {
  const auth = read("features/auth/AuthContext.tsx");
  const logout = auth.slice(auth.indexOf("const logout"), auth.indexOf("return (", auth.indexOf("const logout")));
  assert.match(logout, /markLoggedOutByUser\(\)/);
  const guards = read("features/auth/guards.tsx");
  assert.equal([...guards.matchAll(/state=\{loginRedirectState\(location\)\}/g)].length, 4);
  assert.doesNotMatch(guards.slice(0, guards.indexOf("export const PlatformRoute")), /state=\{\{ from/);
});

test("pinned role semantics (not derived from the table itself)", () => {
  const student = { roles: ["student"] };
  const teacher = { roles: ["teacher"] };
  const admin = { isAdmin: true, roles: ["tenant_admin"] };
  const none = { roles: [] as string[] };
  // [path, student, teacher, admin, no role]
  const rows: Array<[string, boolean, boolean, boolean, boolean]> = [
    ["/admin", false, false, true, false],
    ["/admin/materials/abc", false, false, true, false],
    ["/teacher/dashboard", false, true, true, false],
    ["/teacher/classes/abc", false, true, true, false],
    ["/student/dashboard", true, false, true, false],
    ["/student/classes/abc", true, false, true, false],
    ["/chat", true, false, false, false],
    ["/chat/6f84fb23-8299-4628-a686-20fbb42514cd", true, false, false, false],
    ["/dashboard", true, true, true, false], // B195: no longer open to a user with no role
    ["/no-access", true, true, true, true],
  ];
  for (const [path, s, t, a, n] of rows) {
    assert.equal(canOpenPath(student, path), s, `student ${path}`);
    assert.equal(canOpenPath(teacher, path), t, `teacher ${path}`);
    assert.equal(canOpenPath(admin, path), a, `admin ${path}`);
    assert.equal(canOpenPath(none, path), n, `no role ${path}`);
  }
});

test("each rule works on its own, even where a route parameter would accept the text", () => {
  const student = { roles: ["student"] };
  for (const bad of [
    "/student/classes/..",
    "/student/classes/.",
    "/student/classes/%2e%2e",
    "/student/classes/a%2fb",
    "/student/classes/a b",
    "/student/classes/a\tb",
    "/student/classes/a\b",
    "/student/classes//",
    "/student/classes/a.b",
  ]) assert.equal(canOpenPath(student, bad), false, JSON.stringify(bad));
});

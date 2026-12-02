import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canOpenPath, GUARD_RULES, ROUTE_ACCESS } from "../routeAccess.ts";
import { landingPath, postLoginPath } from "../landing.ts";

// Step 6b-14: one Settings page in the student, teacher and tenant admin portals. One table entry per role, default deny.
// Addresses: /student/settings, /teacher/settings, /admin/settings (each next to the portal's other pages). The platform admin has no
// chat, so the page would have no section for that role: it gets no route and no item.

const read = (rel: string) => readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");

const student = { isAdmin: false, roles: ["student"] };
const teacher = { isAdmin: false, roles: ["teacher"] };
const tenantAdmin = { isAdmin: true, roles: ["tenant_admin"] };
const platformAdmin = { isAdmin: false, roles: ["platform_admin"] };
const roleless = { isAdmin: false, roles: [] as string[] };

const STUDENT_SETTINGS = "/student/settings";
const TEACHER_SETTINGS = "/teacher/settings";
const ADMIN_SETTINGS = "/admin/settings";

test("the table has exactly one settings entry per role, with the strict guard of that role", () => {
  const settings = ROUTE_ACCESS.filter((e) => /\/settings$/.test(e.path));
  assert.deepEqual(
    settings.map((e) => [e.path, e.guard]).sort(),
    [
      [ADMIN_SETTINGS, "admin"],
      [STUDENT_SETTINGS, "studentOnly"],
      [TEACHER_SETTINGS, "teacherOnly"],
    ],
  );
});

test("each role opens its own settings and never another role's", () => {
  assert.equal(canOpenPath(student, STUDENT_SETTINGS), true);
  assert.equal(canOpenPath(student, TEACHER_SETTINGS), false);
  assert.equal(canOpenPath(student, ADMIN_SETTINGS), false);

  assert.equal(canOpenPath(teacher, TEACHER_SETTINGS), true);
  assert.equal(canOpenPath(teacher, STUDENT_SETTINGS), false);
  assert.equal(canOpenPath(teacher, ADMIN_SETTINGS), false);

  assert.equal(canOpenPath(tenantAdmin, ADMIN_SETTINGS), true);
  assert.equal(canOpenPath(tenantAdmin, STUDENT_SETTINGS), false);
  assert.equal(canOpenPath(tenantAdmin, TEACHER_SETTINGS), false);
});

test("a user with two roles opens the settings of both", () => {
  const both = { isAdmin: false, roles: ["student", "teacher"] };
  assert.equal(canOpenPath(both, STUDENT_SETTINGS), true);
  assert.equal(canOpenPath(both, TEACHER_SETTINGS), true);
  assert.equal(canOpenPath(both, ADMIN_SETTINGS), false);
});

test("nobody else opens any settings page: no role, platform admin, no user", () => {
  for (const user of [roleless, platformAdmin, null, undefined]) {
    for (const p of [STUDENT_SETTINGS, TEACHER_SETTINGS, ADMIN_SETTINGS]) assert.equal(canOpenPath(user, p), false, `${JSON.stringify(user)} ${p}`);
  }
});

test("unknown and look-alike settings paths are denied (whole segments, default deny)", () => {
  const everyone = [student, teacher, tenantAdmin, platformAdmin, roleless];
  const bad = [
    "/settings",
    "/platform/settings",
    "/preview/settings",
    "/student/settings/",
    "/student/settings/extra",
    "/student/settingsx",
    "/student/setting",
    "/teacher/settings/language",
    "/admin/settings/x",
    "/admin/settings/../roles/x",
    "/student//settings",
    "/student/%73ettings",
    "/student/settings%2f",
    "/admin/Settings",
  ];
  for (const user of everyone) for (const p of bad) assert.equal(canOpenPath(user, p), false, `${JSON.stringify(user)} ${p}`);
});

test("the platform area has no settings route and no table entry", () => {
  assert.ok(!ROUTE_ACCESS.some((e) => e.path.startsWith("/platform")));
  assert.doesNotMatch(read("App.tsx"), /path="\/platform\/settings"/);
});

test("saved links: a student keeps a link to the student settings and to nobody else's", () => {
  assert.equal(postLoginPath(student, STUDENT_SETTINGS), STUDENT_SETTINGS);
  assert.equal(postLoginPath(student, { pathname: STUDENT_SETTINGS, search: "", hash: "" }), STUDENT_SETTINGS);
  assert.equal(postLoginPath(student, TEACHER_SETTINGS), "/chat");
  assert.equal(postLoginPath(student, ADMIN_SETTINGS), "/chat");
  assert.equal(postLoginPath(student, "/student/settings/x"), "/chat");
});

test("saved links: a teacher and a tenant admin never keep a link into any settings page (as for every other page)", () => {
  for (const p of [STUDENT_SETTINGS, TEACHER_SETTINGS, ADMIN_SETTINGS]) {
    assert.equal(postLoginPath(teacher, p), landingPath(teacher), `teacher ${p}`);
    assert.equal(postLoginPath(tenantAdmin, p), landingPath(tenantAdmin), `admin ${p}`);
    assert.equal(postLoginPath(roleless, p), landingPath(roleless), `roleless ${p}`);
  }
});

test("the teacherOnly guard is the teacher role and nothing else (an admin without the role is refused)", () => {
  assert.equal(GUARD_RULES.teacherOnly(teacher), true);
  assert.equal(GUARD_RULES.teacherOnly(tenantAdmin), false);
  assert.equal(GUARD_RULES.teacherOnly(student), false);
  assert.equal(GUARD_RULES.teacherOnly(null), false);
});

test("App.tsx: the three settings routes use SettingsPage behind the matching guard, and nothing else uses it", () => {
  const app = read("App.tsx");
  const block = (path: string) => {
    const at = app.indexOf(`path="${path}"`);
    assert.ok(at > 0, `${path} is a route`);
    return app.slice(at, at + 260);
  };
  assert.match(block(STUDENT_SETTINGS), /<StudentRoute\s+studentOnly>\s*<SettingsPage\s*\/>/);
  assert.match(block(TEACHER_SETTINGS), /<TeacherRoute\s+teacherOnly>\s*<SettingsPage\s*\/>/);
  assert.match(block(ADMIN_SETTINGS), /<AdminRoute>\s*<SettingsPage\s*\/>/);
  assert.equal([...app.matchAll(/<SettingsPage\s*\/>/g)].length, 3, "exactly three uses");
});

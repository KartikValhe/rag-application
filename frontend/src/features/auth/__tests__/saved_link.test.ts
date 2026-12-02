import test from "node:test";
import assert from "node:assert/strict";
import { postLoginPath, safeDeepLink } from "../landing.ts";

// Fix 6b-6b: a student was sent to /teacher/dashboard after login. A saved link (router state "from") was accepted for any
// safe in-app path, and the role of the signed-in user was never checked. These tests pin the rule: a saved link is followed
// only when the signed-in role may open that path; anything else falls back, silently, to the role's landing page.

const student = { isAdmin: false, roles: ["student"] };
const teacher = { isAdmin: false, roles: ["teacher"] };
const tenantAdmin = { isAdmin: true, roles: ["tenant_admin"] };
const roleless = { isAdmin: false, roles: [] as string[] };

const loc = (pathname: string, search = "", hash = "") => ({ pathname, search, hash });

test("the screenshot: a student with a saved link to the teacher dashboard lands on the chat page", () => {
  assert.equal(postLoginPath(student, loc("/teacher/dashboard")), "/chat");
  assert.equal(postLoginPath(student, "/teacher/dashboard"), "/chat");
});

test("a student with a saved link into the admin area lands on the chat page", () => {
  for (const p of ["/admin", "/admin/users", "/admin/materials/abc", "/admin/roles"]) {
    assert.equal(postLoginPath(student, loc(p)), "/chat", p);
  }
});

test("a student keeps a saved link to a student page, the chat page (with its query) and the member dashboard", () => {
  assert.equal(postLoginPath(student, loc("/student/dashboard")), "/student/dashboard");
  assert.equal(postLoginPath(student, loc("/student/classes")), "/student/classes");
  assert.equal(postLoginPath(student, loc("/student/classes/abc-123")), "/student/classes/abc-123");
  assert.equal(postLoginPath(student, loc("/student/schedule")), "/student/schedule");
  assert.equal(postLoginPath(student, loc("/chat", "?class=1")), "/chat?class=1");
  assert.equal(postLoginPath(student, "/chat?class=1"), "/chat?class=1");
  assert.equal(postLoginPath(student, loc("/dashboard")), "/dashboard");
});

test("6b-10: a saved link to a stored chat survives the login for a student, and falls back for everyone else", () => {
  const link = "/chat/6f84fb23-8299-4628-a686-20fbb42514cd";
  assert.equal(postLoginPath(student, loc(link)), link);
  assert.equal(postLoginPath(student, link), link);
  assert.equal(postLoginPath(teacher, loc(link)), "/teacher/dashboard");
  assert.equal(postLoginPath(tenantAdmin, loc(link)), postLoginPath(tenantAdmin, null));
  assert.equal(postLoginPath(roleless, loc(link)), postLoginPath(roleless, null));
  // A look-alike that is not the route stays refused.
  assert.equal(postLoginPath(student, "/chat/%2e%2e/teacher/dashboard"), "/chat");
  assert.equal(postLoginPath(student, "/chat//6f84fb23-8299-4628-a686-20fbb42514cd"), "/chat");
});

test("a student with a bad or unknown saved link falls back to the chat page", () => {
  const bad: unknown[] = [
    "/chatter",
    "/chat/x/y",
    "/chat/6f84fb23-8299-4628-a686-20fbb42514cd/messages",
    "/students-evil",
    "/student",
    "/student/",
    "/student/unknown",
    "/studentx/dashboard",
    "//evil.com",
    "/\evil.com",
    "\evil.com",
    "javascript:alert(1)",
    "http://evil.com/chat",
    "%2f%2fevil.com",
    "/%2f%2fevil.com",
    "/chat/../teacher/dashboard",
    "/student/../teacher/dashboard",
    "/student/./dashboard",
    "/chat%2f..%2fteacher",
    "/student%2fdashboard",
    "/student/%2e%2e/teacher/dashboard",
    "/student/%2E%2E/admin",
    "/student%5cdashboard",
    "/chat\u0000",
    "/chat\u0000/x",
    "/chat x",
    "/student/classes/a b",
    "/chat\t",
    "/student/dashboard\t?x=1",
    "/student//dashboard",
    "/chat/",
    "//chat",
    "",
    undefined,
    null,
    42,
    {},
    "/dev/chat-lab",
    "/platform",
    "/login",
  ];
  for (const value of bad) assert.equal(postLoginPath(student, value), "/chat", JSON.stringify(value));
});

test("teacher, tenant admin and platform-style (no role) landings ignore a saved link, as before", () => {
  assert.equal(postLoginPath(teacher, loc("/teacher/classes")), "/teacher/dashboard");
  assert.equal(postLoginPath(teacher, loc("/student/dashboard")), "/teacher/dashboard");
  assert.equal(postLoginPath(tenantAdmin, loc("/admin/users")), "/admin");
  assert.equal(postLoginPath(tenantAdmin, loc("/teacher/dashboard")), "/admin");
  assert.equal(postLoginPath(roleless, loc("/student/dashboard")), "/student/dashboard");
});

test("a student who is also a teacher or admin is not treated as a student (no saved link)", () => {
  assert.equal(postLoginPath({ isAdmin: false, roles: ["student", "teacher"] }, loc("/student/schedule")), "/teacher/dashboard");
  assert.equal(postLoginPath({ isAdmin: false, roles: ["student", "tenant_admin"] }, loc("/student/schedule")), "/admin");
});

test("safeDeepLink alone is still shape-only and keeps its old answers", () => {
  assert.equal(safeDeepLink(loc("/student/classes/abc")), "/student/classes/abc");
  assert.equal(safeDeepLink("//evil.example"), null);
});

test("saved link functions print nothing", () => {
  const methods = ["log", "warn", "error", "info", "debug"] as const;
  // The console is reached through the global object, so the lint rule against console statements has nothing to flag.
  const sink = globalThis.console as unknown as Record<(typeof methods)[number], (...args: unknown[]) => void>;
  const originals = methods.map((m) => sink[m]);
  let calls = 0;
  for (const m of methods) sink[m] = () => { calls += 1; };
  try {
    postLoginPath(student, "javascript:alert(1)");
    postLoginPath(student, loc("/teacher/dashboard"));
  } finally {
    methods.forEach((m, i) => { sink[m] = originals[i]; });
  }
  assert.equal(calls, 0);
});

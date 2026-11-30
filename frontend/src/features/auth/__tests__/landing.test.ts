import test from "node:test";
import assert from "node:assert/strict";
import {
  landingPath,
  postLoginPath,
  safeDeepLink,
  isStudentOnly,
  STUDENT_CHAT_PATH,
  STUDENT_HOME_PATH,
} from "../landing.ts";

// Step 6b-6: where each kind of user lands. Before this step the choice was written twice (LoginPage and PublicRoute):
// admin to /admin, teacher to /teacher/dashboard, everybody else to /student/dashboard. Only the student part changes.

const admin = { isAdmin: true, roles: ["tenant_admin"] };
const adminByRoleOnly = { isAdmin: false, roles: ["tenant_admin"] };
const teacher = { isAdmin: false, roles: ["teacher"] };
const student = { isAdmin: false, roles: ["student"] };
const roleless = { isAdmin: false, roles: [] as string[] };

test("the chat path is /chat and the other student page is the dashboard", () => {
  assert.equal(STUDENT_CHAT_PATH, "/chat");
  assert.equal(STUDENT_HOME_PATH, "/student/dashboard");
});

test("landing: a student lands on the chat page", () => {
  assert.equal(landingPath(student), "/chat");
});

test("landing: admin, tenant admin and teacher keep their pages, unchanged", () => {
  assert.equal(landingPath(admin), "/admin");
  assert.equal(landingPath(adminByRoleOnly), "/admin");
  assert.equal(landingPath(teacher), "/teacher/dashboard");
});

test("landing: priority is admin, then teacher, then student (a teacher who is also a student is a teacher)", () => {
  assert.equal(landingPath({ isAdmin: false, roles: ["teacher", "student"] }), "/teacher/dashboard");
  assert.equal(landingPath({ isAdmin: false, roles: ["student", "tenant_admin"] }), "/admin");
});

test("landing: a user with no role keeps the old fallback (the student dashboard), not the chat page", () => {
  assert.equal(landingPath(roleless), "/student/dashboard");
  assert.equal(landingPath({ isAdmin: false }), "/student/dashboard");
  assert.equal(landingPath(null), "/student/dashboard");
  assert.equal(landingPath(undefined), "/student/dashboard");
});

test("isStudentOnly", () => {
  assert.equal(isStudentOnly(student), true);
  assert.equal(isStudentOnly(teacher), false);
  assert.equal(isStudentOnly(admin), false);
  assert.equal(isStudentOnly({ isAdmin: false, roles: ["teacher", "student"] }), false);
  assert.equal(isStudentOnly(roleless), false);
  assert.equal(isStudentOnly(null), false);
});

test("deep link: a router location object or a string is kept when it is a path inside the app", () => {
  assert.equal(safeDeepLink({ pathname: "/student/classes/abc", search: "", hash: "" }), "/student/classes/abc");
  assert.equal(safeDeepLink({ pathname: "/chat", search: "?class=abc", hash: "" }), "/chat?class=abc");
  assert.equal(safeDeepLink("/student/schedule"), "/student/schedule");
  assert.equal(safeDeepLink({ pathname: "/student/schedule" }), "/student/schedule");
});

test("deep link: anything that could leave the app, loop, or is not a path is refused", () => {
  const refused: unknown[] = [
    null,
    undefined,
    42,
    {},
    { pathname: 5 },
    "",
    "student/classes",
    "//evil.example/x",
    "///evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "http://evil.example/x",
    "https://evil.example",
    "javascript:alert(1)",
    "/login",
    "/login?x=1",
    "/register",
    "/forgot-password",
    "/reset-password",
    "/",
    "/platform/login",
    "/chat\nX",
    "/a\u0000b",
    `/${"a".repeat(3000)}`,
  ];
  for (const value of refused) assert.equal(safeDeepLink(value), null, JSON.stringify(value)?.slice(0, 60));
});

test("after login: a student with a saved deep link goes there (the link wins)", () => {
  assert.equal(postLoginPath(student, { pathname: "/student/classes/abc", search: "", hash: "" }), "/student/classes/abc");
});

test("after login: a student with no link, or an unsafe link, goes to the chat page", () => {
  assert.equal(postLoginPath(student, undefined), "/chat");
  assert.equal(postLoginPath(student, null), "/chat");
  assert.equal(postLoginPath(student, "//evil.example"), "/chat");
  assert.equal(postLoginPath(student, { pathname: "/login" }), "/chat");
});

test("after login: teachers and admins are not affected by a saved link (unchanged behaviour)", () => {
  const from = { pathname: "/student/classes/abc", search: "", hash: "" };
  assert.equal(postLoginPath(teacher, from), "/teacher/dashboard");
  assert.equal(postLoginPath(admin, from), "/admin");
  assert.equal(postLoginPath(roleless, from), "/student/dashboard");
});

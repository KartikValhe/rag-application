import test from "node:test";
import assert from "node:assert/strict";
import { canOpenPath, PREVIEW_CHAT_PATH, ROUTE_ACCESS } from "../routeAccess.ts";
import { landingPath, postLoginPath } from "../landing.ts";

// Step 6b-12a: the teacher and admin preview of the chat. One route pair, one table entry each, default deny.
// The student chat and the student landing do not change.

const student = { isAdmin: false, roles: ["student"] };
const teacher = { isAdmin: false, roles: ["teacher"] };
const tenantAdmin = { isAdmin: true, roles: ["tenant_admin"] };
const platformAdmin = { isAdmin: false, roles: ["platform_admin"] };
const roleless = { isAdmin: false, roles: [] as string[] };
const loc = (pathname: string, search = "", hash = "") => ({ pathname, search, hash });

const PREVIEW_PATHS = ["/preview/chat", "/preview/chat/7a94fb23-8299-4628-a686-20fbb42514ce"];
const STUDENT_ONLY_PATHS = ["/chat", "/chat/7a94fb23-8299-4628-a686-20fbb42514ce"];

test("the preview path constant is /preview/chat and the table has both preview routes", () => {
  assert.equal(PREVIEW_CHAT_PATH, "/preview/chat");
  assert.ok(ROUTE_ACCESS.some((e) => e.path === "/preview/chat"));
  assert.ok(ROUTE_ACCESS.some((e) => e.path === "/preview/chat/:conversationId"));
});

test("a student opens the chat and never the preview", () => {
  for (const p of STUDENT_ONLY_PATHS) assert.equal(canOpenPath(student, p), true, p);
  for (const p of PREVIEW_PATHS) assert.equal(canOpenPath(student, p), false, p);
});

test("a teacher and a tenant admin open the preview and never the student-only chat", () => {
  for (const user of [teacher, tenantAdmin]) {
    for (const p of PREVIEW_PATHS) assert.equal(canOpenPath(user, p), true, `${JSON.stringify(user)} ${p}`);
    for (const p of STUDENT_ONLY_PATHS) assert.equal(canOpenPath(user, p), false, `${JSON.stringify(user)} ${p}`);
  }
});

test("a platform admin, a user with no role and nobody open neither", () => {
  for (const user of [platformAdmin, roleless, null, undefined]) {
    for (const p of [...PREVIEW_PATHS, ...STUDENT_ONLY_PATHS]) assert.equal(canOpenPath(user, p), false, `${JSON.stringify(user)} ${p}`);
  }
});

test("unknown and odd preview paths are denied for everybody (default deny, whole segments)", () => {
  const odd = ["/preview", "/preview/", "/preview/chatter", "/preview/chat/", "/preview/chat/a/b", "/preview/chat/%2e", "/preview/chat/..", "/preview/other", "/previews/chat", "/preview/chat/a b"];
  for (const user of [student, teacher, tenantAdmin, platformAdmin, null]) for (const p of odd) assert.equal(canOpenPath(user, p), false, `${JSON.stringify(user)} ${p}`);
});

test("saved link: a teacher or admin keeps a link to the preview, with its query", () => {
  for (const user of [teacher, tenantAdmin]) {
    assert.equal(postLoginPath(user, loc("/preview/chat")), "/preview/chat");
    assert.equal(postLoginPath(user, loc("/preview/chat/7a94fb23-8299-4628-a686-20fbb42514ce")), "/preview/chat/7a94fb23-8299-4628-a686-20fbb42514ce");
    assert.equal(postLoginPath(user, loc("/preview/chat", "?class=abc")), "/preview/chat?class=abc");
    assert.equal(postLoginPath(user, "/preview/chat"), "/preview/chat");
  }
});

test("saved link: a teacher or admin never keeps a link to a student-only route, and other links are ignored as before", () => {
  for (const [user, landing] of [[teacher, "/teacher/dashboard"], [tenantAdmin, "/admin"]] as const) {
    for (const p of ["/chat", "/chat/abc", "/student/dashboard", "/student/classes/abc", "/teacher/classes", "/admin/users", "/dashboard", "/preview/other"]) {
      assert.equal(postLoginPath(user, loc(p)), landing, `${landing} ${p}`);
    }
    assert.equal(postLoginPath(user, "//evil.example/preview/chat"), landing);
    assert.equal(postLoginPath(user, null), landing);
  }
});

test("saved link: a student never keeps a link to a preview route; the chat page is the fallback", () => {
  for (const p of ["/preview/chat", "/preview/chat/abc", "/preview/chat/abc?x=1"]) assert.equal(postLoginPath(student, loc(p)), "/chat", p);
  assert.equal(postLoginPath(student, "/preview/chat"), "/chat");
  // the student's own links still work
  assert.equal(postLoginPath(student, loc("/student/classes/abc")), "/student/classes/abc");
  assert.equal(postLoginPath(student, loc("/chat/abc")), "/chat/abc");
});

test("saved link: a platform admin or a roleless user never keeps a preview link", () => {
  assert.equal(postLoginPath(platformAdmin, loc("/preview/chat")), landingPath(platformAdmin));
  assert.equal(postLoginPath(roleless, loc("/preview/chat")), "/student/dashboard");
});

test("landing pages do not change for any role", () => {
  assert.equal(landingPath(student), "/chat");
  assert.equal(landingPath(teacher), "/teacher/dashboard");
  assert.equal(landingPath(tenantAdmin), "/admin");
  assert.equal(landingPath({ isAdmin: false, roles: ["student", "teacher"] }), "/teacher/dashboard");
  assert.equal(landingPath(roleless), "/student/dashboard");
  assert.equal(landingPath(null), "/student/dashboard");
  assert.equal(postLoginPath(teacher, null), "/teacher/dashboard");
  assert.equal(postLoginPath(student, null), "/chat");
});

test("App.tsx wires the preview routes through TeacherRoute with the preview flag, and the student routes stay student-only without it", async () => {
  const fs = await import("node:fs");
  const app = fs.readFileSync(new URL("../../../App.tsx", import.meta.url), "utf8");
  const routeBlock = (path: string): string => {
    const start = app.indexOf(`path="${path}"`);
    assert.ok(start >= 0, `${path} is a route of App.tsx`);
    return app.slice(start, app.indexOf("/>", app.indexOf("</", start)) + 2);
  };
  for (const path of ["/preview/chat", "/preview/chat/:conversationId"]) {
    const block = routeBlock(path);
    assert.match(block, /<TeacherRoute>/, `${path} uses TeacherRoute`);
    assert.match(block, /<ChatRoute\s+preview\s*\/>/, `${path} passes the preview flag`);
    assert.doesNotMatch(block, /StudentRoute/, `${path} is not a student route`);
  }
  for (const path of ["/chat", "/chat/:conversationId"]) {
    const block = routeBlock(path);
    assert.match(block, /<StudentRoute studentOnly>/, `${path} stays student-only`);
    assert.doesNotMatch(block, /preview/, `${path} gets no preview flag`);
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Step 6b-6: the few lines outside features/chat that wire the chat page into the app. They are read as text because
// App.tsx cannot be rendered in a test (it starts the router, branding and the session). Each rule says why it matters.

const currentDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(currentDir, "../../..");
const read = (rel: string): string => fs.readFileSync(path.join(srcDir, rel), "utf-8");

test("App: the chat has two routes, /chat (a new chat) and /chat/:conversationId (a stored chat), both behind the student-only guard", () => {
  const app = read("App.tsx");
  const routes = [...app.matchAll(/<Route\s+path="(\/chat[^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(routes, ["/chat", "/chat/:conversationId"]);
  for (const route of routes) {
    const at = app.indexOf(`path="${route}"`);
    const block = (app.slice(at, at + 400).split("</Route>")[0] ?? "");
    assert.match(block, /<StudentRoute\s+studentOnly>\s*<ChatRoute\s*\/>\s*<\/StudentRoute>/, route);
    assert.doesNotMatch(block, /AdminRoute|TeacherRoute|ProtectedRoute|PublicRoute/, route);
  }
});

test("App: the app root goes through RootRedirect (students to the chat page, everyone else to the login page as before)", () => {
  const app = read("App.tsx");
  assert.match(app, /<Route path="\/" element=\{<RootRedirect \/>\} \/>/);
  assert.doesNotMatch(app, /<Route path="\/" element=\{<Navigate/);
  assert.match(app, /<Route path="\*" element=\{<Navigate to="\/login" replace \/>\} \/>/, "the catch-all is unchanged");
});

test("Sidebar: the chat item is the first item of the student section and is gated by the chat permission", () => {
  const side = read("components/layout/Sidebar.tsx");
  const start = side.indexOf('title: "Student Portal"');
  assert.ok(start > 0);
  const section = side.slice(start, side.indexOf("];", start));
  assert.match(section, /roles:\s*\["student"\]/);
  const firstHref = /href:\s*"([^"]+)"/.exec(section);
  assert.equal(firstHref?.[1], "/chat");
  assert.match(section.slice(0, section.indexOf("/student/dashboard")), /permission:\s*"chat:use"/);
  assert.equal([...side.matchAll(/href:\s*"\/chat"/g)].length, 1, "one chat item, in no other section");
});

test("Auth: logout and login clear the whole query cache", () => {
  const auth = read("features/auth/AuthContext.tsx");
  assert.match(auth, /useQueryClient\(\)/);
  const clears = [...auth.matchAll(/queryClient\.clear\(\)/g)].length;
  assert.ok(clears >= 2, "cleared in logout and in login");
  const logout = auth.slice(auth.indexOf("const logout"), auth.indexOf("return (", auth.indexOf("const logout")));
  assert.match(logout, /finally\s*\{[^}]*queryClient\.clear\(\)/, "in the finally block, so a failed logout request still clears");
});

test("Landing choice lives in one file; LoginPage and PublicRoute use it (no second copy of the role order)", () => {
  const login = read("features/auth/LoginPage.tsx");
  const guards = read("features/auth/guards.tsx");
  assert.match(login, /postLoginPath\(/);
  assert.match(guards, /postLoginPath\(/);
  assert.doesNotMatch(login, /navigate\("\/(admin|teacher\/dashboard|student\/dashboard)"\)/);
  const publicRoute = guards.slice(guards.indexOf("export const PublicRoute"), guards.indexOf("export const PlatformRoute"));
  assert.doesNotMatch(publicRoute, /<Navigate to="\/(admin|teacher\/dashboard|student\/dashboard)"/);
});

test("Landing: the guards keep their order in RootRedirect: loading, then signed-in check, then the role", () => {
  const full = read("features/auth/RootRedirect.tsx");
  const root = full.slice(full.indexOf("export const RootRedirect"));
  const loading = root.indexOf("if (isLoading)");
  const signedIn = root.indexOf("if (!isAuthenticated)");
  const role = root.indexOf("if (isStudentOnly(user))");
  assert.ok(loading > 0 && signedIn > loading && role > signedIn, "isLoading, then isAuthenticated, then the role check");
  assert.match(root, /<Navigate to=\{STUDENT_CHAT_PATH\} replace \/>/, "a replace redirect, so Back does not loop");
  assert.match(root, /<Navigate to="\/login" replace \/>/, "everyone else: the login page, as before");
});

test("The class page links into the chat page through chatPathForClass (one place builds the address)", () => {
  const page = read("features/student/StudentClassDetailPage.tsx");
  assert.match(page, /chatPathForClass\(currentClass\.id\)/);
  assert.doesNotMatch(page, /Coming Soon|Phase 6/);
});

test("The viewport lets the on-screen keyboard shrink the page (the composer stays above it)", () => {
  const html = fs.readFileSync(path.join(srcDir, "../index.html"), "utf-8");
  assert.match(html, /<meta name="viewport"[^>]*interactive-widget=resizes-content/);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// The frontend README (step 6b-11) must keep its required sections, stay short, name every npm script and every
// chat folder, and never again say that students land on /student/dashboard (backlog B134).

const frontendDir = path.resolve(import.meta.dirname ?? ".", "../..");
const readmePath = path.join(frontendDir, "README.md");
const rootReadmePath = path.resolve(frontendDir, "..", "README.md");
const readme = fs.existsSync(readmePath) ? fs.readFileSync(readmePath, "utf-8") : "";
const rootReadme = fs.readFileSync(rootReadmePath, "utf-8");
const pkg = JSON.parse(fs.readFileSync(path.join(frontendDir, "package.json"), "utf-8")) as { scripts: Record<string, string> };

export const REQUIRED_HEADINGS = [
  "## What this app is",
  "## Where chat lives (`src/features/chat`)",
  "## Commands and CI checks",
  "## Environment variables",
  "## The render lab and the phone",
  "## Chat security rules",
  "## SSE behind a proxy",
];

const STALE = /(lands?|landing|redirect\w*)[^\n|.]{0,40}`?\/student\/dashboard/i;

test("the frontend README exists and is short (at most 250 lines)", () => {
  assert.ok(readme.length > 0, "frontend/README.md is missing");
  assert.ok(readme.split("\n").length <= 250, `the README has ${readme.split("\n").length} lines`);
});

test("the README has every required heading", () => {
  const lines = new Set(readme.split(/\r?\n/).map((l) => l.trimEnd()));
  for (const heading of REQUIRED_HEADINGS) assert.ok(lines.has(heading), `missing heading: ${heading}`);
});

test("the README says where students land (/chat) and names the three roles", () => {
  assert.match(readme, /student[^\n]{0,80}`\/chat`/i);
  for (const role of ["student", "teacher", "admin"]) assert.ok(new RegExp(role, "i").test(readme), role);
});

test("the README does not say that students land on /student/dashboard (B134), here or in the root README", () => {
  assert.ok(!STALE.test(readme), "frontend/README.md still has the stale landing sentence");
  assert.ok(!STALE.test(rootReadme), "README.md still has the stale landing sentence");
  const studentRow = rootReadme.split("\n").find((l) => l.includes("student@acme.edu")) ?? "";
  assert.ok(studentRow.includes("/chat"), "the demo student row of README.md must say /chat");
});

test("the stale-sentence detector itself catches the old wording", () => {
  assert.ok(STALE.test("Scoped strictly to enrolled cohort and subjects. Lands on `/student/dashboard`."));
  assert.ok(STALE.test("students land on /student/dashboard after login"));
  assert.ok(!STALE.test("Students land on `/chat`. The old page `/student/dashboard` has a card."));
});

test("the README names every chat folder in a table row", () => {
  for (const folder of ["api", "turn", "controller", "stream", "errors", "i18n", "markdown", "render", "math", "sources", "history", "feedback", "page", "lab"]) {
    assert.ok(new RegExp(`^\\|\\s*\`${folder}/\``, "m").test(readme), `no table row for ${folder}/`);
    assert.ok(fs.existsSync(path.join(frontendDir, "src/features/chat", folder)), `${folder}/ does not exist (the table would be wrong)`);
  }
});

test("the README names every npm script, so a new script cannot go undocumented", () => {
  for (const name of Object.keys(pkg.scripts)) {
    const needle = name === "test" ? "npm test" : `npm run ${name}`;
    assert.ok(readme.includes(needle), `the README does not mention \`${needle}\``);
  }
});

test("the README names the CI steps in order", () => {
  const at = ["npm run lint", "npm test", "npm run test:components", "npm run typecheck", "npm run build"].map((s) => readme.indexOf(s, readme.indexOf("## Commands and CI checks")));
  assert.ok(at.every((i) => i >= 0), "a CI step is missing");
  assert.deepEqual([...at].sort((a, b) => a - b), at, "the CI steps are not in the order of ci.yml");
});

test("the README documents the environment variables", () => {
  for (const name of ["VITE_CHAT_MARATHI_UI", "VITE_DEV_ALLOWED_HOSTS", "VITE_DEV_PROXY_TARGET", "VITE_API_URL", "CHAT_E2E_PASSWORD"]) {
    assert.ok(readme.includes(name), name);
  }
  assert.match(readme, /VITE_CHAT_MARATHI_UI[^\n]*(on in|dev)[^\n]*/i);
});

test("the README does not tell anyone to edit vite.config.ts for the phone", () => {
  assert.ok(!/(edit|change)[^\n]{0,40}vite\.config\.ts/i.test(readme));
  assert.match(readme, /nip\.io/);
});

test("the README has the proxy checklist and the check script", () => {
  const section = readme.slice(readme.indexOf("## SSE behind a proxy"));
  for (const word of ["buffering", "gzip", "read timeout", "70", "HTTP/1.1", "Host", "X-Accel-Buffering", "sse_check", "--allow-host", "streaming OK", "BUFFERED", "inconclusive"]) {
    assert.ok(section.includes(word), `the proxy section does not mention ${word}`);
  }
});

test("the README holds no secret-looking text and no .env content", () => {
  assert.ok(!/(password|secret|token)\s*[:=]\s*\S{6,}/i.test(readme.replace(/CHAT_E2E_PASSWORD=\.\.\./g, "")));
  assert.ok(!/sk-[A-Za-z0-9]{10,}|gsk_[A-Za-z0-9]{10,}/.test(readme));
});

test("the root README points to the frontend README", () => {
  assert.match(rootReadme, /frontend\/README\.md/);
});

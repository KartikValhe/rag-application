import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Step 6b-12d: the guard of the smoke subset. The list of smoke tests is asked from Playwright itself (`--list`, no browser, no server),
// so a removed @smoke tag, a renamed or deleted smoke test and a changed project filter all change a count and fail here. Changing the
// smoke set on purpose means changing this table in the same commit.

const currentDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(currentDir, "../..");
const playwrightBin = path.join(frontendDir, "node_modules", "@playwright", "test", "cli.js");

interface Listed {
  project: string;
  file: string;
  title: string;
}

function list(config: string): Listed[] {
  const run = spawnSync(process.execPath, [playwrightBin, "test", "-c", config, "--list", "--reporter=json"], { cwd: frontendDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(run.status, 0, `playwright --list failed: ${run.stderr}`);
  const out: Listed[] = [];
  const walk = (suite: any, titles: string[]): void => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) out.push({ project: t.projectName, file: path.basename(spec.file), title: [...titles, spec.title].join(" > ") });
    }
    for (const child of suite.suites ?? []) walk(child, child.title && !/\.spec\.ts$/.test(child.title) ? [...titles, child.title] : titles);
  };
  for (const suite of JSON.parse(run.stdout).suites) walk(suite, []);
  return out;
}

// What the smoke set must hold: [project, spec file, number of tests]. 16 tests on the desktop project, 3 on the phone project.
const EXPECTED: ReadonlyArray<readonly [string, string, number]> = [
  ["desktop", "a_student_chat.spec.ts", 1], // login, landing, the answered stream with chips and the Sources panel
  ["desktop", "b_outcomes.spec.ts", 3], // refused, not found (English and Marathi)
  ["desktop", "c_errors.spec.ts", 1], // one error stream
  ["desktop", "d_limits.spec.ts", 1], // the 429 countdown
  ["desktop", "e_history.spec.ts", 1], // history delete with the confirm dialog
  ["desktop", "g_roles.spec.ts", 6], // /no-access, the 403 button, teacher and admin preview, the unknown address (splat route), logout
  ["desktop", "i_double_tap.spec.ts", 1], // the double-tap check
  ["desktop", "k_axe.spec.ts", 2], // axe: the answered chat page and the delete dialog
  ["phone", "a_student_chat.spec.ts", 1], // the answered stream on the phone
  ["phone", "o_targets.spec.ts", 2], // the 44 px target check and the chip hit area
];

test("the smoke list holds exactly the expected tests, per project and per spec file", () => {
  const smoke = list("playwright.smoke.config.ts");
  const counts = new Map<string, number>();
  for (const t of smoke) counts.set(`${t.project} ${t.file}`, (counts.get(`${t.project} ${t.file}`) ?? 0) + 1);
  const expected = new Map(EXPECTED.map(([project, file, n]) => [`${project} ${file}`, n]));
  assert.deepEqual([...counts].sort(), [...expected].sort(), "the smoke set changed: a @smoke or @smoke-phone tag was removed, added or renamed");
  assert.equal(smoke.filter((t) => t.project === "desktop").length, 16);
  assert.equal(smoke.filter((t) => t.project === "phone").length, 3);
  assert.equal(smoke.length, 19);
});

test("every smoke test is also in the full suite, and the smoke tags are in the titles", () => {
  const full = new Set(list("playwright.mock.config.ts").map((t) => `${t.project} ${t.file} ${t.title}`));
  const smoke = list("playwright.smoke.config.ts");
  for (const t of smoke) assert.ok(full.has(`${t.project} ${t.file} ${t.title}`), `${t.project} ${t.file} ${t.title}`);
  for (const t of smoke) {
    assert.match(t.title, t.project === "phone" ? /@smoke-phone/ : /@smoke\b/, t.title);
    if (/@smoke-phone/.test(t.title)) assert.match(t.title, /@smoke\b(?!-)/, `${t.title}: a @smoke-phone title also carries @smoke`);
  }
});

test("npm scripts: smoke has its own script, the full test:e2e is the unchanged mock-suite command", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(frontendDir, "package.json"), "utf8")) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts["test:e2e"], "playwright test -c playwright.mock.config.ts");
  assert.equal(pkg.scripts["test:e2e:smoke"], "playwright test -c playwright.smoke.config.ts");
});

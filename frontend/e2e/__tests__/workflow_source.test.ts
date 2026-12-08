import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Step 6b-12d: source rules for .github/workflows/frontend-e2e.yml. GitHub Actions cannot be run here, so the file is kept simple and the
// safety rules that matter are pinned: read-only token, no secrets, no risky triggers, the same action style as ci.yml, and ci.yml's own
// job names untouched (they may be required status checks).

const currentDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const workflows = path.resolve(currentDir, "../../../.github/workflows");
const e2e = fs.readFileSync(path.join(workflows, "frontend-e2e.yml"), "utf8");
const ci = fs.readFileSync(path.join(workflows, "ci.yml"), "utf8");
const lines = e2e.split(/\r?\n/);
const code = lines.filter((l) => !l.trim().startsWith("#")).join("\n");

test("read-only token, no secrets, no write permission, no risky trigger", () => {
  assert.equal([...code.matchAll(/^permissions:\s*$/gm)].length, 1, "one top-level permissions block");
  assert.match(code, /^permissions:\n {2}contents: read\n/m);
  assert.doesNotMatch(code, /:\s*write\b/, "no write permission");
  assert.doesNotMatch(code, /secrets\.|GITHUB_TOKEN|pull_request_target|workflow_run/);
});

test("triggers: push and pull request to main, a nightly schedule and a manual start", () => {
  for (const trigger of ["push:", "pull_request:", "schedule:", "workflow_dispatch:"]) assert.ok(code.includes(`\n  ${trigger}`), trigger);
  assert.equal([...code.matchAll(/branches: \[main\]/g)].length, 2);
});

test("smoke runs the smoke script, the nightly runs the full one, both with a timeout, and only the smoke run is cancelled by a newer one", () => {
  const [smoke, full] = [code.slice(code.indexOf("\n  smoke:"), code.indexOf("\n  full:")), code.slice(code.indexOf("\n  full:"))];
  assert.match(smoke, /run: npm run test:e2e:smoke\n/);
  assert.match(smoke, /timeout-minutes: 15\n/);
  assert.match(smoke, /cancel-in-progress: true/);
  assert.match(full, /run: npm run test:e2e\n/);
  assert.match(full, /timeout-minutes: 60\n/);
  assert.match(full, /cancel-in-progress: false/);
  assert.notEqual(/group: (.*)\n/.exec(smoke)?.[1], /group: (.*)\n/.exec(full)?.[1], "the two jobs use different concurrency groups");
});

test("same Node version, runner and action style as ci.yml; Chromium only; failure-only artifact for 7 days", () => {
  assert.equal([...code.matchAll(/runs-on: ubuntu-latest/g)].length, 2);
  assert.equal([...code.matchAll(/node-version: "22"/g)].length, 2);
  assert.match(ci, /node-version: "22"/);
  for (const action of [...code.matchAll(/uses: (\S+)/g)].map((m) => m[1])) assert.match(action, /^actions\/[a-z-]+@v4$/, action);
  assert.equal([...code.matchAll(/npx playwright install --with-deps chromium/g)].length, 2);
  assert.equal([...code.matchAll(/npx playwright install-deps chromium/g)].length, 2);
  assert.doesNotMatch(code, /firefox|webkit/i);
  assert.equal([...code.matchAll(/if: failure\(\)\n\s+uses: actions\/upload-artifact@v4/g)].length, 2);
  assert.equal([...code.matchAll(/retention-days: 7\n/g)].length, 2);
  assert.match(code, /key: playwright-\$\{\{ runner\.os \}\}-\$\{\{ steps\.playwright\.outputs\.version \}\}/);
});

test("ci.yml keeps its two job names (they may be required status checks)", () => {
  assert.ok(ci.includes("name: Backend Lint, Typecheck & Tests"));
  assert.ok(ci.includes("name: Frontend Typecheck & Build"));
});

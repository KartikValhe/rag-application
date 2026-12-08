import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Step 6b-12e: both Playwright configs retry a failed test once in CI only (never locally), and the reporter prints the result in a way that
// lists a test that passed on its retry as "flaky". The configs are read as source and also loaded with CI set and unset.

const currentDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(currentDir, "../..");
const configs = ["playwright.config.ts", "playwright.mock.config.ts"];

function reporterNames(reporter: unknown): string[] {
  if (typeof reporter === "string") return [reporter];
  if (Array.isArray(reporter)) return reporter.map((r) => (Array.isArray(r) ? String(r[0]) : String(r)));
  return [];
}

async function loadConfig(file: string, ci: string | undefined, tag: string): Promise<{ retries?: number; reporter?: unknown }> {
  const before = process.env.CI;
  if (ci === undefined) delete process.env.CI;
  else process.env.CI = ci;
  try {
    const url = `${pathToFileURL(path.join(frontendDir, file)).href}?${tag}`;
    return (await import(url)).default;
  } finally {
    if (before === undefined) delete process.env.CI;
    else process.env.CI = before;
  }
}

for (const file of configs) {
  test(`${file}: retries is 1 when CI is set and 0 when it is not`, async () => {
    const inCi = await loadConfig(file, "true", `ci-${file}`);
    const local = await loadConfig(file, undefined, `local-${file}`);
    assert.equal(inCi.retries, 1);
    assert.equal(local.retries, 0);
  });

  test(`${file}: the source ties retries to the CI variable and has no fixed higher value`, () => {
    const src = fs.readFileSync(path.join(frontendDir, file), "utf8");
    assert.match(src, /retries:\s*process\.env\.CI\s*\?\s*1\s*:\s*0/);
    assert.equal([...src.matchAll(/\bretries\b/g)].length, 1, "retries is set once");
  });

  test(`${file}: the list reporter is on, so the end of the log names flaky tests`, async () => {
    const config = await loadConfig(file, "true", `rep-${file}`);
    assert.ok(reporterNames(config.reporter).includes("list"));
  });
}

test("the smoke config inherits the retry setting from the mock config", () => {
  const src = fs.readFileSync(path.join(frontendDir, "playwright.smoke.config.ts"), "utf8");
  assert.match(src, /\.\.\.base/);
  assert.doesNotMatch(src, /\bretries\b/);
});

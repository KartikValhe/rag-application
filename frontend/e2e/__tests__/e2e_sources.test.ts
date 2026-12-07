import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Source rules of the browser suite (step 6b-12b): nothing leaves this machine, no secrets or recordings are committed, and the
// Playwright specs stay out of the node and vitest runners.

const frontendDir = path.resolve(import.meta.dirname ?? ".", "../..");
const e2eDir = path.join(frontendDir, "e2e");

function files(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(full));
    else out.push(full);
  }
  return out;
}
const rel = (f: string) => path.relative(frontendDir, f).split(path.sep).join("/");
const mockFiles = files(path.join(e2eDir, "mock-api")).concat(files(path.join(e2eDir, "support")), files(path.join(e2eDir, "flows")));

test("the specs of the mock suite are *.spec.ts and live only in e2e/flows", () => {
  const flows = files(path.join(e2eDir, "flows"));
  assert.ok(flows.length >= 10, "flows a to j");
  for (const f of flows) assert.match(f, /\.spec\.ts$/, rel(f));
  const strays = files(e2eDir).filter((f) => /\.spec\.ts$/.test(f) && !rel(f).startsWith("e2e/flows/") && rel(f) !== "e2e/smoke.spec.ts");
  assert.deepEqual(strays.map(rel), []);
});

test("no *.test.ts or *.test.tsx sits next to a Playwright spec (node and vitest must not pick up specs)", () => {
  for (const f of files(path.join(e2eDir, "flows"))) assert.doesNotMatch(f, /\.test\.tsx?$/, rel(f));
  const vitest = fs.readFileSync(path.join(frontendDir, "vitest.config.ts"), "utf8");
  assert.match(vitest, /src\/\*\*\/\*\.test\.tsx/);
  assert.doesNotMatch(vitest, /e2e/);
});

test("the mock suite names no host outside this machine", () => {
  const urlRe = /https?:\/\/([a-z0-9.[\]:-]+)/gi;
  for (const f of mockFiles) {
    for (const m of fs.readFileSync(f, "utf8").matchAll(urlRe)) {
      const host = m[1].replace(/:\d*$/, "");
      // "example" style hosts are only allowed in the guard's own rules test, never here
      assert.ok(host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost") || host.startsWith("${") || host === "", `${rel(f)} names ${host}`);
    }
  }
});

test("the mock is bound to 127.0.0.1 and the config starts nothing else", () => {
  const server = fs.readFileSync(path.join(e2eDir, "mock-api", "server.ts"), "utf8");
  assert.match(server, /const HOST = "127\.0\.0\.1"/);
  assert.doesNotMatch(server, /0\.0\.0\.0/);
  const config = fs.readFileSync(path.join(frontendDir, "playwright.mock.config.ts"), "utf8");
  assert.match(config, /--host 127\.0\.0\.1/);
  assert.equal((config.match(/command:/g) ?? []).length, 2, "exactly two web servers: the mock and Vite");
  const commands = [...config.matchAll(/command:\s*(.*)/g)].map((m) => m[1]).join(" ");
  assert.doesNotMatch(commands, /docker|uvicorn|alembic|pytest/i);
});

test("recordings are never committed: the output folder is ignored and the config keeps them on failure only", () => {
  const ignore = fs.readFileSync(path.resolve(frontendDir, "../.gitignore"), "utf8");
  assert.match(ignore, /frontend\/e2e-results\//);
  const config = fs.readFileSync(path.join(frontendDir, "playwright.mock.config.ts"), "utf8");
  assert.match(config, /trace: "retain-on-failure"/);
  assert.match(config, /video: "retain-on-failure"/);
  assert.match(config, /screenshot: "only-on-failure"/);
});

test("the mock suite carries no real credential shapes", () => {
  for (const f of mockFiles) {
    const text = fs.readFileSync(f, "utf8");
    assert.doesNotMatch(text, /sk-[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\./, rel(f));
    assert.doesNotMatch(text, /@(gmail|yahoo|outlook|hotmail)\.com/i, rel(f));
  }
});

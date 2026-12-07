import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// `npm test` runs an explicit file list. A new *.test.ts that is not in the list would be skipped silently.
// This guard fails when any *.test.ts under frontend/src is missing from the "test" script of package.json.

const currentDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(currentDir, "../..");
// Folders that hold *.test.ts files: the app sources, the development scripts, the dev-server settings (step 6b-11) and the browser suite (6b-12b).
const testRoots = ["src", "scripts/__tests__", "dev-config/__tests__", "e2e/__tests__"].map((dir) => path.join(frontendDir, dir));

export function listedTestFiles(testScript: string): string[] {
  return testScript
    .split(/\s+/)
    .filter((token) => /\.test\.ts$/.test(token))
    .map((token) => token.replace(/\\/g, "/"));
}

export function findUnlistedTests(onDisk: string[], testScript: string): string[] {
  const listed = new Set(listedTestFiles(testScript));
  return onDisk.filter((f) => !listed.has(f)).sort();
}

function testFilesOnDisk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...testFilesOnDisk(full));
    else if (/\.test\.ts$/.test(entry.name)) out.push(path.relative(frontendDir, full).replace(/\\/g, "/"));
  }
  return out;
}

const pkg = JSON.parse(fs.readFileSync(path.join(frontendDir, "package.json"), "utf-8")) as { scripts: { test: string } };

test("the guard itself: a file missing from the list is reported", () => {
  const script = "node --test --experimental-strip-types src/a/__tests__/a.test.ts src/b/__tests__/b.test.ts";
  assert.deepEqual(findUnlistedTests(["src/a/__tests__/a.test.ts", "src/c/__tests__/c.test.ts"], script), ["src/c/__tests__/c.test.ts"]);
  assert.deepEqual(findUnlistedTests(["src/a/__tests__/a.test.ts"], script), []);
  assert.deepEqual(findUnlistedTests(["src/a/__tests__/a.test.ts.bak"], script), ["src/a/__tests__/a.test.ts.bak"]);
});

test("every *.test.ts under src is in the npm test list", () => {
  const onDisk = testRoots.flatMap((root) => (fs.existsSync(root) ? testFilesOnDisk(root) : []));
  assert.ok(onDisk.length > 20, "the scan must find the existing tests");
  assert.ok(onDisk.some((f) => f.startsWith("scripts/__tests__/")) && onDisk.some((f) => f.startsWith("dev-config/__tests__/")) && onDisk.some((f) => f.startsWith("e2e/__tests__/")), "the scan must reach the script, dev-config and e2e tests");
  assert.deepEqual(findUnlistedTests(onDisk, pkg.scripts.test), [], "add the file(s) to the test script in package.json");
});

test("every .test.ts file in the npm test list exists", () => {
  for (const rel of listedTestFiles(pkg.scripts.test)) {
    if (!/^(src|e2e)\//.test(rel)) continue;
    assert.ok(fs.existsSync(path.join(frontendDir, rel)), `${rel} is listed but missing`);
  }
});

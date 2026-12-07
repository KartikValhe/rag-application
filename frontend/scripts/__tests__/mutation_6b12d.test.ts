// Step 6b-12d: the table of the break-and-restore harness (scripts/mutation_6b12d.ts) is healthy: every mutation applies to the current
// source exactly once, each changes something, ids are unique, the suites and the browser tests it names exist, and the harness refuses to
// start when the unmutated suites are red. The engine is the one of step 6b-15 (tested in mutation_6b15.test.ts).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applyMutation, RefuseError, runMatrix } from "../mutation_6b15_lib.ts";
import { COMPONENT_SUITES, e2eGreps, MUTATIONS, NODE_SUITES } from "../mutation_6b12d_lib.ts";

const frontendDir = path.resolve(import.meta.dirname ?? ".", "../..");

test("every mutation applies to the current source and changes it", () => {
  assert.equal(MUTATIONS.length, 8);
  for (const m of MUTATIONS) {
    const source = fs.readFileSync(path.join(frontendDir, m.file), "utf8");
    assert.notEqual(applyMutation(source, m), source, m.id);
  }
});

test("ids are unique, files are production sources, and the suites exist", () => {
  assert.equal(new Set(MUTATIONS.map((m) => m.id)).size, MUTATIONS.length);
  for (const m of MUTATIONS) {
    assert.match(m.file, /^src\//, m.id);
    assert.equal(/fixtures|__tests__|\.test\./.test(m.file), false, m.id);
  }
  for (const suite of [...NODE_SUITES, ...COMPONENT_SUITES]) assert.equal(fs.existsSync(path.join(frontendDir, suite)), true, suite);
});

test("every browser test a mutation names exists as a literal part of a title", () => {
  const specs = fs
    .readdirSync(path.join(frontendDir, "e2e/flows"))
    .map((f) => fs.readFileSync(path.join(frontendDir, "e2e/flows", f), "utf8"))
    .join("\n");
  for (const m of MUTATIONS) if (m.e2e !== undefined) assert.ok(specs.includes(m.e2e.grep), `${m.id}: ${m.e2e.grep}`);
  assert.ok(e2eGreps("desktop").length > 0);
});

test("the harness refuses to start when the unmutated suites are red, and touches no file", () => {
  const writes: string[] = [];
  const files = new Map(MUTATIONS.map((m) => [m.file, fs.readFileSync(path.join(frontendDir, m.file), "utf8")]));
  const deps = (node: boolean, components: boolean) => ({
    readFile: (f: string) => files.get(f) as string,
    writeFile: (f: string) => void writes.push(f),
    runNode: () => ({ ok: node }),
    runComponents: () => ({ ok: components }),
    log: () => undefined,
  });
  assert.throws(() => runMatrix(MUTATIONS, deps(false, true)), RefuseError);
  assert.throws(() => runMatrix(MUTATIONS, deps(true, false)), RefuseError);
  assert.deepEqual(writes, []);
  const command = fs.readFileSync(path.join(frontendDir, "scripts/mutation_6b12d.ts"), "utf8");
  assert.match(command, /runMatrix\(/);
  assert.match(command, /NODE_SUITES/);
  assert.match(command, /COMPONENT_SUITES/);
});

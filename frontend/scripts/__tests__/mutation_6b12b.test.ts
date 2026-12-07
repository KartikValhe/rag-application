// Step 6b-12b: the table of the break-and-restore harness (scripts/mutation_6b12b.ts) is healthy: every mutation can still be applied to
// the current source (its text occurs exactly once), each changes something, ids are unique, and the suites and flows named exist.
// The engine (refusal when the baseline is red, restore, SHA-256) is the one of step 6b-15 and is tested in mutation_6b15.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applyMutation, RefuseError, runMatrix } from "../mutation_6b15_lib.ts";
import { COMPONENT_SUITES, E2E_SPECS, MUTATIONS, NODE_SUITES } from "../mutation_6b12b_lib.ts";

const frontendDir = path.resolve(import.meta.dirname ?? ".", "../..");

test("every mutation applies to the current source and changes it", () => {
  assert.equal(MUTATIONS.length >= 16, true);
  for (const m of MUTATIONS) {
    const source = fs.readFileSync(path.join(frontendDir, m.file), "utf8");
    assert.notEqual(applyMutation(source, m), source, m.id);
  }
});

test("ids are unique, files are production sources, and the suites and flows exist", () => {
  assert.equal(new Set(MUTATIONS.map((m) => m.id)).size, MUTATIONS.length);
  for (const m of MUTATIONS) {
    assert.match(m.file, /^src\/(App\.tsx|features\/(auth|chat)\/(?!__tests__))/, m.id);
    assert.equal(/fixtures|\.test\./.test(m.file), false, m.id);
  }
  for (const suite of [...NODE_SUITES, ...COMPONENT_SUITES, ...E2E_SPECS]) assert.equal(fs.existsSync(path.join(frontendDir, suite)), true, suite);
  // all three changes of the step are in the table
  for (const prefix of ["B", "D", "J"]) assert.ok(MUTATIONS.some((m) => m.id.startsWith(prefix)), prefix);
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
  const command = fs.readFileSync(path.join(frontendDir, "scripts/mutation_6b12b.ts"), "utf8");
  assert.match(command, /runMatrix\(MUTATIONS/);
  assert.match(command, /\.\.\.NODE_SUITES/);
  assert.match(command, /\.\.\.COMPONENT_SUITES/);
  assert.match(command, /\.\.\.E2E_SPECS/);
});

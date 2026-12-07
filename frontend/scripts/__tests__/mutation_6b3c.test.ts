// Step 6b-3c: the table of the break-and-restore harness (scripts/mutation_6b3c.ts) is healthy: every mutation can still be applied to the
// current source (its text occurs exactly once), each changes something, ids are unique, and the suites named exist. The harness engine
// (refusal when the baseline is red, restore, SHA-256) is the one of step 6b-15 and is tested in mutation_6b15.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applyMutation, RefuseError, runMatrix } from "../mutation_6b15_lib.ts";
import { COMPONENT_SUITES, MUTATIONS, NODE_SUITES } from "../mutation_6b3c_lib.ts";

const frontendDir = path.resolve(import.meta.dirname ?? ".", "../..");

test("every mutation applies to the current source and changes it", () => {
  assert.equal(MUTATIONS.length >= 12, true);
  for (const m of MUTATIONS) {
    const source = fs.readFileSync(path.join(frontendDir, m.file), "utf8");
    const mutated = applyMutation(source, m);
    assert.notEqual(mutated, source, m.id);
  }
});

test("ids are unique, files are production sources (not tests or fixtures), and the suites exist", () => {
  assert.equal(new Set(MUTATIONS.map((m) => m.id)).size, MUTATIONS.length);
  for (const m of MUTATIONS) {
    assert.match(m.file, /^src\/features\/chat\/(?!__tests__)/, m.id);
    assert.equal(m.file.includes("fixtures"), false);
  }
  for (const suite of [...NODE_SUITES, ...COMPONENT_SUITES]) assert.equal(fs.existsSync(path.join(frontendDir, suite)), true, suite);
});

test("the suites are the new replay suites of this step only", () => {
  assert.deepEqual([...NODE_SUITES].sort(), ["src/features/chat/__tests__/real_fixture_guard.test.ts", "src/features/chat/__tests__/real_stream_contract.test.ts", "src/features/chat/__tests__/real_vs_fake_shape.test.ts"]);
  assert.deepEqual([...COMPONENT_SUITES], ["src/features/chat/__tests__/real_stream_page.test.tsx"]);
});

test("the harness refuses to start when the unmutated suites are red, and touches no file (this table, fake files and suites)", () => {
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
  // The real command uses this engine and both of the new suite lists.
  const command = fs.readFileSync(path.join(frontendDir, "scripts/mutation_6b3c.ts"), "utf8");
  assert.match(command, /runMatrix\(MUTATIONS/);
  assert.match(command, /\.\.\.NODE_SUITES/);
  assert.match(command, /\.\.\.COMPONENT_SUITES/);
});

// Step 6b-12c: the table of the break-and-restore harness (scripts/mutation_6b12c.ts) is healthy: every mutation can still be applied to
// the current source (its text occurs exactly once), each changes something, ids are unique, and the suites and flows named exist.
// The engine (refusal when the baseline is red, restore, SHA-256) is the one of step 6b-15 and is tested in mutation_6b15.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applyMutation, RefuseError, runMatrix } from "../mutation_6b15_lib.ts";
import { COMPONENT_SUITES, e2eGreps, MUTATIONS, NODE_SUITES } from "../mutation_6b12c_lib.ts";

const frontendDir = path.resolve(import.meta.dirname ?? ".", "../..");

test("every mutation applies to the current source and changes it", () => {
  assert.equal(MUTATIONS.length >= 19, true);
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
  // every change of the step is in the table: chip, drawer, landmarks and headings, language, colours and names, B199
  for (const prefix of ["C", "D", "L", "H", "G", "K", "S"]) assert.ok(MUTATIONS.some((m) => m.id.startsWith(prefix)), prefix);
});

test("every browser flow a mutation names exists: a state of the shared list plus a title fragment, or a literal title", () => {
  const specs = fs
    .readdirSync(path.join(frontendDir, "e2e/flows"))
    .map((f) => fs.readFileSync(path.join(frontendDir, "e2e/flows", f), "utf8"))
    .join("\n");
  const states = fs.readFileSync(path.join(frontendDir, "e2e/support/states.ts"), "utf8");
  for (const m of MUTATIONS) {
    if (m.e2e === undefined) continue;
    // Titles of the per-state flows are built as `${state.name}: <fragment>` (and "dark: <state>"), so those are checked in two parts.
    const built = /^(?:dark: )?([a-z0-9 -]+?)(?:: (.+))?$/.exec(m.e2e.grep);
    const literal = specs.includes(m.e2e.grep.replace(/ @phone$/, ""));
    const stateName = built?.[1] ?? "";
    const viaState = built !== null && built[2] !== undefined && states.includes(`"${stateName}"`) && specs.includes(built[2].split(" ").slice(0, 2).join(" "));
    const darkState = m.e2e.grep.startsWith("dark: ") && states.includes(`"${m.e2e.grep.slice("dark: ".length).replace(/ @phone$/, "")}"`);
    assert.ok(literal || viaState || darkState, `${m.id}: ${m.e2e.grep}`);
  }
  assert.ok(e2eGreps("desktop").length > 0 && e2eGreps("phone").length > 0);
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
  const command = fs.readFileSync(path.join(frontendDir, "scripts/mutation_6b12c.ts"), "utf8");
  assert.match(command, /runMatrix\(/);
  assert.match(command, /NODE_SUITES/);
  assert.match(command, /COMPONENT_SUITES/);
});

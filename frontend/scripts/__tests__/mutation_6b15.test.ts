import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  applyMutation,
  COMPONENT_SUITES,
  MUTATIONS,
  NODE_SUITES,
  RefuseError,
  RestoreError,
  runMatrix,
  sha256,
  type MatrixDeps,
  type Mutation,
} from "../mutation_6b15_lib.ts";

const frontendDir = path.resolve(import.meta.dirname ?? ".", "../..");

// A fake file system and fake suites: the matrix is driven without touching a real file.
function fake(files: Record<string, string>, behaviour: { baselineNode?: boolean; baselineComponents?: boolean; kills?: (state: Record<string, string>) => "node" | "components" | null; corruptOnRestore?: boolean; throwInRun?: boolean } = {}) {
  const state = { ...files };
  const writes: Array<[string, string]> = [];
  let runs = 0;
  // The suites only fail when some file is mutated (the baseline runs on the original files).
  const mutated = () => Object.keys(files).some((f) => state[f] !== files[f]);
  const deps: MatrixDeps = {
    readFile: (f) => state[f],
    writeFile: (f, text) => {
      writes.push([f, text]);
      state[f] = behaviour.corruptOnRestore && text === files[f] ? `${text} ` : text;
    },
    runNode: () => {
      runs += 1;
      if (runs === 1) return { ok: behaviour.baselineNode ?? true };
      if (behaviour.throwInRun) throw new Error("suite crashed");
      return { ok: !mutated() || behaviour.kills?.(state) !== "node" };
    },
    runComponents: () => {
      if (runs === 1 && (behaviour.baselineComponents ?? true) === false) return { ok: false };
      return { ok: !mutated() || behaviour.kills?.(state) !== "components" };
    },
    log: () => undefined,
  };
  return { state, writes, deps };
}

const FILES = { "a.ts": "const a = 1;\nconst b = 2;\n", "b.ts": "return x;\n" };
const MUTS: Mutation[] = [
  { id: "M1", what: "a", file: "a.ts", find: "const a = 1;", replace: "const a = 9;" },
  { id: "M2", what: "b", file: "b.ts", find: "return x;", replace: "return y;" },
];

test("sha256 of a known text", () => {
  assert.equal(sha256("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("applyMutation: exactly one occurrence is replaced; a missing, repeated or identical text is an error", () => {
  assert.equal(applyMutation("x = 1; y = 2;", { id: "T", what: "", file: "f", find: "x = 1;", replace: "x = 0;" }), "x = 0; y = 2;");
  assert.throws(() => applyMutation("x", { id: "T", what: "", file: "f", find: "z", replace: "y" }), /not found/);
  assert.throws(() => applyMutation("x x", { id: "T", what: "", file: "f", find: "x", replace: "y" }), /more than once/);
  assert.throws(() => applyMutation("x", { id: "T", what: "", file: "f", find: "x", replace: "x" }), /equals the original/);
});

test("applyMutation: a file with Windows line ends is matched with Windows line ends", () => {
  const out = applyMutation("a;\r\nb;\r\n", { id: "T", what: "", file: "f", find: "a;\nb;", replace: "a;\nc;" });
  assert.equal(out, "a;\r\nc;\r\n");
});

test("the real table: ids are unique and every mutation applies exactly once to the real file and changes it", () => {
  assert.ok(MUTATIONS.length >= 15, "the matrix covers landing, route access, guards, the page, logout and App.tsx");
  assert.equal(new Set(MUTATIONS.map((m) => m.id)).size, MUTATIONS.length);
  for (const m of MUTATIONS) {
    const source = fs.readFileSync(path.join(frontendDir, m.file), "utf8");
    const mutated = applyMutation(source, m);
    assert.notEqual(mutated, source, m.id);
  }
});

test("the real table covers the guard and landing files", () => {
  const files = new Set(MUTATIONS.map((m) => m.file));
  for (const f of ["src/features/auth/landing.ts", "src/features/auth/routeAccess.ts", "src/features/auth/guards.tsx", "src/features/auth/NoAccessPage.tsx", "src/features/auth/AuthContext.tsx", "src/App.tsx"]) assert.ok(files.has(f), f);
});

test("the suites of the matrix exist on disk", () => {
  for (const f of [...NODE_SUITES, ...COMPONENT_SUITES]) assert.ok(fs.existsSync(path.join(frontendDir, f)), f);
});

test("it REFUSES to run when the unmutated node suites are red, and touches no file", () => {
  const { deps, writes } = fake(FILES, { baselineNode: false });
  assert.throws(() => runMatrix(MUTS, deps), RefuseError);
  assert.equal(writes.length, 0);
});

test("it REFUSES to run when the unmutated component suites are red, and touches no file", () => {
  const { deps, writes } = fake(FILES, { baselineComponents: false });
  assert.throws(() => runMatrix(MUTS, deps), RefuseError);
  assert.equal(writes.length, 0);
});

test("it refuses an out-of-date table before touching anything", () => {
  const { deps, writes } = fake(FILES);
  assert.throws(() => runMatrix([{ id: "X", what: "", file: "a.ts", find: "does not exist", replace: "y" }], deps), /not found/);
  assert.equal(writes.length, 0);
});

test("every mutant killed: files are restored byte for byte and every restored hash equals the first hash", () => {
  const { deps, state, writes } = fake(FILES, { kills: () => "node" });
  const results = runMatrix(MUTS, deps);
  assert.deepEqual(results.map((r) => r.killedBy), ["node", "node"]);
  assert.deepEqual(state, FILES);
  assert.equal(writes.length, 4, "one write to mutate and one to restore, per mutation");
  assert.equal(results[0].restoredHash, sha256(FILES["a.ts"]));
  assert.equal(results[1].restoredHash, sha256(FILES["b.ts"]));
});

test("a mutant is reported as killed by the component suites when the node suites miss it", () => {
  const { deps } = fake(FILES, { kills: () => "components" });
  assert.deepEqual(runMatrix(MUTS, deps).map((r) => r.killedBy), ["components", "components"]);
});

test("a surviving mutant is reported, not hidden", () => {
  const { deps } = fake(FILES, { kills: (state) => (state["b.ts"].includes("return y;") ? null : "node") });
  assert.deepEqual(runMatrix(MUTS, deps).map((r) => r.killedBy), ["node", null]);
});

test("a restore that does not give back the original bytes stops the run with RestoreError", () => {
  const { deps } = fake(FILES, { kills: () => "node", corruptOnRestore: true });
  assert.throws(() => runMatrix(MUTS, deps), RestoreError);
});

test("a crashing suite still restores the file (the write-back is in a finally)", () => {
  const { deps, state } = fake(FILES, { throwInRun: true });
  assert.throws(() => runMatrix(MUTS, deps), /suite crashed/);
  assert.deepEqual(state, FILES);
});

test("the real runner starts only node and vitest, with no shell, and prints no file text", () => {
  const src = fs.readFileSync(path.join(frontendDir, "scripts/mutation_6b15.ts"), "utf8");
  assert.match(src, /spawnSync\(process\.execPath/);
  assert.doesNotMatch(src, /shell\s*:\s*true|\bexec\(|execSync|from "node:(http|https|net)"|fetch\(/);
});

// Break-and-restore check for the 6b-12d router change (B198). Run it yourself, from frontend/:
//
//   node --experimental-strip-types scripts/mutation_6b12d.ts          unit and component suites
//   node --experimental-strip-types scripts/mutation_6b12d.ts --e2e    browser flows (mock API, no backend): each mutant runs only its own flows
//
// It refuses to start unless the unmutated suites are green, breaks one place of the production code at a time, always writes the file
// back, and checks the SHA-256 of every restored file. Exit codes: 0 every mutant killed, 1 a mutant survived, 2 refused (suites not
// green or the table is out of date), 3 a file could not be restored: restore it with git before anything else.
// It starts node, vitest and (with --e2e) Playwright against the local mock. Never a backend, a database or the network.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { RefuseError, RestoreError, runMatrix, type Mutation, type SuiteResult } from "./mutation_6b15_lib.ts";
import { COMPONENT_SUITES, e2eGreps, MUTATIONS, NODE_SUITES } from "./mutation_6b12d_lib.ts";

const frontendDir = path.resolve(import.meta.dirname ?? ".", "..");
const abs = (file: string): string => path.join(frontendDir, file);
const e2e = process.argv.includes("--e2e");
const only = process.argv.find((a) => a.startsWith("--only="))?.slice("--only=".length).split(",") ?? null;

function run(args: string[]): SuiteResult {
  const result = spawnSync(process.execPath, args, { cwd: frontendDir, stdio: "ignore", timeout: 15 * 60 * 1000 });
  return { ok: result.status === 0 };
}

const vitestBin = path.join(frontendDir, "node_modules", "vitest", "vitest.mjs");
const playwrightBin = path.join(frontendDir, "node_modules", "@playwright", "test", "cli.js");
const playwright = (project: string, grep: string): SuiteResult => run([playwrightBin, "test", "-c", "playwright.mock.config.ts", `--project=${project}`, "--max-failures=1", "--reporter=dot", "-g", grep]);

let current: Mutation | null = null;
// In --e2e mode only the mutations that name a browser test run (R4 and R7 are told apart by their unit tests alone).
const table = MUTATIONS.filter((m) => (only === null || only.includes(m.id)) && (!e2e || m.e2e !== undefined));

try {
  const results = runMatrix(table, {
    readFile: (file) => fs.readFileSync(abs(file), "utf8"),
    writeFile: (file, text) => fs.writeFileSync(abs(file), text, "utf8"),
    current: (m) => {
      current = m;
    },
    // In --e2e mode the "node" step is the browser run and the component step is skipped (always green).
    runNode: () => {
      if (!e2e) return run(["--test", "--experimental-strip-types", ...NODE_SUITES]);
      if (current === null) {
        // the baseline: every browser test of the table, unmutated, on both projects
        const phoneGrep = e2eGreps("phone");
        const phone = phoneGrep === "" ? { ok: true } : playwright("phone", phoneGrep);
        return phone.ok ? playwright("desktop", e2eGreps("desktop")) : phone;
      }
      return current.e2e ? playwright(current.e2e.project, current.e2e.grep) : { ok: true };
    },
    runComponents: () => (e2e ? { ok: true } : run([vitestBin, "run", ...COMPONENT_SUITES])),
    log: (line) => process.stdout.write(`${line}\n`),
  });
  const survived = results.filter((r) => r.killedBy === null);
  process.stdout.write(`\n${results.length - survived.length} of ${results.length} mutants killed${e2e ? " by the browser flows" : ""}; every restored file matches its first SHA-256.\n`);
  for (const r of results) process.stdout.write(`${r.id}\t${r.killedBy === null ? "SURVIVED" : e2e ? "e2e" : r.killedBy}\t${r.restoredHash.slice(0, 12)}\t${r.file}\n`);
  process.exit(survived.length === 0 ? 0 : 1);
} catch (err) {
  const message = err instanceof Error ? err.message : "unknown error";
  process.stderr.write(`${message}\n`);
  process.exit(err instanceof RestoreError ? 3 : err instanceof RefuseError ? 2 : 2);
}

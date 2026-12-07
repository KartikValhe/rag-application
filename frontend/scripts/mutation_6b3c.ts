// Break-and-restore check for the real-stream replay (step 6b-3c). Run it yourself, from frontend/:
//
//   node --experimental-strip-types scripts/mutation_6b3c.ts
//
// It refuses to start unless the unmutated replay suites are green, breaks one place of the production chat code at a time, always
// writes the file back, and checks the SHA-256 of every restored file. Exit codes: 0 every mutant killed, 1 a mutant survived, 2 refused
// (suites not green or the table is out of date), 3 a file could not be restored: restore it with git before anything else.
// It starts only node and vitest, never a server, a browser or the network. The table is in mutation_6b3c_lib.ts.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { RefuseError, RestoreError, runMatrix, type SuiteResult } from "./mutation_6b15_lib.ts";
import { COMPONENT_SUITES, MUTATIONS, NODE_SUITES } from "./mutation_6b3c_lib.ts";

const frontendDir = path.resolve(import.meta.dirname ?? ".", "..");
const abs = (file: string): string => path.join(frontendDir, file);

function run(args: string[]): SuiteResult {
  const result = spawnSync(process.execPath, args, { cwd: frontendDir, stdio: "ignore", timeout: 10 * 60 * 1000 });
  return { ok: result.status === 0 };
}

const vitestBin = path.join(frontendDir, "node_modules", "vitest", "vitest.mjs");

try {
  const results = runMatrix(MUTATIONS, {
    readFile: (file) => fs.readFileSync(abs(file), "utf8"),
    writeFile: (file, text) => fs.writeFileSync(abs(file), text, "utf8"),
    runNode: () => run(["--test", "--experimental-strip-types", ...NODE_SUITES]),
    runComponents: () => run([vitestBin, "run", ...COMPONENT_SUITES]),
    log: (line) => process.stdout.write(`${line}\n`),
  });
  const survived = results.filter((r) => r.killedBy === null);
  process.stdout.write(`\n${results.length - survived.length} of ${results.length} mutants killed; every restored file matches its first SHA-256.\n`);
  for (const r of results) process.stdout.write(`${r.id}\t${r.killedBy ?? "SURVIVED"}\t${r.restoredHash.slice(0, 12)}\t${r.file}\n`);
  process.exit(survived.length === 0 ? 0 : 1);
} catch (err) {
  const message = err instanceof Error ? err.message : "unknown error";
  process.stderr.write(`${message}\n`);
  process.exit(err instanceof RestoreError ? 3 : err instanceof RefuseError ? 2 : 2);
}

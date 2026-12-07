// Turns the raw recordings of the stream probe into committed fixtures (step 6b-3c). From frontend/:
//
//   node --experimental-strip-types scripts/scrub_sse_fixture.ts answered_en        (one fixture of the table)
//   node --experimental-strip-types scripts/scrub_sse_fixture.ts all                (all nine; nothing is written if one is refused)
//   options: --from <folder of the raw recordings, default the temp folder>, --slug <a slug to replace>
//
// It reads only the nine files named in scripts/scrub_sse_fixture_lib.ts, from outside the repository, and writes only into
// src/features/chat/__tests__/fixtures/real/. It prints numbers and names, never a text of a recording. The logic is in
// scrub_sse_fixture_lib.ts (tested in scripts/__tests__/scrub_sse_fixture.test.ts).
import os from "node:os";
import path from "node:path";
import { runScrubCli } from "./scrub_sse_fixture_lib.ts";

const frontendDir = path.resolve(import.meta.dirname ?? ".", "..");

process.exit(
  runScrubCli({
    argv: process.argv.slice(2),
    repoRoot: path.resolve(frontendDir, ".."),
    fixturesRoot: path.join(frontendDir, "src", "features", "chat", "__tests__", "fixtures", "real"),
    defaultFrom: os.tmpdir(),
    out: (line) => process.stdout.write(`${line}\n`),
  }),
);

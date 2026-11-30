// Development-only probe of the chat stream. Run it yourself against a backend on this machine:
//
//   CHAT_E2E_EMAIL=... CHAT_E2E_TENANT=acme CHAT_E2E_PASSWORD=... \
//     node --experimental-strip-types scripts/stream_probe.ts [options] "your question"
//
// Options: --base-url http://localhost:8000, --class NAME, --subject NAME, --show-text,
//          --save (write the raw stream to the OS temp directory) or --save-dir DIR, --label NAME.
// Everything else is in stream_probe_lib.ts. This is the only file that writes to the terminal.
import os from "node:os";
import path from "node:path";
import { runProbe } from "./stream_probe_lib.ts";

const repoRoot = path.resolve(import.meta.dirname ?? ".", "../..");

const code = await runProbe({
  argv: process.argv.slice(2),
  env: process.env,
  fetch: globalThis.fetch,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  now: () => performance.now(),
  scheduler: { setTimeout: (callback, ms) => setTimeout(callback, ms), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
  newRequestId: () => crypto.randomUUID(),
  repoRoot,
  tmpDir: os.tmpdir(),
  registerAbort: (abort) => {
    process.once("SIGINT", abort);
  },
});
process.exitCode = code;

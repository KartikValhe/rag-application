// Development check of a proxy in front of the chat stream. Run it yourself:
//
//   CHAT_E2E_EMAIL=... CHAT_E2E_TENANT=acme CHAT_E2E_PASSWORD=... \
//     node --experimental-strip-types scripts/sse_check.ts [options] "a question with a long answer"
//
// Options: --base-url http://localhost:8000 (the default), --class NAME, --subject NAME, --show-text,
//          --allow-host <exact host> (only for a base URL that is not on this machine: https, interactive, confirmed).
// Exit codes: 0 streaming OK, 1 the run failed, 2 refused, 3 BUFFERED, 4 inconclusive.
// Everything else is in sse_check_lib.ts. This is the only file that writes to the terminal.
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { runCheck } from "./sse_check_lib.ts";

const repoRoot = path.resolve(import.meta.dirname ?? ".", "../..");
const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;

function confirm(prompt: string): Promise<string | null> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.once("close", () => resolve(null));
    rl.question(prompt, (answer) => {
      rl.removeAllListeners("close");
      rl.close();
      resolve(answer);
    });
  });
}

const code = await runCheck({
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
  interactive,
  confirm,
});
process.exitCode = code;

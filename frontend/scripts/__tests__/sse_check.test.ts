import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import {
  CHECK_OPTION_NAMES,
  THRESHOLDS,
  VERDICT_BUFFERED,
  VERDICT_INCONCLUSIVE,
  VERDICT_STREAMING,
  classifyTiming,
  parseCheckArgs,
  runCheck,
  type CheckRunOptions,
  type TimedEvent,
} from "../sse_check_lib.ts";

// Tests of the SSE proxy check (scripts/sse_check.ts): the timing classifier as a table, the safety rules for a
// target that is not on this machine, and the output rules. The network is a fake fetch; no real host is contacted.

const here = import.meta.dirname ?? ".";
const frontendDir = path.resolve(here, "../..");
const PASSWORD = "CANARY-password-Zq81!";
const TOKEN = "CANARY.access.token-7f3a9c";
const QUESTION = "QUESTION-CANARY-explain-everything";
const ANSWER_TEXT = "ANSWER-CANARY text one two three four five six";
const HOST = "api.example.com";
const REMOTE = `https://${HOST}`;
const CONV_ID = "6f84fb23-8299-4628-a686-20fbb42514cd";
const ENV = { CHAT_E2E_EMAIL: "student@acme.edu", CHAT_E2E_TENANT: "acme", CHAT_E2E_PASSWORD: PASSWORD };

// ── the classifier ───────────────────────────────────────────────────────────────────────────────────

const tok = (at: number): TimedEvent => ({ name: "token", at });
const spread = (from: number, step: number, n: number): TimedEvent[] => Array.from({ length: n }, (_, i) => tok(from + i * step));

interface Row {
  name: string;
  events: TimedEvent[];
  total: number;
  verdict: string;
}

const TABLE: Row[] = [
  {
    name: "clearly incremental: 20 tokens over two seconds",
    events: [{ name: "meta", at: 800 }, ...spread(1000, 100, 20), { name: "done", at: 3000 }],
    total: 3000,
    verdict: VERDICT_STREAMING,
  },
  {
    name: "one lump at the end: everything arrives together after the server finished",
    events: [{ name: "meta", at: 3000 }, ...spread(3000, 0, 20), { name: "done", at: 3010 }],
    total: 3010,
    verdict: VERDICT_BUFFERED,
  },
  {
    name: "one lump at the end, a little spread inside the lump",
    events: [{ name: "meta", at: 3000 }, ...spread(3001, 10, 20), { name: "done", at: 3300 }],
    total: 3300,
    verdict: VERDICT_BUFFERED,
  },
  {
    name: "meta early but every token in one late lump (an answer buffered by the proxy)",
    events: [{ name: "meta", at: 200 }, ...spread(3000, 2, 25), { name: "done", at: 3100 }],
    total: 3100,
    verdict: VERDICT_BUFFERED,
  },
  {
    name: "one lump early: everything within a few milliseconds of the start (a very fast answer looks the same)",
    events: [{ name: "meta", at: 10 }, ...spread(12, 1, 20), { name: "done", at: 40 }],
    total: 40,
    verdict: VERDICT_INCONCLUSIVE,
  },
  { name: "few tokens: three, well spread", events: [{ name: "meta", at: 100 }, ...spread(1000, 1000, 3), { name: "done", at: 4000 }], total: 4000, verdict: VERDICT_INCONCLUSIVE },
  { name: "empty: no event at all", events: [], total: 0, verdict: VERDICT_INCONCLUSIVE },
  { name: "a single token", events: [{ name: "meta", at: 100 }, tok(1500), { name: "done", at: 1600 }], total: 1600, verdict: VERDICT_INCONCLUSIVE },
  {
    name: "a schedule answer: meta, one token, done (no model, nothing to judge)",
    events: [{ name: "meta", at: 50 }, tok(60), { name: "done", at: 70 }],
    total: 70,
    verdict: VERDICT_INCONCLUSIVE,
  },
  {
    name: "only meta and done (no token events)",
    events: [{ name: "meta", at: 500 }, { name: "done", at: 2500 }],
    total: 2500,
    verdict: VERDICT_INCONCLUSIVE,
  },
  {
    name: "two lumps: three tokens early, seventeen after a long pause",
    events: [...spread(100, 0, 3), ...spread(5000, 0, 17)],
    total: 5000,
    verdict: VERDICT_INCONCLUSIVE,
  },
  {
    name: "streaming with a few late tokens and small gaps",
    events: spread(1200, 250, 8),
    total: 3000,
    verdict: VERDICT_STREAMING,
  },
];

for (const row of TABLE) {
  test(`classifier: ${row.name}`, () => {
    assert.equal(classifyTiming(row.events, row.total).verdict, row.verdict);
  });
}

test("classifier: the measured numbers of the incremental row", () => {
  const r = classifyTiming([{ name: "meta", at: 800 }, ...spread(1000, 100, 20), { name: "done", at: 3000 }], 3000);
  assert.equal(r.timeToFirstEvent, 800);
  assert.equal(r.timeToFirstToken, 1000);
  assert.equal(r.tokenCount, 20);
  assert.equal(r.longestGap, 200, "meta (800) to the first token (1000); every other gap is 100");
  assert.equal(r.total, 3000);
  assert.ok(r.reason.length > 0);
});

test("classifier: the empty row has no numbers, only the verdict", () => {
  const r = classifyTiming([], 0);
  assert.equal(r.timeToFirstEvent, null);
  assert.equal(r.timeToFirstToken, null);
  assert.equal(r.tokenCount, 0);
  assert.equal(r.longestGap, null);
  assert.equal(r.verdict, VERDICT_INCONCLUSIVE);
});

test("classifier: the verdict texts are the ones in the documentation", () => {
  assert.equal(VERDICT_STREAMING, "streaming OK");
  assert.equal(VERDICT_BUFFERED, "BUFFERED (all events arrived together at the end)");
  assert.equal(VERDICT_INCONCLUSIVE, "inconclusive");
});

test("classifier: the thresholds are the documented ones", () => {
  assert.deepEqual(THRESHOLDS, { minTokenEvents: 5, lumpWindowMs: 300, lateMs: 1000, minSpreadMs: 500, maxGapShare: 0.8 });
});

test("classifier: boundaries (5 tokens, 300 ms lump, 1000 ms late, 500 ms spread)", () => {
  const v = (events: TimedEvent[]) => classifyTiming(events, 9999).verdict;
  assert.equal(v(spread(1000, 0, 5)), VERDICT_BUFFERED, "five tokens at the same time, at 1000 ms");
  assert.equal(v(spread(1000, 0, 4)), VERDICT_INCONCLUSIVE, "four tokens are too few");
  assert.equal(v(spread(999, 0, 5)), VERDICT_INCONCLUSIVE, "a lump at 999 ms is early");
  assert.equal(v(spread(1000, 75, 5)), VERDICT_BUFFERED, "spread exactly 300 ms is still a lump");
  assert.equal(v(spread(1000, 76, 5)), VERDICT_INCONCLUSIVE, "spread 304 ms is neither a lump nor a stream");
  assert.equal(v(spread(1000, 125, 5)), VERDICT_STREAMING, "spread exactly 500 ms is a stream");
  assert.equal(v(spread(1000, 124, 5)), VERDICT_INCONCLUSIVE, "spread 496 ms is not yet a stream");
});

test("classifier: the longest gap may be at most 80 percent of the spread of the tokens", () => {
  const v = (events: TimedEvent[]) => classifyTiming(events, 9999).verdict;
  assert.equal(v([tok(1000), tok(1000), tok(1000), tok(1000), tok(1200), tok(2000)]), VERDICT_STREAMING, "gap 800 of 1000");
  assert.equal(v([tok(1000), tok(1000), tok(1000), tok(1000), tok(1199), tok(2000)]), VERDICT_INCONCLUSIVE, "gap 801 of 1000");
});

test("classifier: the order of the input does not matter", () => {
  const events = [{ name: "meta", at: 800 }, ...spread(1000, 100, 20), { name: "done", at: 3000 }];
  const shuffled = [...events].reverse();
  assert.deepEqual(classifyTiming(shuffled, 3000), classifyTiming(events, 3000));
});

test("classifier: odd numbers never throw", () => {
  for (const events of [[tok(Number.NaN)], [tok(-5), tok(-1)], [tok(Infinity), tok(1)], spread(0, 1, 5000)]) {
    assert.doesNotThrow(() => classifyTiming(events, Number.NaN));
  }
});

// ── arguments ────────────────────────────────────────────────────────────────────────────────────────

test("the options are the documented ones and none takes a secret", () => {
  assert.deepEqual([...CHECK_OPTION_NAMES], ["base-url", "allow-host", "class", "subject", "show-text"]);
  const r = parseCheckArgs(["--password", "hunter2", "q?"]);
  assert.equal(r.ok, false);
  assert.ok(!JSON.stringify(r).includes("hunter2"));
});

test("the default target is this machine", () => {
  const r = parseCheckArgs(["a question"]);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.args.baseUrl, "http://localhost:8000");
    assert.equal(r.args.allowHost, null);
    assert.equal(r.args.showText, false);
  }
});

test("exactly one question is needed, and a refusal never repeats an argument", () => {
  assert.equal(parseCheckArgs([]).ok, false);
  assert.equal(parseCheckArgs(["a", "b"]).ok, false);
  const bad = parseCheckArgs(["--nope=SECRET-ARG", "q"]);
  assert.equal(bad.ok, false);
  assert.ok(!JSON.stringify(bad).includes("SECRET-ARG"));
});

// ── the run, with a fake server ──────────────────────────────────────────────────────────────────────

const json = (status: number, data: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });

const meta = `event: meta\ndata: {"message_id":"68d57458-1a36-4854-a971-6e3b805168b9","user_message_id":"f764aa9f-7526-400c-aed6-65e32c0abcd7","route":"rag","language":"en"}\n\n`;
const tokenEvent = (text: string) => `event: token\ndata: ${JSON.stringify({ text })}\n\n`;
const done = `event: done\ndata: {"outcome":"answered","partial":false,"usage":{"prompt_tokens":900,"completion_tokens":120,"estimated":false},"latency_ms":{"first_token":1593,"total":1593}}\n\n`;
const SSE_HEADERS = { "content-type": "text/event-stream; charset=utf-8", "x-request-id": "req-1" };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A body that delivers its pieces with real pauses (a streaming server). */
function slowBody(pieces: string[], pauseMs: number): ReadableStream<Uint8Array> {
  let i = 0;
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (i >= pieces.length) return controller.close();
        if (i > 0) await sleep(pauseMs);
        controller.enqueue(enc.encode(pieces[i++]));
      },
    },
    { highWaterMark: 0 },
  );
}

interface Seen {
  url: string;
  init: RequestInit;
}

type MessageFn = () => Response;

function fakeFetch(origin: string, message: MessageFn, overrides: { login?: () => Response } = {}) {
  const seen: Seen[] = [];
  const fn = async (url: string | URL, init: RequestInit = {}): Promise<Response> => {
    const u = String(url);
    seen.push({ url: u, init });
    const p = new URL(u).pathname;
    if (p === "/api/v1/auth/login") return (overrides.login ?? (() => json(200, { access_token: TOKEN, token_type: "bearer" })))();
    if (p === "/api/v1/me/classes") return json(200, [{ id: "d64c4fcf-6a6b-4e8d-81ed-a9005d53fb73", name: "Class 10-A", subjects: [{ id: "a2213644-6662-4db9-8d0a-637096f300eb", name: "Maths" }] }]);
    if (p === "/api/v1/chat/conversations") return json(201, { id: CONV_ID });
    if (p === `/api/v1/chat/conversations/${CONV_ID}/messages`) return message();
    void origin;
    return json(404, { detail: { code: "not_found", message: "x" } });
  };
  return { fn: fn as unknown as typeof fetch, seen };
}

const incrementalMessage: MessageFn = () => {
  const pieces = [meta, ...Array.from({ length: 12 }, (_, i) => tokenEvent(i === 0 ? ANSWER_TEXT : ` w${i}`)), done];
  return new Response(slowBody(pieces, 60), { status: 200, headers: SSE_HEADERS });
};

/** Everything in one piece, delivered after a (fake) 1.5 s: what a buffering proxy does. */
function lumpMessage(clock: { t: number }): MessageFn {
  return () => {
    const wire = meta + Array.from({ length: 12 }, (_, i) => tokenEvent(i === 0 ? ANSWER_TEXT : ` w${i}`)).join("") + done;
    const enc = new TextEncoder();
    let sent = false;
    return new Response(
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (sent) return controller.close();
            sent = true;
            clock.t = 1500;
            controller.enqueue(enc.encode(wire));
          },
        },
        { highWaterMark: 0 },
      ),
      { status: 200, headers: SSE_HEADERS },
    );
  };
}

interface Run {
  code: number;
  out: string[];
  err: string[];
  seen: Seen[];
  confirmCalls: number;
  seenWhenConfirmed: number;
}

async function check(
  argv: string[],
  opts: { env?: Record<string, string | undefined>; message?: MessageFn; interactive?: boolean; typed?: string | null; login?: () => Response; clock?: { t: number }; realClock?: boolean } = {},
): Promise<Run> {
  const clock = opts.clock ?? { t: 0 };
  const server = fakeFetch(REMOTE, opts.message ?? incrementalMessage, { login: opts.login });
  const out: string[] = [];
  const err: string[] = [];
  let confirmCalls = 0;
  let seenWhenConfirmed = -1;
  const options: CheckRunOptions = {
    argv,
    env: opts.env ?? ENV,
    fetch: server.fn,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    now: opts.realClock === false ? () => clock.t : () => performance.now(),
    scheduler: { setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
    newRequestId: () => "0b6d3f0e-4a47-4e53-9d8f-6c4d7f2d9b11",
    repoRoot: fs.mkdtempSync(path.join(os.tmpdir(), "check-repo-")),
    tmpDir: fs.mkdtempSync(path.join(os.tmpdir(), "check-tmp-")),
    interactive: opts.interactive ?? true,
    confirm: async () => {
      confirmCalls += 1;
      seenWhenConfirmed = server.seen.length;
      return opts.typed === undefined ? HOST : opts.typed;
    },
  };
  const code = await runCheck(options);
  return { code, out, err, seen: server.seen, confirmCalls, seenWhenConfirmed };
}

const everything = (r: Run) => [...r.out, ...r.err].join("\n");
const REMOTE_ARGS = ["--base-url", REMOTE, "--allow-host", HOST, QUESTION];

test("a local run needs no confirmation, no --allow-host and works non-interactively; it reports the numbers and a verdict", async () => {
  const r = await check([QUESTION], { interactive: false });
  assert.equal(r.code, 0, everything(r));
  assert.equal(r.confirmCalls, 0);
  const text = everything(r);
  assert.match(text, /time to first event: \d+ ms/);
  assert.match(text, /time to first token: \d+ ms/);
  assert.match(text, /token events: 12/);
  assert.match(text, /longest gap: \d+ ms/);
  assert.match(text, /total time: \d+ ms/);
  assert.match(text, /verdict: streaming OK/);
  assert.ok(r.seen.every((s) => new URL(s.url).origin === "http://localhost:8000"));
});

test("a lump at the end gives BUFFERED and exit code 3", async () => {
  const clock = { t: 0 };
  const r = await check([QUESTION], { message: lumpMessage(clock), clock, realClock: false });
  assert.equal(r.code, 3, everything(r));
  assert.match(everything(r), /verdict: BUFFERED \(all events arrived together at the end\)/);
});

test("an answer with too few tokens is inconclusive with exit code 4", async () => {
  const clock = { t: 0 };
  const few: MessageFn = () => new Response(meta + tokenEvent("hi") + done, { status: 200, headers: SSE_HEADERS });
  const r = await check([QUESTION], { message: few, clock, realClock: false });
  assert.equal(r.code, 4, everything(r));
  assert.match(everything(r), /verdict: inconclusive/);
});

test("the question and the answer are never printed without --show-text; the question never, even with it", async () => {
  const r = await check([QUESTION]);
  const text = everything(r);
  assert.ok(!text.includes(QUESTION), "question");
  assert.ok(!text.includes("ANSWER-CANARY"), "answer text");
  const shown = await check(["--show-text", QUESTION]);
  assert.ok(everything(shown).includes("ANSWER-CANARY"), "answer text with --show-text");
  assert.ok(!everything(shown).includes(QUESTION), "question, even with --show-text");
});

test("neither the password nor the token is ever printed or put into a URL", async () => {
  for (const argv of [[QUESTION], ["--show-text", QUESTION], [...REMOTE_ARGS]]) {
    const r = await check(argv);
    const text = everything(r);
    assert.ok(!text.includes(PASSWORD) && !text.includes(TOKEN), argv.join(" ").slice(0, 30));
    for (const s of r.seen) assert.ok(!s.url.includes(PASSWORD) && !s.url.includes(TOKEN) && !s.url.includes("?"), s.url);
  }
});

// ── a target that is not on this machine ─────────────────────────────────────────────────────────────

test("a non-local target is refused without --allow-host, before any request or confirmation", async () => {
  const r = await check(["--base-url", REMOTE, QUESTION]);
  assert.equal(r.code, 2);
  assert.equal(r.seen.length, 0);
  assert.equal(r.confirmCalls, 0);
});

test("a non-local target is refused when --allow-host names another host, also a look-alike", async () => {
  for (const other of ["other.example.com", `${HOST}.evil.com`, `evil.${HOST}`, "example.com", "API.EXAMPLE.COM.", `${HOST}:8443`]) {
    const r = await check(["--base-url", REMOTE, "--allow-host", other, QUESTION]);
    assert.equal(r.code, 2, other);
    assert.equal(r.seen.length, 0, other);
    assert.equal(r.confirmCalls, 0, other);
  }
});

test("a non-local target is refused without https, also when --allow-host matches", async () => {
  const r = await check(["--base-url", `http://${HOST}`, "--allow-host", HOST, QUESTION]);
  assert.equal(r.code, 2);
  assert.equal(r.seen.length, 0);
  assert.equal(r.confirmCalls, 0);
});

test("a non-local target is refused with credentials, a path, a query or a fragment in the URL", async () => {
  for (const url of [`https://u:${PASSWORD}@${HOST}`, `https://u@${HOST}`, `${REMOTE}/api`, `${REMOTE}/?x=1`, `${REMOTE}/#x`]) {
    const r = await check(["--base-url", url, "--allow-host", HOST, QUESTION]);
    assert.equal(r.code, 2, url);
    assert.equal(r.seen.length, 0, url);
    assert.ok(!everything(r).includes(PASSWORD), url);
  }
});

test("a non-local target is refused when the run is not interactive", async () => {
  const r = await check(REMOTE_ARGS, { interactive: false });
  assert.equal(r.code, 2);
  assert.equal(r.seen.length, 0);
  assert.equal(r.confirmCalls, 0);
  assert.match(everything(r), /interactive/);
});

test("a non-local target is refused when a proxy variable is set (before the confirmation)", async () => {
  for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "ALL_PROXY", "NODE_USE_ENV_PROXY"]) {
    const r = await check(REMOTE_ARGS, { env: { ...ENV, [name]: "http://proxy.local:3128" } });
    assert.equal(r.code, 2, name);
    assert.equal(r.seen.length, 0, name);
    assert.equal(r.confirmCalls, 0, name);
    assert.ok(everything(r).includes(name));
    assert.ok(!everything(r).includes("proxy.local"), "the value of the variable is not printed");
  }
});

test("a non-local target is refused when the password is missing (before the confirmation)", async () => {
  const r = await check(REMOTE_ARGS, { env: { CHAT_E2E_EMAIL: "a@b.c", CHAT_E2E_TENANT: "acme" } });
  assert.equal(r.code, 2);
  assert.equal(r.confirmCalls, 0);
  assert.equal(r.seen.length, 0);
  assert.match(everything(r), /CHAT_E2E_PASSWORD/);
});

test("a non-local target needs the host name typed: a wrong, empty or missing answer stops the run before any request", async () => {
  for (const typed of ["wrong.example.com", "", "y", "yes", "API.EXAMPLE.COM ", `${HOST}.`, null]) {
    const r = await check(REMOTE_ARGS, { typed });
    assert.equal(r.code, 2, String(typed));
    assert.equal(r.seen.length, 0, String(typed));
    assert.equal(r.confirmCalls, 1, String(typed));
  }
});

test("a non-local target: one line names the host before anything is sent, then the run goes on with the typed host", async () => {
  const r = await check(REMOTE_ARGS);
  assert.equal(r.confirmCalls, 1);
  assert.equal(r.seenWhenConfirmed, 0, "nothing was sent before the confirmation");
  assert.ok(r.out.some((l) => l.includes(HOST) && /password/i.test(l)), "a line names the host and says the password goes there");
  assert.equal(r.code, 0, everything(r));
});

test("a non-local run sends every request, and the password, only to that exact host, never in a URL, never followed", async () => {
  const r = await check(REMOTE_ARGS);
  assert.ok(r.seen.length >= 4);
  for (const s of r.seen) {
    assert.equal(new URL(s.url).origin, REMOTE, s.url);
    assert.equal(s.init.redirect, "manual", `redirect mode of ${s.url}`);
    assert.ok(!s.url.includes(PASSWORD));
  }
  const withPassword = r.seen.filter((s) => String(s.init.body ?? "").includes(PASSWORD) || JSON.stringify(s.init.headers ?? {}).includes(PASSWORD));
  assert.equal(withPassword.length, 1, "only the login carries the password");
  assert.equal(new URL(withPassword[0].url).pathname, "/api/v1/auth/login");
});

test("a redirect is not followed: the 3xx answer ends the run and nothing is sent to the new address", async () => {
  const r = await check(REMOTE_ARGS, { login: () => new Response(null, { status: 302, headers: { location: "https://evil.example.net/steal" } }) });
  assert.equal(r.code, 1);
  assert.equal(r.seen.length, 1);
  assert.ok(r.seen.every((s) => s.init.redirect === "manual"));
  assert.ok(!everything(r).includes("evil.example.net"));
});

test("a non-local run prints no password, no token, no question and no answer text", async () => {
  const r = await check(REMOTE_ARGS);
  const text = everything(r);
  for (const secret of [PASSWORD, TOKEN, QUESTION, "ANSWER-CANARY"]) assert.ok(!text.includes(secret), secret);
});

test("terminal control characters in the host line are impossible: the host is validated before it is printed", async () => {
  const r = await check(["--base-url", `https://${HOST}`, "--allow-host", `${HOST}\u001b[2J`, QUESTION]);
  assert.equal(r.code, 2);
  assert.ok(!everything(r).includes("\u001b"));
});

// ── the real script, as the owner starts it ──────────────────────────────────────────────────────────

function runScript(args: string[], env: Record<string, string | undefined>) {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^CHAT_E2E_|PROXY|^NODE_USE_ENV_PROXY$/i.test(k)) clean[k] = v;
  }
  for (const [k, v] of Object.entries(env)) if (v !== undefined) clean[k] = v;
  return spawnSync(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "scripts/sse_check.ts", ...args], {
    cwd: frontendDir,
    env: clean,
    encoding: "utf-8",
    timeout: 20_000,
    input: "",
  });
}

test("the script: refuses a missing environment, a non-local URL without --allow-host, and a password option, with exit code 2", () => {
  const missing = runScript(["q?"], {});
  assert.equal(missing.status, 2, missing.stderr);
  const remote = runScript(["--base-url", "https://check.invalid", "q?"], ENV);
  assert.equal(remote.status, 2, remote.stderr);
  const pw = runScript(["--password", "hunter2", "q?"], ENV);
  assert.equal(pw.status, 2, pw.stderr);
  assert.ok(!(pw.stderr + pw.stdout).includes("hunter2"));
});

test("the script: a non-local target is refused when not interactive (no terminal), with the password still unprinted", () => {
  const r = runScript(["--base-url", "https://check.invalid", "--allow-host", "check.invalid", "q?"], ENV);
  assert.equal(r.status, 2, r.stderr + r.stdout);
  assert.match(r.stderr, /interactive/);
  assert.ok(!(r.stderr + r.stdout).includes(PASSWORD));
});

test("the script: http, a different --allow-host and a proxy variable are each refused for a non-local target", () => {
  assert.equal(runScript(["--base-url", "http://check.invalid", "--allow-host", "check.invalid", "q?"], ENV).status, 2);
  assert.equal(runScript(["--base-url", "https://check.invalid", "--allow-host", "other.invalid", "q?"], ENV).status, 2);
  const proxied = runScript(["--base-url", "https://check.invalid", "--allow-host", "check.invalid", "q?"], { ...ENV, HTTPS_PROXY: "http://proxy.invalid:1" });
  assert.equal(proxied.status, 2);
  assert.ok(!(proxied.stderr + proxied.stdout).includes("proxy.invalid"));
});

test("the script reports a local API that is not there without printing the password", () => {
  const r = runScript(["--base-url", "http://127.0.0.1:9", "q?"], ENV);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.ok(!(r.stdout + r.stderr).includes(PASSWORD));
});

// ── source discipline ────────────────────────────────────────────────────────────────────────────────

test("the check sources print only through the scrubbing printer, reuse the probe's rules, and add none of their own", () => {
  const lib = fs.readFileSync(path.join(frontendDir, "scripts", "sse_check_lib.ts"), "utf-8");
  const main = fs.readFileSync(path.join(frontendDir, "scripts", "sse_check.ts"), "utf-8");
  for (const [file, text] of [
    ["sse_check_lib.ts", lib],
    ["sse_check.ts", main],
  ]) {
    assert.ok(!/\bconsole\b/.test(text), `${file}: console`);
    assert.ok(!/localStorage|sessionStorage|innerHTML/.test(text), `${file}: browser storage or HTML`);
    assert.ok(!/["']--?password["']|\bpassword:\s*\{/.test(text), `${file}: a password option`);
    assert.ok(!/process\.argv.*pass/i.test(text), `${file}: reads a password from argv`);
  }
  assert.ok(!/process\.(stdout|stderr)\.write/.test(lib), "the lib never writes to the terminal itself");
  assert.ok(/process\.stdout\.write/.test(main) && /process\.stderr\.write/.test(main), "the main file is the one place that writes");
  // Reuse, not a copy: the URL rules, the proxy rule, the login and the printer live in stream_probe_lib.
  assert.match(lib, /from\s+["']\.\/stream_probe_lib\.ts["']/);
  for (const name of ["runProbe", "checkBaseUrl", "proxyVariablesSet", "readCredentials", "makePrinter"]) assert.ok(lib.includes(name), `uses ${name}`);
  assert.ok(!/new\s+URL\b/.test(lib), "no URL parsing of its own");
  assert.ok(!/PROXY|redirect:|LOCAL_HOSTS\s*=|CHAT_E2E_PASSWORD/.test(lib), "no copy of the probe's rules or of the password variable");
  assert.ok(!/process\.env\b/.test(lib), "the environment comes in as an argument");
});

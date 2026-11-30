import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  PROBE_OPTION_NAMES,
  checkBaseUrl,
  makePrinter,
  parseProbeArgs,
  proxyVariablesSet,
  readCredentials,
  runProbe,
  sanitizeForTerminal,
  type ProbeRunOptions,
} from "../stream_probe_lib.ts";
import { createSseParser } from "../../src/features/chat/sse/parseSse.ts";

// Tests of the development-only stream probe (scripts/stream_probe.ts). The network part is run by the owner;
// here the server is a fake fetch. Every refusal must happen before any request, and no secret may be printed.

const here = import.meta.dirname ?? ".";
const frontendDir = path.resolve(here, "../..");
const TOKEN = "CANARY.access.token-7f3a9c";
const PASSWORD = "CANARY-password-Zq81!";
const SECRET_IN_URL = "CANARY-url-secret";
const CONV_ID = "6f84fb23-8299-4628-a686-20fbb42514cd";
const CLASS_ID = "d64c4fcf-6a6b-4e8d-81ed-a9005d53fb73";
const SUBJECT_ID = "a2213644-6662-4db9-8d0a-637096f300eb";
const ENV = { CHAT_E2E_EMAIL: "student@acme.edu", CHAT_E2E_TENANT: "acme", CHAT_E2E_PASSWORD: PASSWORD };
const ANSWER_TEXT = "A prop is an input [S1] and state is local [S2].";
const WIRE =
  `event: meta\ndata: {"message_id":"68d57458-1a36-4854-a971-6e3b805168b9","user_message_id":"f764aa9f-7526-400c-aed6-65e32c0abcd7","route":"rag","language":"en"}\n\n` +
  `event: token\ndata: {"text":"A prop is an input"}\n\n` +
  `: ping\n\n` +
  `event: token\ndata: {"text":" [S1] and state is local [S2]."}\n\n` +
  `event: citations\ndata: {"items":[{"label":"S1","document_title":"Intro to React","location_kind":"page","page_start":3,"page_end":3,"heading_path":"Components > Props","snippet":"SNIPPET-TEXT"}]}\n\n` +
  `event: done\ndata: {"outcome":"answered","partial":false,"usage":{"prompt_tokens":900,"completion_tokens":120,"estimated":false},"latency_ms":{"first_token":1593,"total":1593}}\n\n`;

interface Seen {
  url: string;
  init: RequestInit;
}

function json(status: number, data: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
}

interface Server {
  login?: () => Response;
  classes?: () => Response;
  create?: () => Response;
  message?: () => Response;
}

function fakeServer(server: Server = {}) {
  const seen: Seen[] = [];
  const fn = async (url: string | URL, init: RequestInit = {}): Promise<Response> => {
    const u = String(url);
    seen.push({ url: u, init });
    const p = new URL(u).pathname;
    if (p === "/api/v1/auth/login") return (server.login ?? (() => json(200, { access_token: TOKEN, token_type: "bearer" })))();
    if (p === "/api/v1/me/classes") {
      return (server.classes ?? (() => json(200, [{ id: CLASS_ID, name: "Class 10-A", subjects: [{ id: SUBJECT_ID, name: "Mathematics" }] }])))();
    }
    if (p === "/api/v1/chat/conversations") return (server.create ?? (() => json(201, { id: CONV_ID })))();
    if (p === `/api/v1/chat/conversations/${CONV_ID}/messages`) {
      return (server.message ?? (() => new Response(WIRE, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "x-request-id": "req-1" } })))();
    }
    return json(404, { detail: { code: "not_found", message: "x" } });
  };
  return { fn: fn as unknown as typeof fetch, seen };
}

interface Run {
  code: number;
  out: string[];
  err: string[];
  seen: Seen[];
  tmp: string;
  repo: string;
}

async function probe(argv: string[], opts: { env?: Record<string, string | undefined>; server?: Server; repoRoot?: string } = {}): Promise<Run> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "probe-tmp-"));
  const repo = opts.repoRoot ?? fs.mkdtempSync(path.join(os.tmpdir(), "probe-repo-"));
  const out: string[] = [];
  const err: string[] = [];
  const server = fakeServer(opts.server);
  let t = 0;
  const options: ProbeRunOptions = {
    argv,
    env: opts.env ?? ENV,
    fetch: server.fn,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    now: () => (t += 10),
    scheduler: { setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
    newRequestId: () => "0b6d3f0e-4a47-4e53-9d8f-6c4d7f2d9b11",
    repoRoot: repo,
    tmpDir: tmp,
  };
  const code = await runProbe(options);
  return { code, out, err, seen: server.seen, tmp, repo };
}

const all = (r: Run): string => [...r.out, ...r.err].join("\n");

// ── guards: the URL ──────────────────────────────────────────────────────────────────────────────────

test("a local URL is accepted and reduced to its origin", () => {
  for (const url of ["http://localhost:8000", "http://127.0.0.1:8000", "http://[::1]:8000", "https://localhost:8443", "http://localhost:8000/"]) {
    const r = checkBaseUrl(url);
    assert.equal(r.ok, true, url);
  }
  const r = checkBaseUrl("http://localhost:8000/");
  assert.ok(r.ok && r.origin === "http://localhost:8000");
});

test("a URL that is not this machine is refused", () => {
  const bad = [
    "http://example.com",
    "http://localhost.evil.com",
    "http://127.0.0.1.nip.io:8000",
    "http://evil.com/localhost",
    "http://[::2]:8000",
    "http://0.0.0.0:8000",
    "http://192.168.1.5:8000",
    "http://127.0.0.2:8000",
    "http://foo.localhost:8000",
    "ftp://localhost",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "localhost:8000",
    "//localhost:8000",
    "",
    "not a url",
  ];
  for (const url of bad) assert.equal(checkBaseUrl(url).ok, false, url);
});

test("a URL with credentials, a path, a query or a fragment is refused, and the reason never repeats the URL", () => {
  const bad = [
    `http://user:${SECRET_IN_URL}@localhost:8000`,
    `http://${SECRET_IN_URL}@localhost:8000`,
    `http://localhost@evil.com`,
    "http://localhost:8000/api/v1",
    `http://localhost:8000?token=${SECRET_IN_URL}`,
    `http://localhost:8000/#${SECRET_IN_URL}`,
  ];
  for (const url of bad) {
    const r = checkBaseUrl(url);
    assert.equal(r.ok, false, url);
    if (!r.ok) assert.ok(!r.reason.includes(SECRET_IN_URL) && !r.reason.includes("evil"), r.reason);
  }
});

// ── guards: arguments ────────────────────────────────────────────────────────────────────────────────

test("the probe has exactly the documented options and none of them takes a secret", () => {
  assert.deepEqual([...PROBE_OPTION_NAMES].sort(), ["base-url", "class", "label", "save", "save-dir", "show-text", "subject"]);
  for (const name of PROBE_OPTION_NAMES) assert.ok(!/pass|token|secret|key|email|tenant|auth|cred/i.test(name), name);
});

test("there is no password option, in any spelling, and the value is never echoed", () => {
  for (const argv of [["--password", "hunter2", "q"], ["--password=hunter2", "q"], ["-p", "hunter2", "q"], ["--pass", "hunter2", "q"], ["--email", "a@b.c", "q"], ["--tenant", "acme", "q"], ["--token", "hunter2", "q"]]) {
    const r = parseProbeArgs(argv);
    assert.equal(r.ok, false, argv.join(" "));
    if (!r.ok) assert.ok(!r.reason.includes("hunter2"), r.reason);
  }
});

test("exactly one question is needed", () => {
  assert.equal(parseProbeArgs([]).ok, false);
  assert.equal(parseProbeArgs(["one", "two"]).ok, false);
  assert.equal(parseProbeArgs([""]).ok, false);
  const r = parseProbeArgs(["When is my next lecture?"]);
  assert.ok(r.ok && r.args.question === "When is my next lecture?" && r.args.baseUrl === "http://localhost:8000");
});

test("labels are plain words (they become a file name)", () => {
  for (const label of ["../x", "a/b", "a\\b", "", "-x", "x".repeat(41), "a b", "con:", "x.sse"]) assert.equal(parseProbeArgs(["--label", label, "q"]).ok, false, label);
  for (const label of ["answered", "fallback", "refusal", "not_found-2"]) assert.equal(parseProbeArgs(["--label", label, "q"]).ok, true, label);
});

test("credentials come from the environment only; a missing one is named, never its value", () => {
  assert.deepEqual(readCredentials(ENV), { ok: true, creds: { email: "student@acme.edu", tenant: "acme", password: PASSWORD } });
  for (const name of ["CHAT_E2E_EMAIL", "CHAT_E2E_TENANT", "CHAT_E2E_PASSWORD"]) {
    const env: Record<string, string | undefined> = { ...ENV, [name]: undefined };
    const r = readCredentials(env);
    assert.ok(!r.ok && r.missing.length === 1 && r.missing[0] === name);
    assert.equal(readCredentials({ ...ENV, [name]: "" }).ok, false);
  }
});

test("a proxy variable is detected by name (the value is not looked at)", () => {
  assert.deepEqual(proxyVariablesSet({}), []);
  assert.deepEqual(proxyVariablesSet({ HTTP_PROXY: "http://x", https_proxy: "y", NO_PROXY: "localhost" }).sort(), ["HTTP_PROXY", "https_proxy"]);
  assert.deepEqual(proxyVariablesSet({ NODE_USE_ENV_PROXY: "1" }), ["NODE_USE_ENV_PROXY"]);
  assert.deepEqual(proxyVariablesSet({ HTTP_PROXY: "" }), [], "an empty variable is not a proxy");
});

// ── refusals happen before any network call ──────────────────────────────────────────────────────────

test("every refusal exits 2 before any request and prints no secret", async () => {
  const cases: Array<{ name: string; argv: string[]; env?: Record<string, string | undefined> }> = [
    { name: "non-local URL", argv: ["--base-url", "http://example.com", "q?"] },
    { name: "credentials in URL", argv: ["--base-url", `http://u:${SECRET_IN_URL}@localhost:8000`, "q?"] },
    { name: "password option", argv: ["--password", PASSWORD, "q?"] },
    { name: "missing email", argv: ["q?"], env: { ...ENV, CHAT_E2E_EMAIL: undefined } },
    { name: "missing tenant", argv: ["q?"], env: { ...ENV, CHAT_E2E_TENANT: undefined } },
    { name: "missing password", argv: ["q?"], env: { ...ENV, CHAT_E2E_PASSWORD: undefined } },
    { name: "proxy variable", argv: ["q?"], env: { ...ENV, HTTPS_PROXY: `http://proxy:${SECRET_IN_URL}@proxy:3128` } },
    { name: "no question", argv: [] },
    { name: "bad label", argv: ["--label", "../etc", "q?"] },
  ];
  for (const c of cases) {
    const r = await probe(c.argv, { env: c.env });
    assert.equal(r.code, 2, c.name);
    assert.equal(r.seen.length, 0, `${c.name}: no request may be made`);
    assert.ok(r.err.length > 0, c.name);
    for (const secret of [PASSWORD, SECRET_IN_URL, TOKEN]) assert.ok(!all(r).includes(secret), `${c.name}: ${secret}`);
  }
});

test("saving into the repository is refused before any request; the default is the OS temp directory", async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "probe-repo-"));
  fs.mkdirSync(path.join(repo, "docs"));
  for (const dir of [repo, path.join(repo, "docs"), path.join(repo, "docs", "..", "new")]) {
    const r = await probe(["--save-dir", dir, "--label", "answered", "q?"], { repoRoot: repo });
    assert.equal(r.code, 2, dir);
    assert.equal(r.seen.length, 0);
    assert.ok(!fs.existsSync(path.join(dir, "answered.sse.txt")));
  }
});

// ── a full run against the fake server ───────────────────────────────────────────────────────────────

test("a run logs in, picks class and subject, starts one conversation, streams, and prints names and timings but no text", async () => {
  const r = await probe(["When is my next lecture?"]);
  assert.equal(r.code, 0, all(r));
  const text = all(r);
  for (const word of ["meta", "token", "citations", "done", "finished", "answered"]) assert.ok(text.includes(word), word);
  assert.ok(!text.includes("A prop is an input"), "answer text only with --show-text");
  assert.ok(!text.includes("SNIPPET-TEXT"));
  assert.ok(!text.includes("When is my next lecture"), "the question is not echoed");
  assert.ok(/\+\s*\d+\s*ms/.test(text) || /\d+\s*ms/.test(text), "timings are printed");
  assert.deepEqual(
    r.seen.map((s) => `${s.init.method ?? "GET"} ${new URL(s.url).pathname}`),
    ["POST /api/v1/auth/login", "GET /api/v1/me/classes", "POST /api/v1/chat/conversations", `POST /api/v1/chat/conversations/${CONV_ID}/messages`],
  );
});

test("every request stays on the local origin, follows no redirect, and carries no credentials in the URL", async () => {
  const r = await probe(["q?"]);
  for (const s of r.seen) {
    const u = new URL(s.url);
    assert.equal(u.origin, "http://localhost:8000");
    assert.equal(u.username, "");
    assert.equal(u.password, "");
    assert.equal(u.search, "");
    assert.equal(s.init.redirect, "manual", s.url);
  }
});

test("the login sends the password in the body only; later calls send the Bearer token; the stream call omits cookies", async () => {
  const r = await probe(["q?"]);
  const login = r.seen[0];
  assert.deepEqual(JSON.parse(String(login.init.body)), { email: "student@acme.edu", password: PASSWORD, tenant_slug: "acme" });
  assert.ok(!login.url.includes(PASSWORD));
  for (const s of r.seen.slice(1)) {
    const h = new Headers(s.init.headers as Record<string, string>);
    assert.equal(h.get("authorization"), `Bearer ${TOKEN}`);
    assert.ok(!s.url.includes(TOKEN));
  }
  const stream = r.seen[3];
  assert.equal(stream.init.credentials, "omit");
  assert.equal(new Headers(stream.init.headers as Record<string, string>).get("accept"), "text/event-stream");
  assert.equal(new Headers(stream.init.headers as Record<string, string>).get("x-tenant-slug"), "acme");
});

test("no token and no password is ever printed, with or without --show-text, on success and on failure", async () => {
  const runs = [
    await probe(["q?"]),
    await probe(["--show-text", "q?"]),
    await probe(["q?"], { server: { message: () => json(429, { detail: { code: "chat_rate_limit_exceeded", message: TOKEN, retry_after_seconds: 5 } }) } }),
    await probe(["q?"], { server: { login: () => json(401, { detail: { code: "invalid_credentials", message: PASSWORD + TOKEN } }) } }),
    await probe(["q?"], { server: { message: () => new Response(`<html>${TOKEN}${PASSWORD}</html>`, { status: 502 }) } }),
  ];
  for (const r of runs) {
    for (const secret of [TOKEN, PASSWORD]) assert.ok(!all(r).includes(secret), secret);
  }
});

test("--show-text prints the final answer (after replace handling) and no snippet", async () => {
  const r = await probe(["--show-text", "q?"]);
  assert.ok(all(r).includes(ANSWER_TEXT));
  assert.ok(!all(r).includes("SNIPPET-TEXT"));
});

test("terminal control characters in answer text are removed before printing", async () => {
  const evil = "ok\u001b[31mRED\u001b]0;title\u0007‮txt";
  const wire = `event: meta\ndata: {"message_id":"a","user_message_id":"b","route":"rag","language":"en"}\n\n` +
    `event: token\ndata: ${JSON.stringify({ text: evil })}\n\n` +
    `event: done\ndata: {"outcome":"answered","partial":false,"usage":{"prompt_tokens":1,"completion_tokens":1,"estimated":false},"latency_ms":{"first_token":1,"total":1}}\n\n`;
  const r = await probe(["--show-text", "q?"], { server: { message: () => new Response(wire, { status: 200, headers: { "content-type": "text/event-stream" } }) } });
  const text = all(r);
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f‪-‮]/.test(text), "no control or bidi character");
  assert.ok(text.includes("RED"));
});

test("a non-200 login stops the run with the status and a safe code only", async () => {
  const r = await probe(["q?"], { server: { login: () => json(401, { detail: { code: "invalid_credentials", message: "secret text " + TOKEN } }) } });
  assert.equal(r.code, 1);
  assert.equal(r.seen.length, 1, "nothing else is asked after a failed login");
  assert.ok(all(r).includes("401"));
  assert.ok(all(r).includes("invalid_credentials"));
  assert.ok(!all(r).includes("secret text"));
});

test("a redirect is not followed: the 3xx answer is reported", async () => {
  const r = await probe(["q?"], { server: { login: () => new Response(null, { status: 302, headers: { location: "http://evil.example/steal" } }) } });
  assert.equal(r.code, 1);
  assert.equal(r.seen.length, 1);
  assert.ok(all(r).includes("302"));
  assert.ok(!all(r).includes("evil.example"));
});

test("a 429 on the message route is printed with its code and wait, and the exit code is 1", async () => {
  const r = await probe(["q?"], { server: { message: () => json(429, { detail: { code: "chat_rate_limit_exceeded", message: "x", retry_after_seconds: 50 } }) } });
  assert.equal(r.code, 1);
  assert.ok(all(r).includes("http_error"));
  assert.ok(all(r).includes("chat_rate_limit_exceeded"));
  assert.ok(all(r).includes("50"));
});

test("--class and --subject choose the pair; no match stops the run", async () => {
  const two = {
    classes: () =>
      json(200, [
        { id: CLASS_ID, name: "Class 10-A", subjects: [{ id: SUBJECT_ID, name: "Mathematics" }, { id: "b2213644-6662-4db9-8d0a-637096f300eb", name: "Science" }] },
      ]),
  };
  const r = await probe(["--subject", "sci", "q?"], { server: two });
  assert.equal(r.code, 0, all(r));
  assert.deepEqual(JSON.parse(String(r.seen[2].init.body)), { class_id: CLASS_ID, subject_id: "b2213644-6662-4db9-8d0a-637096f300eb" });
  const none = await probe(["--class", "zzz", "q?"], { server: two });
  assert.equal(none.code, 1);
  assert.equal(none.seen.length, 2, "no conversation is created");
});

test("--save writes the raw wire text to <label>.sse.txt in the OS temp directory, after a SAMPLE DATA ONLY comment line", async () => {
  const r = await probe(["--save", "--label", "answered", "q?"]);
  assert.equal(r.code, 0, all(r));
  const file = path.join(r.tmp, "answered.sse.txt");
  const text = fs.readFileSync(file, "utf-8");
  assert.equal(text.split("\n")[0], ": SAMPLE DATA ONLY");
  assert.equal(text, ": SAMPLE DATA ONLY\n" + WIRE);
  assert.ok(all(r).includes("answered.sse.txt"));
  // The file replays through the same parser as the live stream.
  const parser = createSseParser();
  const items = parser.push(new TextEncoder().encode(text));
  assert.deepEqual(items.map((i) => (i.kind === "event" ? i.name : i.code)), ["meta", "token", "token", "citations", "done"]);
  for (const secret of [TOKEN, PASSWORD]) assert.ok(!text.includes(secret));
});

test("--save-dir writes into that directory (outside the repo) and the default label is 'stream'", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-out-"));
  const r = await probe(["--save-dir", dir, "q?"]);
  assert.equal(r.code, 0, all(r));
  assert.ok(fs.existsSync(path.join(dir, "stream.sse.txt")));
});

test("an existing file is never overwritten", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-out-"));
  fs.writeFileSync(path.join(dir, "answered.sse.txt"), "KEEP");
  const r = await probe(["--save-dir", dir, "--label", "answered", "q?"]);
  assert.equal(fs.readFileSync(path.join(dir, "answered.sse.txt"), "utf-8"), "KEEP");
  assert.notEqual(r.code, 0);
});

test("without --save nothing is written", async () => {
  const r = await probe(["q?"]);
  assert.deepEqual(fs.readdirSync(r.tmp), []);
});

test("an error response is never saved as a stream", async () => {
  const r = await probe(["--save", "--label", "bad", "q?"], { server: { message: () => json(429, { detail: { code: "chat_busy", message: "x", retry_after_seconds: 3 } }) } });
  assert.equal(r.code, 1);
  assert.deepEqual(fs.readdirSync(r.tmp), []);
});

// ── the printer and the sanitiser ────────────────────────────────────────────────────────────────────

test("the printer scrubs every secret from a line, even one that a bug would let through", () => {
  const lines: string[] = [];
  const print = makePrinter((l) => lines.push(l), [TOKEN, PASSWORD, ""]);
  print(`oops ${TOKEN} and ${PASSWORD} and ${TOKEN}`);
  assert.equal(lines.length, 1);
  assert.ok(!lines[0].includes(TOKEN) && !lines[0].includes(PASSWORD));
  assert.ok(lines[0].includes("[hidden]"));
});

test("sanitizeForTerminal keeps text and line breaks and drops control, escape and bidi characters", () => {
  assert.equal(sanitizeForTerminal("a\u001b[2Jb\nc\u0007‮d​e"), "a[2Jb\ncde");
  assert.equal(sanitizeForTerminal("मराठी"), "मराठी");
});

// ── the real script, as the owner starts it ──────────────────────────────────────────────────────────

function runScript(args: string[], env: Record<string, string | undefined>) {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^CHAT_E2E_|PROXY|^NODE_USE_ENV_PROXY$/i.test(k)) clean[k] = v;
  }
  for (const [k, v] of Object.entries(env)) if (v !== undefined) clean[k] = v;
  return spawnSync(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "scripts/stream_probe.ts", ...args], {
    cwd: frontendDir,
    env: clean,
    encoding: "utf-8",
    timeout: 20_000,
  });
}

test("the script refuses a missing environment, a non-local URL and a password option, with exit code 2 and no network", () => {
  const missing = runScript(["q?"], {});
  assert.equal(missing.status, 2, missing.stderr);
  for (const name of ["CHAT_E2E_EMAIL", "CHAT_E2E_TENANT", "CHAT_E2E_PASSWORD"]) assert.ok(missing.stderr.includes(name), name);

  const remote = runScript(["--base-url", "http://example.com", "q?"], ENV);
  assert.equal(remote.status, 2, remote.stderr);

  const pw = runScript(["--password", "hunter2", "q?"], ENV);
  assert.equal(pw.status, 2, pw.stderr);
  assert.ok(!pw.stderr.includes("hunter2") && !pw.stdout.includes("hunter2"));

  const creds = runScript(["--base-url", `http://u:${SECRET_IN_URL}@localhost:8000`, "q?"], ENV);
  assert.equal(creds.status, 2, creds.stderr);
  assert.ok(!creds.stderr.includes(SECRET_IN_URL));
});

test("the script reports an API that is not there without printing the password", () => {
  const r = runScript(["--base-url", "http://127.0.0.1:9", "q?"], ENV);
  assert.equal(r.status, 1, r.stderr + r.stdout);
  assert.ok(!(r.stdout + r.stderr).includes(PASSWORD));
});

// ── source discipline of the probe ───────────────────────────────────────────────────────────────────

test("the probe sources print only through the scrubbing printer, have no console, no storage and no password option", () => {
  for (const file of ["stream_probe.ts", "stream_probe_lib.ts"]) {
    const text = fs.readFileSync(path.join(frontendDir, "scripts", file), "utf-8");
    assert.ok(!/\bconsole\b/.test(text), `${file}: console`);
    assert.ok(!/process\.(stdout|stderr)\.write/.test(file === "stream_probe_lib.ts" ? text : ""), `${file}: raw write in the lib`);
    assert.ok(!/localStorage|sessionStorage|innerHTML/.test(text), `${file}: browser storage or HTML`);
    assert.ok(!/["']--?password["']|\bpassword:\s*\{/.test(text), `${file}: a password option`);
    assert.ok(!/process\.argv.*pass/i.test(text), `${file}: reads a password from argv`);
  }
  const main = fs.readFileSync(path.join(frontendDir, "scripts", "stream_probe.ts"), "utf-8");
  assert.ok(/process\.stdout\.write/.test(main) && /process\.stderr\.write/.test(main), "the main file is the one place that writes");
  assert.ok(!/process\.env\b[^;\n]*(print|write|out\()/.test(main));
});

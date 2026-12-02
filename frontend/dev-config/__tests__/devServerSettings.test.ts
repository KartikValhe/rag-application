import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_ALLOWED_HOSTS,
  DEFAULT_PROXY_TARGET,
  ENV_ALLOWED_HOSTS,
  ENV_PROXY_TARGET,
  STREAM_PROXY_TIMEOUT_MS,
  buildDevServerSettings,
  checkProxyTarget,
  isEventStream,
  parseAllowedHosts,
  validateHostEntry,
} from "../devServerSettings.ts";

// Pure tests of the dev-server settings (step 6b-11). No Vite, no network, no import.meta.env.

// ── allowed hosts ────────────────────────────────────────────────────────────────────────────────────

const VALID_HOSTS: Array<[string, string]> = [
  ["acme.192.168.1.23.nip.io", "acme.192.168.1.23.nip.io"],
  [".nip.io", ".nip.io"],
  [".example.co.uk", ".example.co.uk"],
  ["mypc", "mypc"],
  ["192.168.1.23", "192.168.1.23"],
  ["a-b.c-d.example.com", "a-b.c-d.example.com"],
  ["ACME.Nip.IO", "acme.nip.io"],
  ["  acme.nip.io  ", "acme.nip.io"],
  ["x".repeat(63) + ".nip.io", "x".repeat(63) + ".nip.io"],
];

const INVALID_HOSTS: Array<[string, string]> = [
  ["scheme", "http://acme.nip.io"],
  ["https scheme", "https://acme.nip.io"],
  ["port", "acme.nip.io:5173"],
  ["only a port", ":5173"],
  ["wildcard star", "*"],
  ["wildcard prefix", "*.nip.io"],
  ["wildcard in the middle", "acme.*.nip.io"],
  ["wildcard suffix", "acme.*"],
  ["two leading dots", "..nip.io"],
  ["only a dot", "."],
  ["trailing dot", "acme.nip.io."],
  ["empty label", "acme..nip.io"],
  ["a leading dot on a single label (would allow a whole top level)", ".com"],
  ["a leading dot on a single label, localhost", ".localhost"],
  ["space inside", "acme .nip.io"],
  ["tab inside", "acme\t.nip.io"],
  ["path", "acme.nip.io/x"],
  ["query", "acme.nip.io?x=1"],
  ["user info", "user@acme.nip.io"],
  ["underscore", "ac_me.nip.io"],
  ["label starts with a hyphen", "-acme.nip.io"],
  ["label ends with a hyphen", "acme-.nip.io"],
  ["label of 64 characters", "x".repeat(64) + ".nip.io"],
  ["a name of 254 characters", ("a".repeat(50) + ".").repeat(5) + "com"],
  ["very long", "a".repeat(5000)],
  ["unicode", "acéme.nip.io"],
  ["a right-to-left override", "acme‮.nip.io"],
  ["a null character", "acme\u0000.nip.io"],
  ["a newline", "acme\n.nip.io"],
  ["IPv6", "[::1]"],
  ["a script", "<script>alert(1)</script>"],
  ["a shell string", "$(rm -rf /)"],
  ["empty", ""],
  ["only spaces", "   "],
];

test("valid host entries are accepted and normalised (lower case, trimmed)", () => {
  for (const [input, expected] of VALID_HOSTS) assert.equal(validateHostEntry(input), expected, input.slice(0, 40));
});

for (const [why, input] of INVALID_HOSTS) {
  test(`host entry refused: ${why}`, () => {
    assert.equal(validateHostEntry(input), null);
  });
}

test("hostile and odd values never throw", () => {
  const hostile: unknown[] = ["\u0000", "%00", "a".repeat(100_000), "\u{1F600}", "__proto__", "constructor", "toString", "../../etc/passwd", "a,b,c", "\\\\server\\share", undefined, null, 5];
  for (const value of hostile) {
    assert.doesNotThrow(() => validateHostEntry(value as string));
    assert.doesNotThrow(() => parseAllowedHosts(value as string));
  }
});

test("a list: valid entries are kept in order, duplicates and the default are not repeated, empty entries are skipped without a message", () => {
  const r = parseAllowedHosts("acme.nip.io, ,,.nip.io,acme.nip.io, ACME.nip.io ");
  assert.deepEqual(r.hosts, ["acme.nip.io", ".nip.io"]);
  assert.equal(r.message, null);
});

test("a list: invalid entries are dropped and ONE message names only the entry numbers", () => {
  const secret = "SECRET-HOST-TEXT";
  const r = parseAllowedHosts(`acme.nip.io,http://${secret}.com,.nip.io,${secret}:99,*.${secret}`);
  assert.deepEqual(r.hosts, ["acme.nip.io", ".nip.io"]);
  assert.ok(r.message !== null);
  assert.ok(!r.message.includes(secret), "the message must not repeat any entry text");
  assert.ok(!r.message.includes("http"));
  assert.match(r.message, /\b2\b/);
  assert.match(r.message, /\b4\b/);
  assert.match(r.message, /\b5\b/);
  assert.ok(!/\b[13]\b/.test(r.message), "valid entries are not named");
  assert.ok(!r.message.includes("\n"), "one line");
});

test("a list: the message never holds control characters from the input", () => {
  const r = parseAllowedHosts("bad\u001b[31m‮,ok.nip.io");
  assert.deepEqual(r.hosts, ["ok.nip.io"]);
  assert.ok(r.message !== null && !/[\u0000-\u001f‮]/.test(r.message));
});

test("a list: absent, empty or blank means no extra host and no message", () => {
  for (const raw of [undefined, "", "   ", ",", " , ,"]) {
    const r = parseAllowedHosts(raw);
    assert.deepEqual(r.hosts, [], String(raw));
    assert.equal(r.message, null, String(raw));
  }
});

test("a list: too many entries and too long a value are bounded", () => {
  const many = Array.from({ length: 60 }, (_, i) => `h${i}.nip.io`).join(",");
  const r = parseAllowedHosts(many);
  assert.equal(r.hosts.length, 20);
  assert.ok(r.message !== null);
  const huge = parseAllowedHosts("a.nip.io," + "b".repeat(50_000));
  assert.deepEqual(huge.hosts, []);
  assert.ok(huge.message !== null && huge.message.length < 400);
});

// ── proxy target ─────────────────────────────────────────────────────────────────────────────────────

const GOOD_TARGETS: Array<[string, string]> = [
  ["http://localhost:8000", "http://localhost:8000"],
  ["https://localhost:8443", "https://localhost:8443"],
  ["http://127.0.0.1:8000", "http://127.0.0.1:8000"],
  ["http://127.5.6.7:8000", "http://127.5.6.7:8000"],
  ["http://[::1]:8000", "http://[::1]:8000"],
  ["http://10.0.0.5:8000", "http://10.0.0.5:8000"],
  ["http://172.16.0.1:8000", "http://172.16.0.1:8000"],
  ["http://172.31.255.254:8000", "http://172.31.255.254:8000"],
  ["http://192.168.1.23:8000", "http://192.168.1.23:8000"],
  ["https://192.168.1.23", "https://192.168.1.23"],
  ["http://[fd12:3456:789a::1]:8000", "http://[fd12:3456:789a::1]:8000"],
  ["http://LOCALHOST:8000/", "http://localhost:8000"],
  ["  http://localhost:8000  ", "http://localhost:8000"],
  ["http://127.1:8000", "http://127.0.0.1:8000"],
];

const BAD_TARGETS: Array<[string, string]> = [
  ["a public name", "http://example.com:8000"],
  ["a public IPv4", "http://8.8.8.8:8000"],
  ["just outside 172.16/12 (low)", "http://172.15.0.1:8000"],
  ["just outside 172.16/12 (high)", "http://172.32.0.1:8000"],
  ["just outside 192.168/16", "http://192.169.0.1:8000"],
  ["just outside 10/8", "http://11.0.0.1:8000"],
  ["a name that merely starts with localhost", "http://localhost.evil.com:8000"],
  ["a name that merely ends with localhost", "http://evillocalhost:8000"],
  ["an address inside a name", "http://127.0.0.1.evil.com:8000"],
  ["a public IPv6", "http://[2001:4860:4860::8888]:8000"],
  ["an IPv4-mapped public IPv6", "http://[::ffff:808:808]:8000"],
  ["ftp", "ftp://localhost:8000"],
  ["file", "file:///etc/passwd"],
  ["javascript", "javascript:alert(1)"],
  ["ws", "ws://localhost:8000"],
  ["credentials", "http://user:pass@localhost:8000"],
  ["a user name only", "http://user@localhost:8000"],
  ["a path", "http://localhost:8000/api"],
  ["a query", "http://localhost:8000/?x=1"],
  ["a fragment", "http://localhost:8000/#x"],
  ["empty-ish text", "not a url"],
  ["no scheme", "localhost:8000"],
  ["a bare host", "localhost"],
  ["a double slash", "//localhost:8000"],
  ["a control character", "http://local\u0000host:8000"],
  ["unspecified address", "http://0.0.0.0:8000"],
  ["wildcard", "http://*:8000"],
];

test("allowed proxy targets are reduced to their origin", () => {
  for (const [input, origin] of GOOD_TARGETS) {
    const r = checkProxyTarget(input);
    assert.equal(r.ok, true, input);
    if (r.ok) assert.equal(r.origin, origin, input);
  }
});

for (const [why, input] of BAD_TARGETS) {
  test(`proxy target refused: ${why}`, () => {
    assert.equal(checkProxyTarget(input).ok, false);
  });
}

test("the proxy check never throws and never repeats the value in its reason", () => {
  const secret = "CANARY-secret-9f2";
  for (const value of [`http://u:${secret}@localhost:8000`, `http://${secret}.com`, `${secret}`, "", undefined, null, 5, "a".repeat(100_000)]) {
    let r: unknown;
    assert.doesNotThrow(() => (r = checkProxyTarget(value as string)));
    assert.equal((r as { ok: boolean }).ok, false);
    assert.ok(!JSON.stringify(r).includes(secret));
  }
});

// ── the settings as a whole ──────────────────────────────────────────────────────────────────────────

test("without the variables the settings are exactly what vite.config.ts had before step 6b-11", () => {
  const s = buildDevServerSettings({});
  assert.deepEqual(s.allowedHosts, [".localhost"]);
  assert.deepEqual([...DEFAULT_ALLOWED_HOSTS], [".localhost"]);
  assert.equal(DEFAULT_PROXY_TARGET, "http://localhost:8000");
  assert.equal(s.proxyTarget, "http://localhost:8000");
  assert.equal(s.changeOrigin, false);
  assert.deepEqual(s.messages, []);
});

test("blank variables behave like absent ones", () => {
  const s = buildDevServerSettings({ [ENV_ALLOWED_HOSTS]: "  ", [ENV_PROXY_TARGET]: "" });
  assert.deepEqual(s.allowedHosts, [".localhost"]);
  assert.equal(s.proxyTarget, DEFAULT_PROXY_TARGET);
  assert.deepEqual(s.messages, []);
});

test("extra hosts are added after the default one", () => {
  const s = buildDevServerSettings({ [ENV_ALLOWED_HOSTS]: "acme.192.168.1.23.nip.io" });
  assert.deepEqual(s.allowedHosts, [".localhost", "acme.192.168.1.23.nip.io"]);
});

test("a valid proxy target replaces the default; an invalid one is ignored with one message that does not repeat it", () => {
  const ok = buildDevServerSettings({ [ENV_PROXY_TARGET]: "http://192.168.1.50:8000" });
  assert.equal(ok.proxyTarget, "http://192.168.1.50:8000");
  assert.deepEqual(ok.messages, []);
  const bad = buildDevServerSettings({ [ENV_PROXY_TARGET]: "http://u:CANARYPW@example.com:8000" });
  assert.equal(bad.proxyTarget, DEFAULT_PROXY_TARGET);
  assert.equal(bad.messages.length, 1);
  assert.ok(!bad.messages[0].includes("CANARYPW") && !bad.messages[0].includes("example.com"));
});

test("both variables bad: two messages, defaults kept", () => {
  const s = buildDevServerSettings({ [ENV_ALLOWED_HOSTS]: "*", [ENV_PROXY_TARGET]: "http://example.com" });
  assert.deepEqual(s.allowedHosts, [".localhost"]);
  assert.equal(s.proxyTarget, DEFAULT_PROXY_TARGET);
  assert.equal(s.messages.length, 2);
});

// ── the stream rules of the proxy ────────────────────────────────────────────────────────────────────

test("an event stream is recognised by its content type only", () => {
  assert.equal(isEventStream("text/event-stream"), true);
  assert.equal(isEventStream("text/event-stream; charset=utf-8"), true);
  assert.equal(isEventStream("TEXT/EVENT-STREAM"), true);
  assert.equal(isEventStream("application/json"), false);
  assert.equal(isEventStream("text/event-streams"), false);
  assert.equal(isEventStream("x text/event-stream"), false);
  assert.equal(isEventStream(undefined), false);
});

test("the proxy read timeout is above the 70 second stream the brief names, and above the 60 second server cap", () => {
  assert.ok(STREAM_PROXY_TIMEOUT_MS > 70_000);
  const s = buildDevServerSettings({});
  assert.ok(s.timeoutMs > 70_000 && s.proxyTimeoutMs > 70_000);
});

// ── source discipline ────────────────────────────────────────────────────────────────────────────────

test("the pure settings file imports nothing, reads no environment itself, and prints nothing", () => {
  const text = fs
    .readFileSync(path.resolve(import.meta.dirname ?? ".", "../devServerSettings.ts"), "utf-8")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
    .join("\n");
  assert.ok(!/^\s*import\s/m.test(text), "no import");
  assert.ok(!/import\.meta|\bprocess\b|\bconsole\b|\brequire\b|\bfetch\b|\beval\b/.test(text), "no import.meta, process, console, require, fetch or eval");
  assert.ok(!/localStorage|innerHTML/.test(text));
});

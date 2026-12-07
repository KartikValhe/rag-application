// Step 6b-3c: tests of the fixture scrubber (scripts/scrub_sse_fixture_lib.ts). It turns a raw recording of the stream probe into a
// committed fixture. Every replacement rule and every refusal has a test here. Inputs are made up in this file.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_SLUGS,
  FIXTURE_NAME_RE,
  MAX_FIXTURE_BYTES,
  REAL_FIXTURES,
  REPLACEMENT_SLUG,
  fakeUuid,
  isFakeUuid,
  resolveFixtureTarget,
  resolveRawSource,
  runScrubCli,
  scrubSseFixture,
} from "../scrub_sse_fixture_lib.ts";

const SAMPLE = ": SAMPLE DATA ONLY\n";
const block = (name: string, data: unknown): string => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const U1 = "5361c436-f0b8-420d-81d3-28849226cc66";
const U2 = "27266043-8b13-4341-833a-bb7e0a23451c";
const U3 = "cc61bd08-443c-4349-a59c-7b516f8db792";
const DONE = block("done", { outcome: "answered", partial: false, usage: { prompt_tokens: 1, completion_tokens: 2, estimated: false }, latency_ms: { first_token: 3, total: 4 } });
const meta = (a = U1, b = U2): string => block("meta", { message_id: a, user_message_id: b, route: "rag", language: "en" });
const stream = (...blocks: string[]): string => SAMPLE + blocks.join("");

function scrub(raw: string, options?: Parameters<typeof scrubSseFixture>[1]): string {
  const result = scrubSseFixture(raw, options);
  assert.equal(result.ok, true, result.ok ? "" : result.reason);
  return result.ok ? result.text : "";
}
function refused(raw: string, options?: Parameters<typeof scrubSseFixture>[1]): string {
  const result = scrubSseFixture(raw, options);
  assert.equal(result.ok, false, "the input should have been refused");
  return result.ok ? "" : result.reason;
}

// ── ids ──────────────────────────────────────────────────────────────────────────────────────────────

test("the fake ids have one fixed form and isFakeUuid knows exactly them", () => {
  assert.equal(fakeUuid(1), "00000000-0000-4000-8000-000000000001");
  assert.equal(fakeUuid(12), "00000000-0000-4000-8000-000000000012");
  assert.equal(isFakeUuid(fakeUuid(1)), true);
  assert.equal(isFakeUuid(fakeUuid(99)), true);
  assert.equal(isFakeUuid(U1), false);
  assert.equal(isFakeUuid("00000000-0000-4000-8000-000000000000"), false);
  assert.equal(isFakeUuid("00000000-0000-4000-8000-000000000100"), false);
});

test("every UUID is replaced; the same id gets the same fake id inside a file and different ids get different ones", () => {
  const out = scrub(stream(meta(U1, U2), block("token", { text: "x" }), block("done", { outcome: "answered", partial: false, usage: { prompt_tokens: 1, completion_tokens: 1, estimated: false }, latency_ms: { first_token: 1, total: 1 }, message_id: U1 })));
  assert.equal(out.includes(U1), false);
  assert.equal(out.includes(U2), false);
  const ids = out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g) ?? [];
  assert.deepEqual(ids, [fakeUuid(1), fakeUuid(2), fakeUuid(1)]);
});

test("an upper-case copy of an id is the same id", () => {
  const out = scrub(stream(meta(U1, U1.toUpperCase())));
  const ids = out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];
  assert.deepEqual(ids, [fakeUuid(1), fakeUuid(1)]);
});

test("ids of every kind are replaced, whatever the field is called (class, subject, tenant, user, document, chunk, request)", () => {
  const kinds = ["class_id", "subject_id", "tenant_id", "user_id", "document_id", "chunk_id", "request_id", "client_request_id", "conversation_id"];
  const ids = kinds.map((_k, i) => `1111111${i}-2222-4333-8444-55555555555${i}`);
  const data = Object.fromEntries(kinds.map((k, i) => [k, ids[i]]));
  const out = scrub(stream(meta(), block("token", { text: "x", ...data })));
  for (const id of ids) assert.equal(out.includes(id), false, id);
  const found = new Set(out.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g));
  for (const id of found) assert.equal(isFakeUuid(id), true);
  assert.equal(found.size, 2 + kinds.length);
});

test("a UUID inside the answer text is replaced too", () => {
  const out = scrub(stream(meta(), block("token", { text: `see ${U3} for details` })));
  assert.equal(out.includes(U3), false);
  assert.match(out, /see 00000000-0000-4000-8000-000000000003 for details/);
});

test("two different files may reuse the same fake values: the numbering starts again in each file", () => {
  const a = scrub(stream(meta(U1, U2)));
  const b = scrub(stream(meta(U3, U1)));
  assert.match(a, new RegExp(fakeUuid(1)));
  assert.match(b, new RegExp(fakeUuid(1)));
  assert.match(b, new RegExp(fakeUuid(2)));
});

// ── e-mail, tokens, file names, slugs ────────────────────────────────────────────────────────────────

test("an e-mail address is replaced, in the answer and in any other string", () => {
  const out = scrub(stream(meta(), block("token", { text: "write to Jane.Doe+x@School-Name.example.org please" }), block("citations", { items: [{ label: "S1", document_title: "mail me: a_b@c.io", location_kind: "section", page_start: null, page_end: null, heading_path: null, snippet: "s" }] })));
  assert.equal(/@(?!example\.test)/.test(out.replace(/user@example\.test/g, "")), false);
  assert.equal(out.includes("Jane.Doe"), false);
  assert.equal(out.includes("a_b@c.io"), false);
  assert.match(out, /write to user@example\.test please/);
});

test("a bearer token, a JWT-like string and an api key are replaced", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  const out = scrub(stream(meta(), block("token", { text: `Authorization: Bearer abc.DEF-123_xyz== and ${jwt} and sk-abcdefghijklmnopqrstuv and gsk_abcdefghijklmnopqrstuv1234` })));
  assert.equal(out.includes("abc.DEF-123_xyz"), false);
  assert.equal(out.includes("eyJ"), false);
  assert.equal(out.includes("sk-abcdefghijkl"), false);
  assert.equal(out.includes("gsk_abcdefghijkl"), false);
  assert.match(out, /Bearer \[token\]/);
});

test("a file name ending in .docx, .pptx, .pdf or .txt is replaced (any letter case), also as a whole value", () => {
  const out = scrub(
    stream(
      meta(),
      block("token", { text: "From Java_Notes.docx, slides-2024.PPTX, the file Lecture (1).pdf and readme.txt: done." }),
      block("citations", { items: [{ label: "S1", document_title: "React notes.pptx", location_kind: "slide", page_start: 4, page_end: 4, heading_path: null, snippet: "ok" }] }),
    ),
  );
  assert.equal(/\.(docx|pptx|pdf|txt)\b/i.test(out), false);
  assert.match(out, /From document-\d, document-\d, the file .*document-\d and document-\d: done\./);
  // The same name is the same replacement.
  const twice = scrub(stream(meta(), block("token", { text: "a.docx b.pdf a.docx" })));
  assert.match(twice, /document-1 document-2 document-1/);
});

test("a word that only looks like a file name stays (docx without a name, a longer extension, a dotted word)", () => {
  const text = "the .docx format, report.docxx, Node.js, version 1.2.pdfs and e.g. this.";
  const out = scrub(stream(meta(), block("token", { text })));
  assert.equal(JSON.parse(out.split("\n").filter((l) => l.startsWith("data: {\"text\""))[0].slice(6)).text, text);
});

test("the default slug and a slug given by the caller are replaced (whole word, any letter case); other words stay", () => {
  assert.deepEqual([...DEFAULT_SLUGS], ["acme"]);
  const out = scrub(stream(meta(), block("token", { text: "Prof. Smith (acme), ACME Academy, acmeville, hostacme, riverdale.localhost" })), { slugs: ["riverdale"] });
  assert.match(out, new RegExp(`Prof\\. Smith \\(${REPLACEMENT_SLUG}\\), ${REPLACEMENT_SLUG} Academy, acmeville, hostacme, ${REPLACEMENT_SLUG}\\.localhost`));
});

test("a value under a tenant or organisation key is replaced whatever it says", () => {
  const out = scrub(stream(meta(), block("token", { text: "x", tenant: "north-hills", tenant_slug: "north-hills", organization: "North Hills School", org: "nh", tenant_id: U3 })));
  assert.equal(out.includes("north-hills"), false);
  assert.equal(out.includes("North Hills"), false);
  assert.match(out, new RegExp(`"tenant":"${REPLACEMENT_SLUG}"`));
  assert.match(out, new RegExp(`"organization":"${REPLACEMENT_SLUG}"`));
  assert.match(out, new RegExp(`"tenant_id":"${fakeUuid(3)}"`), "a tenant id is still an id, not a slug");
});

// ── what must stay ───────────────────────────────────────────────────────────────────────────────────

test("structure, order, outcome, language, counts and the answer and citation text stay exactly (Devanagari, newlines, quotes)", () => {
  const text = "जावा ही एक भाषा आहे.\n- दुसरी ओळ \"quote\" it’s [S1]";
  const cit = { label: "S1", document_title: "Java", location_kind: "section", page_start: null, page_end: null, heading_path: "1. परिचय > 1.1 Intro", snippet: "ax² + bx + c = 0 — b² − 4ac\nclass A { private int x; }" };
  const raw = stream(meta("a".repeat(8) + "-aaaa-4aaa-8aaa-" + "a".repeat(12), U2), block("token", { text: "जावा" }), block("token", { text }), block("citations", { items: [cit] }), DONE);
  const out = scrub(raw);
  const strip = (s: string) => s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "ID");
  assert.equal(strip(out), strip(raw));
  assert.deepEqual(
    out.split("\n").filter((l) => l.startsWith("event: ")),
    ["event: meta", "event: token", "event: token", "event: citations", "event: done"],
  );
});

test("a file with nothing to replace comes out byte for byte the same, and scrubbing twice changes nothing more", () => {
  const raw = stream(block("meta", { message_id: "m1", user_message_id: "m2", route: "rag", language: "mr" }), block("token", { text: "ऐका" }), DONE);
  assert.equal(scrub(raw), raw);
  const dirty = stream(meta(), block("token", { text: "mail a@b.co about x.pdf (acme)" }), DONE);
  const once = scrub(dirty);
  assert.equal(scrub(once), once);
});

test("the comment line of the probe is kept, and a comment cannot carry a secret through", () => {
  assert.equal(scrub(stream(meta())).startsWith(": SAMPLE DATA ONLY\nevent: meta\n"), true);
  const out = scrub(`: made by jane@school.org for acme\n${meta()}`);
  assert.equal(out.includes("jane@school.org"), false);
  assert.equal(out.includes("acme"), false);
});

test("an error event and a replace event keep their shape", () => {
  const raw = stream(meta(), block("error", { code: "answer_unavailable", message: "The assistant is not available right now. Please try again later.", partial: false }));
  assert.equal(scrub(raw).split("\n").filter((l) => l.startsWith("data: "))[1], 'data: {"code":"answer_unavailable","message":"The assistant is not available right now. Please try again later.","partial":false}');
  const rep = stream(meta(), block("replace", { text: "I couldn't find this.", outcome: "refused_by_model" }), DONE);
  assert.equal(scrub(rep), rep.replace(U1, fakeUuid(1)).replace(U2, fakeUuid(2)));
});

test("the result reports numbers only", () => {
  const result = scrubSseFixture(stream(meta(), block("token", { text: "a@b.co x.pdf acme" }), DONE));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.counts, { ids: 2, emails: 1, tokens: 0, fileNames: 1, slugs: 1 });
    assert.equal(JSON.stringify(result.counts).includes("a@b.co"), false);
  }
});

// ── refusals ─────────────────────────────────────────────────────────────────────────────────────────

test("input that is not an event stream is refused (reason is a fixed text that never repeats the input)", () => {
  const canary = "CANARY-SECRET-TEXT-99";
  const inputs: Record<string, string> = {
    empty: "",
    "only a comment": ": SAMPLE DATA ONLY\n\n",
    json: `{"detail":"${canary}"}`,
    html: `<html><body>${canary}</body></html>\n\n`,
    "plain text": `${canary}\nhello\n\n`,
    "unknown event name": block("surprise", { a: canary }),
    "bad json": `event: token\ndata: {"text": ${canary}\n\n`,
    "event without data": `event: meta\n\n`,
    "data without event": `data: {"text":"${canary}"}\n\n`,
    "a line that is no field": `event: token\ndata: {"text":"x"}\n${canary}\n\n`,
    "carriage returns": `event: token\r\ndata: {"text":"${canary}"}\r\n\r\n`,
    "control character": `event: token\ndata: {"text":"a\u0000${canary}"}\n\n`,
    "no final blank line": `event: token\ndata: {"text":"${canary}"}\n`,
    "data that is not an object": `event: token\ndata: "${canary}"\n\n`,
  };
  for (const [name, raw] of Object.entries(inputs)) {
    const reason = refused(raw);
    assert.equal(reason.includes(canary), false, `${name}: the reason repeats the input`);
    assert.equal(reason.length > 0 && reason.length < 120, true, name);
  }
});

test("a value that cannot be cleaned safely is refused instead of passed (an escaped e-mail, an escaped file name)", () => {
  assert.match(refused(stream(meta(), `event: token\ndata: {"text":"a\\u0040b.com"}\n\n`)), /could not be cleaned/);
  assert.match(refused(stream(meta(), `event: token\ndata: {"text":"x\\u002epdf"}\n\n`)), /could not be cleaned/);
});

test("a result over the size cap is refused", () => {
  assert.equal(MAX_FIXTURE_BYTES, 6144);
  const big = stream(meta(), block("token", { text: "x".repeat(MAX_FIXTURE_BYTES) }), DONE);
  assert.match(refused(big), /too large/);
  const fits = stream(meta(), block("token", { text: "x".repeat(2000) }), DONE);
  assert.equal(scrubSseFixture(fits).ok, true);
});

// ── paths ────────────────────────────────────────────────────────────────────────────────────────────

function tempDir(label: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `scrub-${label}-`)));
}

test("the table lists exactly the nine fixtures and none of the stale files", () => {
  assert.deepEqual(
    REAL_FIXTURES.map((f) => f.name),
    ["answered_en", "answered_mr", "refused_by_model_en", "not_found_mr", "not_found_en", "schedule_answered", "fallback_retrieval_only_mr", "error_answer_unavailable", "error_internal"],
  );
  assert.deepEqual(
    REAL_FIXTURES.map((f) => f.source),
    ["real_answered.sse.txt", "real_answered_mr.sse.txt", "real_refused_by_model.sse.txt", "real_not_found_mr.sse.txt", "refusal.sse.txt", "schedule.sse.txt", "fallback_mr.sse.txt", "error_answer_unavailable.sse.txt", "real_error_internal.sse.txt"],
  );
  for (const stale of ["answered.sse.txt", "answered_mr.sse.txt", "refused_by_model.sse.txt"]) assert.equal(REAL_FIXTURES.some((f) => f.source === stale), false, stale);
  for (const f of REAL_FIXTURES) assert.match(f.name, FIXTURE_NAME_RE);
});

test("the target must be inside the fixtures folder: a name in the table, a plain file name, no existing file", () => {
  const root = tempDir("root");
  const ok = resolveFixtureTarget("answered_en", root);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.file, path.join(root, "answered_en.sse"));
  for (const bad of ["../answered_en", "..\\answered_en", "sub/answered_en", "answered_en.sse", "not_in_table", "", "ANSWERED_EN", "answered_en\0"]) {
    assert.equal(resolveFixtureTarget(bad, root).ok, false, JSON.stringify(bad));
  }
  fs.writeFileSync(path.join(root, "answered_mr.sse"), "x");
  assert.match(String((resolveFixtureTarget("answered_mr", root) as { reason?: string }).reason), /already exists/);
});

test("a fixtures folder that is not a folder, or lies inside node_modules, is refused", () => {
  const base = tempDir("nm");
  const inside = path.join(base, "node_modules", "pkg", "fixtures");
  fs.mkdirSync(inside, { recursive: true });
  assert.match(String((resolveFixtureTarget("answered_en", inside) as { reason?: string }).reason), /node_modules/);
  assert.equal(resolveFixtureTarget("answered_en", path.join(base, "missing-folder")).ok, false);
  const file = path.join(base, "a-file");
  fs.writeFileSync(file, "x");
  assert.equal(resolveFixtureTarget("answered_en", file).ok, false);
});

test("a link inside the fixtures folder that leads outside is refused", (t) => {
  const root = tempDir("link-root");
  const outside = tempDir("link-out");
  try {
    fs.symlinkSync(path.join(outside, "answered_en.sse"), path.join(root, "answered_en.sse"));
  } catch {
    t.skip("this system does not allow links");
    return;
  }
  assert.equal(resolveFixtureTarget("answered_en", root).ok, false);
});

test("the raw recording must be a file of the table in a folder outside the repository", () => {
  const repo = tempDir("repo");
  const from = tempDir("from");
  fs.writeFileSync(path.join(from, "real_answered.sse.txt"), "x");
  const row = REAL_FIXTURES[0];
  const ok = resolveRawSource(row, from, repo);
  assert.equal(ok.ok, true);
  assert.match(String((resolveRawSource(REAL_FIXTURES[1], from, repo) as { reason?: string }).reason), /not found/);
  // The same folder inside the repository: refused, so a raw recording is never read from a place that is committed.
  const inRepo = path.join(repo, "tmp");
  fs.mkdirSync(inRepo);
  fs.writeFileSync(path.join(inRepo, "real_answered.sse.txt"), "x");
  assert.match(String((resolveRawSource(row, inRepo, repo) as { reason?: string }).reason), /inside the repository/);
});

// ── the command ──────────────────────────────────────────────────────────────────────────────────────

function cliRig(files: Record<string, string>) {
  const repo = tempDir("cli-repo");
  const from = tempDir("cli-from");
  const root = path.join(repo, "fixtures");
  fs.mkdirSync(root);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(from, name), text);
  const lines: string[] = [];
  return { repo, from, root, lines, run: (argv: string[]) => runScrubCli({ argv, repoRoot: repo, fixturesRoot: root, defaultFrom: from, out: (l) => lines.push(l) }) };
}

test("the command writes the scrubbed fixture, prints numbers only and never touches the raw file", () => {
  const raw = stream(meta(), block("token", { text: "mail a@b.co" }), DONE);
  const rig = cliRig({ "real_answered.sse.txt": raw });
  assert.equal(rig.run(["answered_en"]), 0);
  const written = fs.readFileSync(path.join(rig.root, "answered_en.sse"), "utf8");
  assert.equal(written.includes("a@b.co"), false);
  assert.equal(fs.readFileSync(path.join(rig.from, "real_answered.sse.txt"), "utf8"), raw);
  assert.equal(rig.lines.join("\n").includes("a@b.co"), false);
  assert.match(rig.lines.join("\n"), /answered_en/);
  // A second run refuses to overwrite.
  assert.equal(rig.run(["answered_en"]), 2);
});

test("the command refuses a name that is not in the table, an input that is not a stream, and writes nothing then", () => {
  const rig = cliRig({ "real_answered.sse.txt": "not a stream\n", "real_answered_mr.sse.txt": stream(meta(), DONE) });
  assert.equal(rig.run(["some_other_file"]), 2);
  assert.equal(rig.run(["answered_en"]), 2);
  assert.deepEqual(fs.readdirSync(rig.root), []);
  assert.equal(rig.run([]), 2);
  assert.equal(rig.run(["answered_mr", "--unknown-option"]), 2);
  assert.deepEqual(fs.readdirSync(rig.root), []);
  assert.equal(rig.run(["answered_mr"]), 0);
  assert.deepEqual(fs.readdirSync(rig.root), ["answered_mr.sse"]);
});

test("--slug adds a slug to replace; the command takes no option that could carry a secret", () => {
  const rig = cliRig({ "real_answered.sse.txt": stream(meta(), block("token", { text: "at riverdale today" }), DONE) });
  assert.equal(rig.run(["answered_en", "--slug", "riverdale"]), 0);
  assert.equal(fs.readFileSync(path.join(rig.root, "answered_en.sse"), "utf8").includes("riverdale"), false);
});

test("'all' writes the nine fixtures, or none when one of them is refused", () => {
  const good = Object.fromEntries(REAL_FIXTURES.map((f) => [f.source, stream(meta(), DONE)]));
  const rig = cliRig(good);
  assert.equal(rig.run(["all"]), 0);
  assert.deepEqual(fs.readdirSync(rig.root).sort(), REAL_FIXTURES.map((f) => `${f.name}.sse`).sort());

  const bad = cliRig({ ...good, "real_error_internal.sse.txt": "nothing useful\n" });
  assert.equal(bad.run(["all"]), 2);
  assert.deepEqual(fs.readdirSync(bad.root), []);
});

test("a raw recording that is not valid UTF-8 is refused", () => {
  const rig = cliRig({});
  fs.writeFileSync(path.join(rig.from, "real_answered.sse.txt"), Buffer.from([0x65, 0x76, 0xff, 0xfe, 0x0a, 0x0a]));
  assert.equal(rig.run(["answered_en"]), 2);
  assert.match(rig.lines.join("\n"), /UTF-8/);
});

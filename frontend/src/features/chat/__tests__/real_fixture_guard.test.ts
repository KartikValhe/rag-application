// Step 6b-3c: the guard over the committed real stream fixtures (fixtures/real/*.sse). A fixture may be committed only when it
// holds no e-mail address, no token, no real id, no file name of a document and no tenant slug, is short, and parses as a stream.
// The patterns are written here on purpose and are NOT taken from the scrubber, so a gap in the scrubber cannot hide from the guard.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createSseParser } from "../sse/parseSse.ts";
import { validateSseEvent } from "../api/chatSchemas.ts";
import { FIXTURE_DIR, FIXTURE_NAMES, REAL_TABLE, listFixtureFiles, readFixture } from "./realFixtures.ts";

export const MAX_BYTES = 6 * 1024;
const FAKE_UUID = /^00000000-0000-4000-8000-0000000000(0[1-9]|[1-9][0-9])$/;
const ANY_UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const SLUGS = ["acme", "tenant-b", "default-school"];

/** The reasons why a text may not be committed as a fixture. Empty means fine. */
export function problemsOf(text: string): string[] {
  const found: string[] = [];
  if (/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+\.[\p{L}]{2,}/iu.test(text.replace(/user@example\.test/g, ""))) found.push("e-mail");
  if (/eyJ[\w-]{5,}/.test(text) || /Bearer\s+(?!\[token\])\S/i.test(text) || /\b(?:sk|gsk)[-_][A-Za-z0-9_-]{16,}/.test(text) || /[\w-]{15,}\.[\w-]{15,}\.[\w-]{15,}/.test(text)) found.push("token");
  if ((text.match(ANY_UUID) ?? []).some((id) => !FAKE_UUID.test(id))) found.push("uuid");
  if (/[\p{L}\p{N}_\-()[\].]\.(docx|pptx|pdf|txt)(?![\p{L}\p{N}_])/iu.test(text)) found.push("file name");
  if (SLUGS.some((s) => new RegExp(`(?<![\p{L}\p{N}_])${s}(?![\p{L}\p{N}_])`, "iu").test(text))) found.push("slug");
  if (/"(?:tenant|tenant_slug|organi[sz]ation|org|slug)"\s*:\s*"(?!tenant-a")/i.test(text)) found.push("tenant key");
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) found.push("too large");
  if (text.includes("\r")) found.push("carriage return");
  if (!parsesAsStream(text)) found.push("not a stream");
  return found;
}

/** True when the production parser reads the text as events that the production schemas accept, and the last event closes the turn. */
export function parsesAsStream(text: string): boolean {
  const parser = createSseParser();
  const items = parser.push(new TextEncoder().encode(text));
  if (items.length === 0 || !text.endsWith("\n\n")) return false;
  let last = "";
  for (const item of items) {
    if (item.kind !== "event") return false;
    if (!validateSseEvent(item.name, item.data).ok) return false;
    last = item.name;
  }
  return items[0].kind === "event" && items[0].name === "meta" && (last === "done" || last === "error");
}

test("the fixtures folder holds exactly the nine fixtures of the table, and the table agrees with the README", () => {
  assert.deepEqual(listFixtureFiles(), FIXTURE_NAMES.map((n) => `${n}.sse`).sort());
  assert.equal(FIXTURE_NAMES.length, 9);
  // Nothing else lives in the folder: no raw recording (.sse.txt), no note, no copy.
  assert.deepEqual(fs.readdirSync(FIXTURE_DIR).filter((f) => !f.endsWith(".sse")), ["README.md"]);
  const readme = readFixture("README.md");
  for (const row of REAL_TABLE) assert.match(readme, new RegExp(`\`${row.name}\.sse\`.*${row.expect}.*${row.language}.*${row.recorded}.*demo data`), row.name);
  assert.equal(FIXTURE_DIR.includes("node_modules"), false);
});

// Every file that is in the folder is checked, not only the nine of the table: a tenth file cannot slip in unchecked.
for (const file of listFixtureFiles()) {
  test(`fixture ${file}: no e-mail, token, real id, file name or slug; under 6 KB; parses as a stream`, () => {
    const text = readFixture(file);
    assert.deepEqual(problemsOf(text), []);
    assert.equal(text.startsWith(": SAMPLE DATA ONLY\nevent: meta\n"), true, "starts with the probe's sample line");
    // The ids that are there are the fixed fake ones only (message and user message).
    const ids = text.match(ANY_UUID) ?? [];
    assert.equal(ids.length >= 2, true);
    for (const id of ids) assert.match(id, FAKE_UUID);
  });
}

// ── the guard itself: every kind of bad fixture is caught, and a clean one is not ───────────────────

const CLEAN = readFixture("not_found_en.sse");
const plant = (text: string): string => CLEAN.replace("Try asking in a different way", text);

test("the guard catches each kind of planted problem and passes a clean fixture", () => {
  assert.deepEqual(problemsOf(CLEAN), []);
  const planted: Array<[string, string]> = [
    ["e-mail", plant("mail jane.doe@school.org")],
    ["token", plant("Bearer abc.def.ghi")],
    ["token", plant("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r")],
    ["token", plant("key gsk_abcdefghijklmnopqrstuvwx")],
    ["uuid", plant("id 5361c436-f0b8-420d-81d3-28849226cc66")],
    ["file name", plant("see Java_Notes.docx")],
    ["file name", plant("see slides.PPTX")],
    ["file name", plant("see a.pdf")],
    ["file name", plant("see notes.txt")],
    ["slug", plant("at acme today")],
    ["tenant key", CLEAN.replace('"route":"rag"', '"route":"rag","tenant":"north-hills"')],
    ["too large", plant("x".repeat(7000))],
    ["carriage return", CLEAN.replace(/\n/g, "\r\n")],
    ["not a stream", "hello\n"],
    ["not a stream", CLEAN.slice(0, CLEAN.indexOf("event: done"))],
    ["not a stream", CLEAN.replace('"outcome":"not_found","partial":false', '"outcome":"not_found"')],
  ];
  for (const [kind, text] of planted) assert.equal(problemsOf(text).includes(kind), true, `${kind} was not caught`);
});

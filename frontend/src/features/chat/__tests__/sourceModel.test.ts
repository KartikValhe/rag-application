import test from "node:test";
import assert from "node:assert/strict";
import {
  ELLIPSIS,
  HEADING_MAX_CHARS,
  HEADING_SEPARATOR,
  MAX_SOURCES,
  SNIPPET_MAX_CHARS,
  TITLE_MAX_CHARS,
  buildSources,
  cleanText,
  labelNumber,
  locationOf,
} from "../sources/sourceModel.ts";
import type { Citation } from "../api/chatSchemas.ts";

// Step 6b-8: the plain data behind the sources panel. Every field of a citation is untrusted text from an uploaded document.
// Special characters are built from code points, never typed (a typed escape can arrive as a raw character).
const ch = (code: number): string => String.fromCharCode(code);

const cite = (over: Record<string, unknown> = {}): Citation =>
  ({ label: "S1", document_title: "Intro", location_kind: "page", page_start: 3, page_end: 3, heading_path: "A > B", snippet: "text", ...over }) as Citation;

test("labelNumber: only S1 to S99 in exactly that shape", () => {
  const good: Array<[string, number]> = [["S1", 1], ["S9", 9], ["S10", 10], ["S99", 99]];
  for (const [label, n] of good) assert.equal(labelNumber(label), n, label);
  for (const bad of ["S0", "S01", "S100", "s1", " S1", "S1 ", "S-1", "S1.5", "X1", "S", "", "1", "S1S2", `S1${ch(0)}`]) assert.equal(labelNumber(bad), null, JSON.stringify(bad));
  for (const bad of [undefined, null, 1, {}, ["S1"]]) assert.equal(labelNumber(bad), null);
});

test("cleanText: plain text in, plain text out; non-strings give an empty string", () => {
  assert.equal(cleanText("Plain title", 50), "Plain title");
  for (const bad of [undefined, null, 5, {}, [], true]) assert.equal(cleanText(bad, 50), "");
  assert.equal(cleanText("", 50), "");
  assert.equal(cleanText("x", 0), "");
});

test("cleanText: control characters and line breaks become one space, runs collapse, the ends are trimmed", () => {
  const raw = `  a${ch(0)}b${ch(9)}c\nd\r\ne${ch(0x7f)}f${ch(0x85)}g${ch(0xa0)}h${ch(0x2028)}i${ch(0x2029)}j   k  `;
  assert.equal(cleanText(raw, 100), "a b c d e f g h i j k");
});

test("cleanText: direction overrides, isolates and zero-width spaces are removed; the joiners Devanagari needs stay", () => {
  const removed = [0x200b, 0x200e, 0x200f, 0x061c, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff];
  for (const code of removed) assert.equal(cleanText(`ab${ch(code)}cd`, 50), "abcd", code.toString(16));
  const withJoiner = `${String.fromCodePoint(0x0930, 0x094d, 0x200d, 0x092f)}`; // a conjunct written with a zero-width joiner
  assert.equal(cleanText(withJoiner, 50), withJoiner);
  const withNonJoiner = `${String.fromCodePoint(0x0915, 0x094d, 0x200c, 0x0937)}`;
  assert.equal(cleanText(withNonJoiner, 50), withNonJoiner);
});

test("cleanText: markup, links, images and TeX are left exactly as text (nothing is interpreted or removed)", () => {
  const hostile = '<img src=x onerror="alert(1)"> [x](javascript:alert(1)) ![](https://evil.example/t.png) $$\\frac{1}{2}$$ <script>1</script>';
  assert.equal(cleanText(hostile, 500), hostile);
});

test("cleanText: a long text is cut at the cap and the ellipsis is added by the code", () => {
  const long = "a".repeat(SNIPPET_MAX_CHARS + 50);
  const out = cleanText(long, SNIPPET_MAX_CHARS);
  assert.equal(out, "a".repeat(SNIPPET_MAX_CHARS) + ELLIPSIS);
  // Exactly at the cap: nothing is added.
  const exact = "b".repeat(SNIPPET_MAX_CHARS);
  assert.equal(cleanText(exact, SNIPPET_MAX_CHARS), exact);
  // One over the cap: cut.
  assert.equal(cleanText(exact + "b", SNIPPET_MAX_CHARS), exact + ELLIPSIS);
  // Data that already ends in an ellipsis is not given a second one.
  const given = "short" + ELLIPSIS;
  assert.equal(cleanText(given, 50), given);
});

test("cleanText: the cut never leaves trailing spaces before the ellipsis", () => {
  const text = "word ".repeat(200);
  const out = cleanText(text, 10);
  assert.equal(out, "word word" + ELLIPSIS);
});

test("cleanText: the cut counts visible characters, so a Devanagari conjunct is never split", () => {
  const cluster = String.fromCodePoint(0x0915, 0x093f); // ki: two code points, one visible character
  const out = cleanText(cluster.repeat(500), 400);
  assert.equal(out, cluster.repeat(400) + ELLIPSIS);
});

test("cleanText: a huge hostile text is cut without scanning all of it", () => {
  const huge = "x".repeat(5_000_000);
  const out = cleanText(huge, TITLE_MAX_CHARS);
  assert.equal(out, "x".repeat(TITLE_MAX_CHARS) + ELLIPSIS);
  const blanks = " ".repeat(5_000_000) + "tail";
  assert.ok(cleanText(blanks, 20).length <= 21);
});

test("constants have the values the docs name", () => {
  assert.equal(MAX_SOURCES, 10);
  assert.equal(SNIPPET_MAX_CHARS, 400);
  assert.equal(TITLE_MAX_CHARS, 200);
  assert.equal(HEADING_MAX_CHARS, 200);
  assert.equal(HEADING_SEPARATOR, ` ${ch(0x203a)} `);
  assert.equal(ELLIPSIS, ch(0x2026));
});

test("locationOf: a table of kinds and fields", () => {
  const cases: Array<[string, Record<string, unknown>, unknown]> = [
    ["page", { location_kind: "page", page_start: 3, page_end: 3 }, { kind: "page", start: 3, end: null }],
    ["page range", { location_kind: "page", page_start: 3, page_end: 5 }, { kind: "page", start: 3, end: 5 }],
    ["page, end missing", { location_kind: "page", page_start: 3, page_end: null }, { kind: "page", start: 3, end: null }],
    ["page, start missing", { location_kind: "page", page_start: null, page_end: 4 }, { kind: "page", start: 4, end: null }],
    ["page, both missing", { location_kind: "page", page_start: null, page_end: null }, { kind: "none" }],
    ["page, end before start", { location_kind: "page", page_start: 5, page_end: 3 }, { kind: "page", start: 5, end: null }],
    ["page zero", { location_kind: "page", page_start: 0, page_end: 0 }, { kind: "none" }],
    ["page negative", { location_kind: "page", page_start: -2, page_end: null }, { kind: "none" }],
    ["page fractional", { location_kind: "page", page_start: 2.5, page_end: null }, { kind: "none" }],
    ["page as a string", { location_kind: "page", page_start: "3", page_end: null }, { kind: "none" }],
    ["page NaN", { location_kind: "page", page_start: Number.NaN, page_end: null }, { kind: "none" }],
    ["page infinite", { location_kind: "page", page_start: Infinity, page_end: null }, { kind: "none" }],
    ["slide", { location_kind: "slide", page_start: 2, page_end: 2 }, { kind: "slide", start: 2, end: null }],
    ["slide range", { location_kind: "slide", page_start: 2, page_end: 4 }, { kind: "slide", start: 2, end: 4 }],
    ["section", { location_kind: "section", heading_path: "Components > Props", page_start: null, page_end: null }, { kind: "section", path: `Components${HEADING_SEPARATOR}Props` }],
    ["section, empty parts dropped", { location_kind: "section", heading_path: "A >  > B > " }, { kind: "section", path: `A${HEADING_SEPARATOR}B` }],
    ["section, no path", { location_kind: "section", heading_path: "" }, { kind: "section", path: "" }],
    ["section, null path", { location_kind: "section", heading_path: null }, { kind: "section", path: "" }],
    ["section ignores page numbers", { location_kind: "section", heading_path: "A", page_start: 9, page_end: 9 }, { kind: "section", path: "A" }],
    ["unknown kind is not guessed, even with pages", { location_kind: "chapter", page_start: 3, page_end: 3, heading_path: "A > B" }, { kind: "none" }],
    ["missing kind", { page_start: 3, heading_path: "A" }, { kind: "none" }],
    ["kind with other case", { location_kind: "Page", page_start: 3 }, { kind: "none" }],
    ["kind not a string", { location_kind: 3, page_start: 3 }, { kind: "none" }],
  ];
  for (const [name, input, expected] of cases) assert.deepEqual(locationOf(input), expected, name);
});

test("locationOf: a hostile or huge heading path is cleaned and cut", () => {
  const hostile = locationOf({ location_kind: "section", heading_path: `${ch(0x202e)}<b onclick=1${ch(0)} > [y](javascript:1)` });
  assert.deepEqual(hostile, { kind: "section", path: `<b onclick=1${HEADING_SEPARATOR}[y](javascript:1)` });
  const huge = locationOf({ location_kind: "section", heading_path: "h > ".repeat(1_000_000) });
  assert.equal(huge.kind, "section");
  if (huge.kind === "section") assert.ok(huge.path.length <= HEADING_MAX_CHARS + 1);
});

test("buildSources: label order, first duplicate wins, unusable labels ignored", () => {
  const out = buildSources([
    cite({ label: "S3", document_title: "Third" }),
    cite({ label: "S1", document_title: "First" }),
    cite({ label: "S1", document_title: "First again (must be ignored)" }),
    cite({ label: "S2", document_title: "Second" }),
    cite({ label: "S0", document_title: "zero" }),
    cite({ label: "S100", document_title: "hundred" }),
    cite({ label: "bogus", document_title: "bogus" }),
    cite({ label: 7, document_title: "number label" }),
  ]);
  assert.deepEqual(out.map((e) => [e.n, e.title]), [[1, "First"], [2, "Second"], [3, "Third"]]);
});

test("buildSources: the source cap keeps the lowest numbers", () => {
  const many = Array.from({ length: 25 }, (_, i) => cite({ label: `S${25 - i}`, document_title: `T${25 - i}` }));
  const out = buildSources(many);
  assert.equal(out.length, MAX_SOURCES);
  assert.deepEqual(out.map((e) => e.n), Array.from({ length: MAX_SOURCES }, (_, i) => i + 1));
  assert.equal(buildSources(Array.from({ length: MAX_SOURCES }, (_, i) => cite({ label: `S${i + 1}` }))).length, MAX_SOURCES);
});

test("buildSources: snippet and title are cleaned and cut; a missing field gives an empty string", () => {
  const out = buildSources([
    cite({ label: "S1", document_title: "t".repeat(TITLE_MAX_CHARS + 20), snippet: "s".repeat(SNIPPET_MAX_CHARS + 20) }),
    cite({ label: "S2", document_title: undefined, snippet: undefined, location_kind: undefined }),
  ]);
  assert.equal(out[0].title, "t".repeat(TITLE_MAX_CHARS) + ELLIPSIS);
  assert.equal(out[0].snippet, "s".repeat(SNIPPET_MAX_CHARS) + ELLIPSIS);
  assert.deepEqual(out[1], { n: 2, title: "", location: { kind: "none" }, snippet: "" });
});

test("buildSources keeps only the four shown fields: an identifier or a file name in an item is dropped", () => {
  const withExtras = { ...cite({ label: "S1" }), document_id: "DOC-ID-123", file_name: "secret.pdf", provider: "p", model_key: "m", score: 0.9 };
  const [entry] = buildSources([withExtras as unknown as Citation]);
  assert.deepEqual(Object.keys(entry).sort(), ["location", "n", "snippet", "title"]);
  assert.ok(!JSON.stringify(entry).match(/DOC-ID-123|secret\.pdf/));
});

test("buildSources: not an array, empty, or junk items give an empty or partial list and never throw", () => {
  for (const bad of [undefined, null, "S1", 3, {}]) assert.deepEqual(buildSources(bad as never), []);
  assert.deepEqual(buildSources([]), []);
  assert.deepEqual(buildSources([null, 5, "x", [], cite({ label: "S4" })] as never).map((e) => e.n), [4]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { assertAstShape } from "../markdown/ast.ts";
import { parseAnswer, parseAnswerDetailed } from "../markdown/parse.ts";
import { toPlainText } from "../markdown/plainText.ts";
import { PATHOLOGICAL, STATIC_SAMPLES, type Group } from "./fixtures/markdownCorpus.ts";
import { allStrings, leafTexts } from "./fixtures/markdownHelpers.ts";

// Tests (a) shape and (b) safety over the labelled corpus. A failure names the sample id and never prints the text.

const GROUPS: Group[] = ["html", "script-url", "image", "autolink", "emphasis", "devanagari", "long", "nesting", "tiny-nodes", "control", "bidi", "math", "cite", "newlines", "blocks", "good"];

test("corpus: at least 150 labelled samples, unique ids, a reason each, every group present", () => {
  const ids = [...STATIC_SAMPLES.map((s) => s.id), ...PATHOLOGICAL.map((p) => p.id)];
  assert.ok(ids.length >= 150, `only ${ids.length} samples`);
  assert.equal(new Set(ids).size, ids.length, "duplicate sample id");
  for (const s of STATIC_SAMPLES) assert.ok(s.why.length > 3, `${s.id}: reason missing`);
  for (const p of PATHOLOGICAL) assert.ok(p.why.length > 3, `${p.id}: reason missing`);
  for (const g of GROUPS) assert.ok(STATIC_SAMPLES.some((s) => s.group === g), `group ${g} is empty`);
  assert.ok(STATIC_SAMPLES.filter((s) => s.good).length >= 8, "need ordinary good answers");
  assert.ok(STATIC_SAMPLES.some((s) => s.good && /[ऀ-ॿ]/.test(s.text)), "need a Marathi good answer");
  assert.ok(PATHOLOGICAL.length >= 60, "need many pathological generators");
});

test("(a) shape: every static sample parses to a valid tree", () => {
  for (const s of STATIC_SAMPLES) {
    const root = parseAnswer(s.text);
    try {
      assertAstShape(root);
    } catch (e) {
      assert.fail(`${s.id}: ${(e as Error).message}`);
    }
  }
});

test("(a) shape: every pathological generator, 8,000 and 100,000 characters, parses to a valid tree", () => {
  for (const p of PATHOLOGICAL) {
    for (const n of [8_000, 100_000]) {
      const { root, stats } = parseAnswerDetailed(p.make(n));
      assert.equal(stats.crashed, false, `${p.id}@${n}: the parser crashed`);
      try {
        assertAstShape(root);
      } catch (e) {
        assert.fail(`${p.id}@${n}: ${(e as Error).message}`);
      }
    }
  }
});

test("(b) safety: forbidden strings (link and image targets) appear nowhere in the tree or the plain text", () => {
  let checked = 0;
  for (const s of STATIC_SAMPLES) {
    if (!s.forbid || s.forbid.length === 0) continue;
    const root = parseAnswer(s.text);
    const haystack = [...allStrings(root), toPlainText(root), JSON.stringify(root)];
    for (const bad of s.forbid) {
      checked++;
      for (const h of haystack) assert.ok(!h.includes(bad), `${s.id}: a link or image target leaked`);
    }
  }
  assert.ok(checked > 80, "the corpus must exercise many targets");
});

test("(b) safety: no URL scheme from a link or image target survives, whatever the case or spacing", () => {
  const schemes = ["javascript:", "vbscript:", "data:text", "data:image"];
  for (const s of STATIC_SAMPLES) {
    if (!(s.group === "script-url" || s.group === "image") || (s.mustContain ?? []).length > 0 && s.id.includes("reference")) continue;
    if (s.id === "url-reference" || s.id === "url-unclosed" || s.id === "img-reference" || s.id === "img-unclosed" || s.id === "img-html" || s.id === "url-over-cap") continue;
    const root = parseAnswer(s.text);
    // Compare the way a browser would read a scheme: lower case, without whitespace or controls.
    const squashed = (toPlainText(root) + allStrings(root).join("")).toLowerCase().replace(/[\s\u0000-\u001f]/g, "");
    for (const scheme of schemes) assert.ok(!squashed.includes(scheme), `${s.id}: scheme text survived`);
  }
});

test("(b) safety: the tree has no key that could carry an address, style or handler", () => {
  const banned = /"(href|src|url|style|class|className|id|on[a-z]+|attrs|attributes|props|title|alt|target|rel)":/;
  const everything = [...STATIC_SAMPLES.map((s) => s.text), ...PATHOLOGICAL.map((p) => p.make(3_000))];
  for (const text of everything) {
    const json = JSON.stringify(parseAnswer(text));
    // Keys only: a key is followed by a colon outside any string value. Values are searched separately below.
    const keysOnly = json.replace(/"(?:[^"\\]|\\.)*"(?!:)/g, '""');
    assert.ok(!banned.test(keysOnly), "a banned key is present");
  }
});

test("(b) safety: raw HTML is plain text, character for character, in a text, code or code block node", () => {
  const sampled = STATIC_SAMPLES.filter((s) => s.group === "html" && s.mustContain && s.mustContain.length > 0);
  assert.ok(sampled.length >= 20);
  for (const s of sampled) {
    const root = parseAnswer(s.text);
    const leaves = leafTexts(root, ["text", "code", "codeBlock"]);
    for (const needle of s.mustContain ?? []) {
      assert.ok(leaves.some((t) => t.includes(needle)), `${s.id}: html text is not stored whole in one text node`);
    }
  }
  // The brief's own example: a script tag appears only as text node content.
  const root = parseAnswer("<script>alert(1)</script>");
  assert.equal(JSON.stringify(root), JSON.stringify({ type: "root", children: [{ type: "paragraph", children: [{ type: "text", text: "<script>alert(1)</script>" }] }] }));
});

test("(b) safety: every expected visible string is present (the parser does not drop ordinary text)", () => {
  for (const s of STATIC_SAMPLES) {
    if (!s.mustContain) continue;
    const plain = toPlainText(parseAnswer(s.text));
    for (const needle of s.mustContain) assert.ok(plain.includes(needle), `${s.id}: expected visible text is missing`);
  }
});

test("(b) safety: nothing in a tree holds a URL scheme unless the sample text itself wrote it as ordinary text", () => {
  // Samples without any link or image syntax: every scheme in the output must come from the input text.
  for (const s of STATIC_SAMPLES) {
    if (/\]\(|!\[/.test(s.text)) continue;
    const plain = toPlainText(parseAnswer(s.text));
    for (const scheme of ["javascript:", "vbscript:"]) {
      if (plain.toLowerCase().includes(scheme)) assert.ok(s.text.toLowerCase().includes(scheme), `${s.id}: a scheme appeared from nowhere`);
    }
  }
});

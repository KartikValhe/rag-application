import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLASS_ENTRIES,
  DEPTH_CLASSES,
  ELEMENT_ATTRIBUTES,
  MATHML_NS,
  MATH_ATTRIBUTE_NAMES,
  MATH_CLASS_TOKENS,
  MATH_ELEMENTS,
  MAX_LENGTH_EM,
  MAX_LENGTH_PT,
  PADDING_BUCKETS,
  ROOT_CLASS,
  TOKEN_ELEMENTS,
  isAllowedAttribute,
  isSafeLength,
  mapClassAttribute,
  mapStyleAttribute,
} from "../math/allowlist.ts";
import { DEFAULT_LIMITS, MAX_EXPAND, MAX_SIZE, libraryOptions } from "../math/settings.ts";
import { hasUnsafeCharacter, walkMarkup, type MarkupAttr, type MarkupNode } from "../math/walk.ts";
import { corpus, hostile, ordinary } from "./fixtures/mathCorpus.ts";

// Tests of the maths allowlists and the walker (step 6b-5c). Pure data and pure functions: no DOM, no library. The reviewed lists
// below are literals on purpose: a change to the lists in the code needs a deliberate change here.

const here = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const mathDir = path.resolve(here, "../math");

test("the element list is the reviewed literal list (23 names)", () => {
  assert.deepEqual(
    [...MATH_ELEMENTS].sort(),
    ["math", "menclose", "mfrac", "mi", "mn", "mo", "mover", "mpadded", "mphantom", "mrow", "mroot", "mspace", "msqrt", "mstyle", "msub", "msubsup", "msup", "mtable", "mtd", "mtext", "mtr", "munder", "munderover"].sort(),
  );
  assert.equal(MATH_ELEMENTS.length, 23);
  assert.deepEqual([...TOKEN_ELEMENTS].sort(), ["mi", "mn", "mo", "mtext"]);
});

test("the attribute table is the reviewed literal table", () => {
  const reviewed: Record<string, string[]> = {
    math: ["display"],
    mrow: ["scriptlevel"],
    mi: ["mathvariant", "scriptlevel"],
    mn: ["scriptlevel"],
    mo: ["form", "fence", "stretchy", "separator", "movablelimits", "symmetric", "lspace", "rspace", "minsize", "maxsize", "mathvariant", "scriptlevel"],
    mtext: ["mathvariant"],
    mspace: ["width", "height", "depth"],
    mfrac: ["linethickness", "scriptlevel"],
    msqrt: [],
    mroot: [],
    msup: ["scriptlevel"],
    msub: ["scriptlevel"],
    msubsup: ["scriptlevel"],
    mover: ["accent", "scriptlevel"],
    munder: ["accentunder", "scriptlevel"],
    munderover: ["accent", "accentunder", "scriptlevel"],
    mtable: ["displaystyle"],
    mtr: [],
    mtd: [],
    mstyle: ["displaystyle", "scriptlevel"],
    menclose: ["notation"],
    mpadded: ["lspace", "width", "height", "depth", "voffset"],
    mphantom: [],
  };
  assert.deepEqual(Object.keys(ELEMENT_ATTRIBUTES).sort(), Object.keys(reviewed).sort());
  for (const [tag, names] of Object.entries(reviewed)) assert.deepEqual([...ELEMENT_ATTRIBUTES[tag]].sort(), [...names].sort(), tag);
  const union = [...new Set(Object.values(reviewed).flat())].sort();
  assert.deepEqual([...MATH_ATTRIBUTE_NAMES].sort(), union);
});

test("the lists never hold a dangerous element or attribute name", () => {
  const forbiddenTags = ["a", "img", "script", "style", "link", "iframe", "svg", "form", "input", "button", "object", "embed", "semantics", "annotation", "annotation-xml", "foreignobject", "mglyph", "maction", "ms", "mmultiscripts", "mprescripts", "malignmark"];
  for (const tag of forbiddenTags) assert.ok(!MATH_ELEMENTS.includes(tag), `${tag} must not be on the list`);
  const names = new Set(MATH_ATTRIBUTE_NAMES);
  for (const bad of ["style", "class", "id", "href", "src", "srcset", "xlink:href", "xmlns", "mathcolor", "mathbackground", "mathsize", "data-x", "title", "tabindex", "role", "lang", "dir", "encoding", "definitionurl"]) {
    assert.ok(!names.has(bad), `${bad} must not be a passed-on attribute`);
  }
  for (const name of names) {
    assert.ok(!name.startsWith("on"), name);
    assert.ok(!name.includes(":"), name);
    assert.match(name, /^[a-z]+$/);
  }
  assert.equal(MATHML_NS, "http://www.w3.org/1998/Math/MathML");
});

test("attribute values: enumerations, levels and lengths are checked per element", () => {
  assert.ok(isAllowedAttribute("math", "display", "block"));
  assert.ok(isAllowedAttribute("math", "display", "inline"));
  assert.ok(!isAllowedAttribute("math", "display", "javascript:alert(1)"));
  assert.ok(!isAllowedAttribute("mi", "display", "block"), "an attribute of another element");
  assert.ok(!isAllowedAttribute("mrow", "mathvariant", "bold"));
  assert.ok(isAllowedAttribute("mi", "mathvariant", "normal"));
  assert.ok(!isAllowedAttribute("mi", "mathvariant", "evil"));
  assert.ok(isAllowedAttribute("mo", "stretchy", "true"));
  assert.ok(!isAllowedAttribute("mo", "stretchy", "TRUE"));
  assert.ok(isAllowedAttribute("mfrac", "scriptlevel", "2"));
  assert.ok(!isAllowedAttribute("mfrac", "scriptlevel", "9"));
  assert.ok(!isAllowedAttribute("mfrac", "scriptlevel", "+1"));
  assert.ok(isAllowedAttribute("menclose", "notation", "top"));
  assert.ok(!isAllowedAttribute("menclose", "notation", "updiagonalstrike"));
  for (const name of ["style", "class", "id", "href", "src", "onclick", "xlink:href", "data-x", "mathcolor", "constructor", "__proto__", "toString"]) {
    assert.ok(!isAllowedAttribute("mi", name, "x"), name);
  }
  for (const tag of ["__proto__", "constructor", "toString", "hasOwnProperty", "a", "script"]) assert.ok(!isAllowedAttribute(tag, "display", "block"), tag);
});

test("lengths: small ones pass, huge ones, odd units and anything else fail", () => {
  for (const ok of ["0", "0em", "0.2222em", "10em", "50em", "3.5000em", "5.9776pt", "600pt", "-0.1667em", "0px", "1ex"]) assert.ok(isSafeLength(ok), ok);
  for (const bad of ["99999em", "50.1em", "601pt", "-99999em", "-51em", "1", "5", "1e3em", "1cm", "100%", "calc(1em)", "", " 1em", "1em ", "NaN", "Infinity", "1em;color:red", "url(x)", "0.1234567em"]) {
    assert.ok(!isSafeLength(bad), bad);
  }
  assert.equal(MAX_LENGTH_EM, 50);
  assert.equal(MAX_LENGTH_PT, 600);
});

test("class entries are the reviewed table: known names map to our own cm-* names, everything else is refused", () => {
  assert.equal(CLASS_ENTRIES.length, 35);
  const ours = CLASS_ENTRIES.map(([, o]) => o).filter((o) => o !== "");
  for (const o of ours) assert.match(o, /^cm-[a-z0-9-]+$/);
  assert.deepEqual(CLASS_ENTRIES.filter(([, o]) => o === "").map(([k]) => k).sort(), ["tml-display", "tml-prime"]);
  assert.deepEqual(mapClassAttribute("tml-sml-pad"), ["cm-pad-1"]);
  assert.deepEqual(mapClassAttribute("chr-sml wbk-sml-acc"), ["cm-chr-sml", "cm-wbk-sml-acc"]);
  assert.deepEqual(mapClassAttribute("tml-display"), []);
  assert.deepEqual(mapClassAttribute("  tml-prime   tml-lrg-pad "), ["cm-pad-3"]);
  for (const bad of ["evil", "tml-sml-pad evil", "onclick", "tml-label", "tml-ref", "tml-cancel", "tml-tageqn", "tml-eqn", "constructor", "__proto__", "toString", "hasOwnProperty", "cm-root", "cm-pad-1"]) {
    assert.equal(mapClassAttribute(bad), null, bad);
  }
});

test("the class token set is the reviewed literal set (a new class needs a deliberate edit here and a rule in math.css)", () => {
  const reviewed = [
    "cm-root", "cm-pad-1", "cm-pad-2", "cm-pad-3", "cm-vec", "cm-left", "cm-right", "cm-jot", "cm-small", "cm-overline", "cm-underline",
    "cm-hat-1", "cm-hat-2", "cm-hat-3", "cm-hat-4", "cm-tilde-2", "cm-tilde-3", "cm-tilde-4",
    "cm-wbk-acc", "cm-wbk-sml", "cm-wbk-sml-acc", "cm-wbk-sml-vec", "cm-wbk-med", "cm-wbk-med-acc", "cm-wbk-med-vec", "cm-wbk-lrg", "cm-wbk-lrg-acc", "cm-wbk-lrg-vec",
    "cm-chr-sml", "cm-chr-sml-vec", "cm-chr-med", "cm-chr-med-vec", "cm-chr-lrg", "cm-chr-lrg-vec",
    "cm-d0", "cm-d1", "cm-d2", "cm-d3",
    "cm-pl-0", "cm-pl-h", "cm-pl-1", "cm-pl-2", "cm-pr-0", "cm-pr-h", "cm-pr-1", "cm-pr-2",
  ];
  assert.deepEqual([...MATH_CLASS_TOKENS].sort(), [...reviewed].sort());
  assert.equal(ROOT_CLASS, "cm-root");
  assert.deepEqual([...PADDING_BUCKETS], ["0", "h", "1", "2"]);
  assert.deepEqual([...DEPTH_CLASSES], ["cm-d0", "cm-d1", "cm-d2", "cm-d3"]);
});

test("style declarations: only the three listed kinds map to classes; anything else is refused", () => {
  assert.deepEqual(mapStyleAttribute("math", "display:block math;"), []);
  assert.deepEqual(mapStyleAttribute("mn", "math-depth:2;"), ["cm-d2"]);
  assert.deepEqual(mapStyleAttribute("mo", "math-depth:0;"), ["cm-d0"]);
  assert.deepEqual(mapStyleAttribute("mtd", "padding-left:0em;padding-right:5.9776pt;"), ["cm-pl-0", "cm-pr-h"]);
  assert.deepEqual(mapStyleAttribute("mtd", "padding-left:1em;padding-right:0em;"), ["cm-pl-1", "cm-pr-0"]);
  assert.deepEqual(mapStyleAttribute("mtd", "padding-left:2em;padding-right:2em"), ["cm-pl-2", "cm-pr-2"]);
  assert.deepEqual(mapStyleAttribute("mi", ""), []);
  const refused: Array<[string, string]> = [
    ["mi", "color:" + "#" + "ff0000;"],
    ["mi", "color:red"],
    ["mi", "background:url(https://evil.example/track)"],
    ["mi", "background-image:url(javascript:alert(1))"],
    ["mi", "position:fixed;top:0;left:0"],
    ["mi", "behavior:url(x)"],
    ["mi", "math-depth:9"],
    ["mi", "math-depth:-1"],
    ["mi", "math-depth:2;math-depth:1"],
    ["mi", "math-depth"],
    ["mi", ":2"],
    ["mi", "display:block math"],
    ["math", "display:none"],
    ["mi", "padding-left:1em"],
    ["mtd", "padding-left:9em"],
    ["mtd", "padding-left:1cm"],
    ["mtd", "padding-left:calc(1em)"],
    ["mrow", "padding:0.3em;border:0.0667em solid " + "#" + "ff0000;"],
    ["mpadded", "padding:99999em 0 0 0;"],
    ["mfrac", "math-depth:2;color:red"],
    ["mi", "constructor:1"],
  ];
  for (const [tag, value] of refused) assert.equal(mapStyleAttribute(tag, value), null, `${tag}: ${value}`);
});

test("hasUnsafeCharacter: controls, DEL, C1, bidi, line separators and BOM are found; Devanagari, ZWJ, ZWNJ, tab and newline are not", () => {
  for (const code of [0, 1, 7, 8, 11, 12, 14, 31, 127, 128, 133, 159, 0x061c, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202e, 0x2066, 0x2069, 0xfeff]) {
    assert.ok(hasUnsafeCharacter(`a${String.fromCharCode(code)}b`), code.toString(16));
  }
  for (const code of [9, 10, 13, 32, 0xa0, 0x200b, 0x200c, 0x200d, 0x0301, 0x0915, 0x094d]) {
    assert.ok(!hasUnsafeCharacter(`a${String.fromCharCode(code)}b`), code.toString(16));
  }
});

// ---- the walker on hand-made nodes (no DOM) ------------------------------------------------------------------------------------

const el = (localName: string, attributes: Array<[string, string]> = [], children: MarkupNode[] = [], namespaceURI: string | null = MATHML_NS): MarkupNode => ({
  nodeType: 1,
  localName,
  namespaceURI,
  attributes: attributes.map(([name, value]): MarkupAttr => ({ name, value, namespaceURI: null, prefix: null })),
  childNodes: children,
});
const text = (value: string): MarkupNode => ({ nodeType: 3, nodeValue: value });
const body = (...children: MarkupNode[]): MarkupNode => ({ nodeType: 1, localName: "body", childNodes: children });
const never = () => false;
const walk = (node: MarkupNode, limits = { ...DEFAULT_LIMITS }, over = never) => walkMarkup(node, limits, over);

test("walker: a small tree comes out as plain data with our root class", () => {
  const result = walk(body(el("math", [["display", "block"]], [el("mfrac", [], [el("mn", [], [text("1")]), el("mn", [], [text("2")])])])));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.elements, 4);
  assert.equal(result.root.tag, "math");
  assert.equal(result.root.className, "cm-root");
  assert.deepEqual(result.root.attrs, [["display", "block"]]);
  const frac = result.root.children[0];
  assert.ok(typeof frac !== "string" && frac.tag === "mfrac" && frac.children.length === 2);
});

test("walker: class and style are mapped through the tables, never copied", () => {
  const result = walk(body(el("math", [["class", "tml-display"], ["style", "display:block math;"]], [el("mn", [["class", "tml-sml-pad"], ["style", "math-depth:2;"]], [text("2")])])));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.root.className, "cm-root");
  const mn = result.root.children[0];
  assert.ok(typeof mn !== "string");
  if (typeof mn !== "string") assert.equal(mn.className, "cm-pad-1 cm-d2");
  const evil = walk(body(el("math", [], [el("mn", [["class", "evil"]], [text("2")])])));
  assert.deepEqual(evil, { ok: false, reason: "attribute" });
});

test("walker: every refusal has a named reason and nothing is repaired", () => {
  const cases: Array<[string, MarkupNode, string]> = [
    ["no container", null as unknown as MarkupNode, "shape"],
    ["empty body", body(), "shape"],
    ["two roots", body(el("math"), el("math")), "shape"],
    ["root is not math", body(el("mrow")), "shape"],
    ["stray text beside the root", body(el("math"), text("hello")), "shape"],
    ["a comment beside the root", body(el("math"), { nodeType: 8, nodeValue: "x" }), "shape"],
    ["an element outside the list", body(el("math", [], [el("a", [["href", "x"]], [text("y")])])), "element"],
    ["script", body(el("math", [], [el("script", [], [text("alert(1)")])])), "element"],
    ["annotation", body(el("math", [], [el("annotation", [["encoding", "application/x-tex"]], [text("x")])])), "element"],
    ["semantics", body(el("math", [], [el("semantics", [], [el("mi", [], [text("x")])])])), "element"],
    ["a prototype name", body(el("math", [], [el("constructor")])), "element"],
    ["__proto__ as a name", body(el("math", [], [el("__proto__")])), "element"],
    ["an HTML element in the MathML tree", body(el("math", [], [el("mi", [], [text("x")]), el("mrow", [], [], "http://www.w3.org/1999/xhtml")])), "namespace"],
    ["an SVG element", body(el("math", [], [el("mrow", [], [], "http://www.w3.org/2000/svg")])), "namespace"],
    ["no namespace", body(el("math", [], [el("mi", [], [text("x")], null)])), "namespace"],
    ["an element inside a token", body(el("math", [], [el("mi", [], [el("mi")])])), "element"],
    ["text in a layout element", body(el("math", [], [el("mrow", [], [text("loose")])])), "text"],
    ["a comment inside", body(el("math", [], [{ nodeType: 8, nodeValue: "x" }])), "node"],
    ["a processing instruction", body(el("math", [], [{ nodeType: 7, nodeValue: "x" }])), "node"],
    ["a CDATA node", body(el("math", [], [{ nodeType: 4, nodeValue: "x" }])), "node"],
    ["an onclick", body(el("math", [], [el("mi", [["onclick", "alert(1)"]], [text("x")])])), "attribute"],
    ["an onerror", body(el("math", [], [el("mi", [["onerror", "alert(1)"]], [text("x")])])), "attribute"],
    ["an id", body(el("math", [], [el("mi", [["id", "a"]], [text("x")])])), "attribute"],
    ["an href", body(el("math", [], [el("mi", [["href", "javascript:alert(1)"]], [text("x")])])), "attribute"],
    ["a src", body(el("math", [], [el("mi", [["src", "https://evil.example/track"]], [text("x")])])), "attribute"],
    ["a data attribute", body(el("math", [], [el("mi", [["data-x", "1"]], [text("x")])])), "attribute"],
    ["a style we did not list", body(el("math", [], [el("mi", [["style", "color:red"]], [text("x")])])), "attribute"],
    ["a name with a colon", body(el("math", [], [el("mi", [["xlink:href", "javascript:alert(1)"]], [text("x")])])), "attribute"],
    ["a namespaced attribute with a listed name", body(el("math", [], [{ ...el("mi", [], [text("x")]), attributes: [{ name: "mathvariant", value: "normal", namespaceURI: "http://www.w3.org/1999/xlink", prefix: null }] }])), "attribute"],
    ["a prefixed attribute with a listed name", body(el("math", [], [{ ...el("mi", [], [text("x")]), attributes: [{ name: "mathvariant", value: "normal", namespaceURI: null, prefix: "xlink" }] }])), "attribute"],
    ["a name with a colon and a listed local part", body(el("math", [], [el("mi", [["xlink:mathvariant", "normal"]], [text("x")])])), "attribute"],
    ["a namespaced attribute",body(el("math", [], [{ ...el("mi", [], [text("x")]), attributes: [{ name: "href", value: "x", namespaceURI: "http://www.w3.org/1999/xlink", prefix: "xlink" }] }])), "attribute"],
    ["a prefixed attribute", body(el("math", [], [{ ...el("mi", [], [text("x")]), attributes: [{ name: "href", value: "x", namespaceURI: null, prefix: "xlink" }] }])), "attribute"],
    ["a repeated attribute", body(el("math", [], [el("mi", [["mathvariant", "normal"], ["mathvariant", "bold"]], [text("x")])])), "attribute"],
    ["a wrong value", body(el("math", [], [el("mi", [["mathvariant", "javascript:alert(1)"]], [text("x")])])), "attribute"],
    ["a huge length", body(el("math", [], [el("mspace", [["width", "99999em"]])])), "attribute"],
    ["a control character in text", body(el("math", [], [el("mtext", [], [text(`a${String.fromCharCode(0)}b`)])])), "text"],
    ["a bidi override in text", body(el("math", [], [el("mtext", [], [text(`a${String.fromCharCode(0x202e)}b`)])])), "text"],
  ];
  for (const [name, node, reason] of cases) assert.deepEqual(walk(node), { ok: false, reason }, name);
});

test("walker: depth, element count, text size and time are capped", () => {
  const nest = (n: number): MarkupNode => (n === 0 ? el("mi", [], [text("x")]) : el("mrow", [], [nest(n - 1)]));
  assert.equal(walk(body(el("math", [], [nest(10)]))).ok, true);
  assert.deepEqual(walk(body(el("math", [], [nest(70)]))), { ok: false, reason: "depth" });
  assert.deepEqual(walk(body(el("math", [], [nest(10)])), { ...DEFAULT_LIMITS, maxDepth: 5 }), { ok: false, reason: "depth" });
  const many = el("math", [], Array.from({ length: 100 }, () => el("mi", [], [text("x")])));
  assert.deepEqual(walk(body(many), { ...DEFAULT_LIMITS, maxElements: 100 }), { ok: false, reason: "cap" });
  assert.equal(walk(body(many), { ...DEFAULT_LIMITS, maxElements: 101 }).ok, true);
  const wide = el("math", [], [el("mtext", [], [text("a".repeat(6000))])]);
  assert.deepEqual(walk(body(wide)), { ok: false, reason: "text" });
  let reads = 0;
  const slow = () => {
    reads += 1;
    return true;
  };
  assert.deepEqual(walk(body(many), { ...DEFAULT_LIMITS }, slow), { ok: false, reason: "budget" });
  assert.equal(reads, 1, "the clock is read every 32 elements, and the first read already stops the walk");
  assert.equal(walk(body(el("math", [], [el("mi", [], [text("x")])])), { ...DEFAULT_LIMITS }, slow).ok, true, "a short tree never reads the clock inside the walk");
});

test("walker: text passes through untouched (joiners and Devanagari byte for byte) and empty text is dropped", () => {
  const value = `क${String.fromCharCode(0x200d)}ष ${String.fromCharCode(0x200c)}र्य <img src=x onerror=alert(1)> "'&`;
  const result = walk(body(el("math", [], [el("mtext", [], [text(value), text("")])])));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const mtext = result.root.children[0];
  assert.ok(typeof mtext !== "string");
  if (typeof mtext !== "string") assert.deepEqual(mtext.children, [value]);
});

test("walker: a hostile getter-style or odd node never throws out of the walker", () => {
  const evil = { nodeType: 1, get localName(): string { throw new Error("boom"); } } as unknown as MarkupNode;
  assert.deepEqual(walk(body(evil)), { ok: false, reason: "shape" });
  const weird = body(el("math", [], [{ nodeType: 1, localName: 5, namespaceURI: MATHML_NS } as unknown as MarkupNode]));
  assert.deepEqual(walk(weird), { ok: false, reason: "element" });
});

// ---- settings and caps ---------------------------------------------------------------------------------------------------------

test("the caps and library settings are the documented numbers", () => {
  assert.deepEqual({ ...DEFAULT_LIMITS }, { maxTexChars: 1000, maxMarkupChars: 100_000, maxElements: 2000, maxDepth: 64, maxTextChars: 5000, timeBudgetMs: 150 });
  assert.equal(MAX_EXPAND, 200);
  assert.deepEqual([...MAX_SIZE], [10, 100]);
  const a = libraryOptions(false);
  const b = libraryOptions(true);
  assert.deepEqual(
    { ...a, macros: undefined, maxSize: undefined },
    { displayMode: false, throwOnError: true, trust: false, strict: false, annotate: false, macros: undefined, maxExpand: 200, maxSize: undefined, xml: false, wrap: "none", colorIsTextColor: false, leqno: false },
  );
  assert.equal(b.displayMode, true);
  assert.notEqual(a.macros, b.macros, "a fresh macros object for every call");
  assert.deepEqual(a.macros, {});
});

// ---- math.css and the corpus data ----------------------------------------------------------------------------------------------

const css = fs.readFileSync(path.join(mathDir, "math.css"), "utf-8");

test("math.css defines every class the renderer can emit, and nothing that loads or hides anything", () => {
  for (const token of MATH_CLASS_TOKENS) assert.ok(css.includes(`.${token}`), `${token} has no rule in math.css`);
  for (const [name, re] of [
    ["url()", /url\s*\(/i],
    ["@import", /@import/i],
    ["@font-face", /@font-face/i],
    ["expression()", /expression\s*\(/i],
    ["behavior", /behavior\s*:/i],
    ["-moz-binding", /-moz-binding/i],
    ["a hex colour", /#[0-9a-fA-F]{3,8}\b/],
    ["javascript:", /javascript:/i],
    ["content:", /\bcontent\s*:/i],
  ] as Array<[string, RegExp]>) {
    assert.ok(!re.test(css), `math.css holds ${name}`);
  }
});

test("math.css gives Devanagari text inside \\text{...} the same font stack as the 6b-4 typography in theme.css", () => {
  const theme = fs.readFileSync(path.resolve(here, "../../../styles/theme.css"), "utf-8");
  const stack = '"Noto Sans Devanagari", "Nirmala UI", "Mangal", "Kohinoor Devanagari", system-ui, sans-serif';
  assert.ok(theme.includes(stack), "theme.css must still hold the stack");
  const rule = /\.cm-root mtext:lang\(mr\)\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule, "math.css needs a rule for mtext:lang(mr)");
  assert.ok((rule as RegExpExecArray)[1].includes(stack), "the rule must carry the same font stack");
  assert.ok((rule as RegExpExecArray)[1].includes("letter-spacing: normal"));
});

test("the corpus data: at least 80 labelled samples, unique ids, hostile ones name their forbidden text", () => {
  assert.ok(corpus.length >= 80);
  assert.equal(new Set(corpus.map((s) => s.id)).size, corpus.length);
  assert.ok(ordinary.length >= 50 && hostile.length >= 80);
  for (const s of ordinary) assert.ok((s.expectTags ?? []).length > 0, `${s.id} needs expected tags`);
  for (const s of hostile) assert.ok((s.forbidden ?? []).length > 0, `${s.id} needs forbidden text`);
  const hostileIds = new Set(hostile.map((s) => s.id));
  for (const id of ["href-js", "href-data", "url-js", "includegraphics", "style", "class", "htmlClass", "htmlStyle", "htmlData", "htmlId", "def-bomb", "newcommand-bomb", "let-alias", "expandafter", "csname", "input", "write", "verb", "text-html", "unbalanced-open", "braces-300-open", "frac-deep-100", "sqrt-deep-100", "rows-300", "amp-300", "text-long", "control-chars", "bidi", "null-bytes", "combining-pile", "begin-mismatch", "unknown-command"]) {
    assert.ok(hostileIds.has(id), `${id} is a required hostile sample`);
  }
  const topics = ["quadratic", "fraction", "sqrt", "power", "index", "greek", "matrix", "sum", "integral", "limit", "less-equal", "degree", "unit-ms", "trig", "system", "text-mr"];
  const ordinaryIds = new Set(ordinary.map((s) => s.id));
  for (const id of topics) assert.ok(ordinaryIds.has(id), `${id} is a required ordinary sample`);
  const long = corpus.find((s) => s.id === "braces-300-open");
  assert.equal(long?.tex.length, 300);
  const deep = corpus.find((s) => s.id === "frac-deep-100");
  assert.equal((deep?.tex.match(/\\frac/g) ?? []).length, 100);
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  assertAstShape,
  countNodes,
  DISPLAY_MATH_MAX,
  HEADING_LEVEL_MAX,
  INLINE_MATH_MAX,
  LINK_TARGET_MAX,
  LIST_DEPTH_MAX,
  LIST_START_MAX,
  MAX_INPUT_CHARS,
  MAX_NODES,
  MAX_TREE_DEPTH,
  QUOTE_DEPTH_MAX,
  treeDepth,
} from "../markdown/ast.ts";
import { parseAnswer, parseAnswerDetailed } from "../markdown/parse.ts";
import { toPlainText } from "../markdown/plainText.ts";
import { allStrings, nodesOfType, sigBlock } from "./fixtures/markdownHelpers.ts";

// Test (f): each cap is tested at the cap and at cap + 1.

test("(f) the cap numbers are the documented ones", () => {
  assert.deepEqual(
    { MAX_INPUT_CHARS, MAX_NODES, MAX_TREE_DEPTH, INLINE_MATH_MAX, DISPLAY_MATH_MAX, LIST_DEPTH_MAX, QUOTE_DEPTH_MAX, HEADING_LEVEL_MAX, LIST_START_MAX, LINK_TARGET_MAX },
    { MAX_INPUT_CHARS: 20_000, MAX_NODES: 5_000, MAX_TREE_DEPTH: 8, INLINE_MATH_MAX: 300, DISPLAY_MATH_MAX: 1_000, LIST_DEPTH_MAX: 3, QUOTE_DEPTH_MAX: 2, HEADING_LEVEL_MAX: 3, LIST_START_MAX: 9_999, LINK_TARGET_MAX: 2_048 },
  );
});

// ------------------------------------------------------------------------------------------------ node count

test("(f) node count: at the cap everything is kept, at cap + 1 the rest becomes one plain-text tail", () => {
  const atCap = parseAnswerDetailed("a\n\n".repeat(MAX_NODES / 2)); // a paragraph and a text node each: exactly 5,000
  assert.equal(countNodes(atCap.root), MAX_NODES);
  assert.equal(atCap.stats.overflow, false);
  assert.equal(atCap.root.children.length, MAX_NODES / 2);
  assertAstShape(atCap.root);

  const over = parseAnswerDetailed("a\n\n".repeat(MAX_NODES / 2 + 1)); // 5,002 nodes: one paragraph too many
  assert.equal(over.stats.overflow, true);
  assert.ok(countNodes(over.root) <= MAX_NODES, `${countNodes(over.root)} nodes`);
  assert.ok(over.root.children.length < MAX_NODES / 2 + 1);
  assertAstShape(over.root);
  const last = over.root.children[over.root.children.length - 1];
  assert.equal(last.type, "paragraph");
  const tail = last.type === "paragraph" ? last.children : [];
  assert.equal(tail.length, 1, "the tail is one text node");
  assert.equal(tail[0].type, "text");
  // Nothing is lost: every "a" is still somewhere in the text.
  assert.equal(toPlainText(over.root).replace(/[^a]/g, "").length, MAX_NODES / 2 + 1);
});

test("(f) node count: inside one paragraph, the cap is the same", () => {
  const at = parseAnswerDetailed("[S1]".repeat(MAX_NODES - 1)); // 4,999 cites and the paragraph: 5,000
  assert.equal(countNodes(at.root), MAX_NODES);
  assert.equal(at.stats.overflow, false);
  assert.equal(nodesOfType(at.root, "cite").length, MAX_NODES - 1);

  const over = parseAnswerDetailed("[S1]".repeat(MAX_NODES)); // 5,001 nodes
  assert.equal(over.stats.overflow, true);
  assert.ok(countNodes(over.root) <= MAX_NODES);
  assert.equal(nodesOfType(over.root, "cite").length, 0, "the whole block fell back to plain text");
  assert.equal(toPlainText(over.root), "[S1]".repeat(MAX_NODES), "the text is complete");
  assertAstShape(over.root);
});

test("(f) node count: structure before the overflow is kept", () => {
  const text = `# Title\n\n${"a\n\n".repeat(MAX_NODES / 2 + 5)}`;
  const { root, stats } = parseAnswerDetailed(text);
  assert.equal(stats.overflow, true);
  assert.equal(root.children[0].type, "heading");
  assert.ok(countNodes(root) <= MAX_NODES);
});

// ------------------------------------------------------------------------------------------------ input length

test("(f) input length: 20,000 characters are parsed, the rest is one plain-text tail", () => {
  const at = parseAnswerDetailed(`${"a ".repeat(9_999)}**b**`.slice(0, MAX_INPUT_CHARS - 1) + "!");
  assert.equal(at.stats.inputTruncated, false);

  const body = "a ".repeat(MAX_INPUT_CHARS / 2); // exactly 20,000
  const over = parseAnswerDetailed(`${body}**bold**`);
  assert.equal(over.stats.inputTruncated, true);
  const last = over.root.children[over.root.children.length - 1];
  assert.equal(last.type, "paragraph");
  const lastText = last.type === "paragraph" ? last.children.map((c) => (c.type === "text" ? c.text : "?")).join("") : "";
  assert.equal(lastText, "**bold**", "the tail is literal text");
  assert.equal(nodesOfType(over.root, "strong").length, 0);
});

test("(f) input length: the cut never splits a surrogate pair", () => {
  const text = `${"a".repeat(MAX_INPUT_CHARS - 1)}😀 more`;
  const { root, stats } = parseAnswerDetailed(text);
  assert.equal(stats.inputTruncated, true);
  for (const s of allStrings(root)) assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s), "lone surrogate in a text node");
  assert.equal(toPlainText(root).replace(/\n+/g, ""), text);
});

// ------------------------------------------------------------------------------------------------ tree depth

test("(f) tree depth: eight nested containers are allowed, a ninth is refused and stays literal", () => {
  // list, item, list, item, list, item, paragraph, strong = 8
  const at = parseAnswer("- a\n  - b\n    - **x**");
  assert.equal(treeDepth(at), MAX_TREE_DEPTH);
  assert.equal(nodesOfType(at, "strong").length, 1);

  // The em inside the strong would be the ninth level.
  const over = parseAnswer("- a\n  - b\n    - **x *y* z**");
  assert.equal(treeDepth(over), MAX_TREE_DEPTH);
  assert.equal(nodesOfType(over, "em").length, 0, "the ninth level is not built");
  assert.ok(toPlainText(over).includes("x *y* z"), "its markers stay as text");
  assertAstShape(over);
});

test("(f) tree depth: inline nesting stops at the same cap in a plain paragraph", () => {
  // paragraph + seven nested emphasis levels = 8
  const nest = (levels: number): string => {
    let s = "core";
    for (let i = 0; i < levels; i++) s = i % 2 === 0 ? `*x ${s} x*` : `**x ${s} x**`;
    return s;
  };
  const at = parseAnswer(nest(7));
  assert.equal(treeDepth(at), MAX_TREE_DEPTH);
  assert.equal(nodesOfType(at, "em").length + nodesOfType(at, "strong").length, 7);
  const over = parseAnswer(nest(8));
  assert.equal(treeDepth(over), MAX_TREE_DEPTH);
  assert.equal(nodesOfType(over, "em").length + nodesOfType(over, "strong").length, 7);
  assertAstShape(over);
  assert.ok(toPlainText(over).includes("core"));
});

test("(f) tree depth: a quote that would need a ninth level is flattened (its text stays, its marker goes)", () => {
  // quote, list, item, list, item, list, item = 7 containers; a quote and its paragraph would be the 8th and 9th.
  const root = parseAnswer("> - a\n>   - b\n>     - c\n>       > d");
  assert.equal(treeDepth(root), MAX_TREE_DEPTH);
  assert.equal(nodesOfType(root, "blockquote").length, 1);
  assert.ok(toPlainText(root).includes("d") && !toPlainText(root).includes(">"));
  assertAstShape(root);
});

test("(f) tree depth: no input can go deeper than the cap", () => {
  const inputs = [
    "> > - a\n>   - b\n>     - c\n>       - **d *e***",
    `${"> ".repeat(10)}${"- ".repeat(10)}**a**`,
    Array.from({ length: 30 }, (_, i) => `${"  ".repeat(i)}- ${"*a ".repeat(i)}x`).join("\n"),
  ];
  for (const text of inputs) {
    const root = parseAnswer(text);
    assert.ok(treeDepth(root) <= MAX_TREE_DEPTH);
    assertAstShape(root);
  }
});

// ------------------------------------------------------------------------------------------------ math length

test("(f) math length: inline math at 300 characters is math, at 301 it stays literal text", () => {
  const delimiters: Array<[string, string]> = [
    ["\\(", "\\)"],
    ["$", "$"],
  ];
  for (const [open, close] of delimiters) {
    const at = parseAnswer(`${open}${"x".repeat(INLINE_MATH_MAX)}${close}`);
    assert.equal(nodesOfType(at, "math").length, 1, `${open} at the cap`);
    const over = parseAnswer(`${open}${"x".repeat(INLINE_MATH_MAX + 1)}${close}`);
    assert.equal(nodesOfType(over, "math").length, 0, `${open} over the cap`);
    assert.equal(toPlainText(over), `${open}${"x".repeat(INLINE_MATH_MAX + 1)}${close}`);
  }
});

test("(f) math length: display math at 1,000 characters is math, at 1,001 it stays literal text", () => {
  const delimiters: Array<[string, string]> = [
    ["\\[", "\\]"],
    ["$$", "$$"],
  ];
  for (const [open, close] of delimiters) {
    const at = parseAnswer(`${open}${"x".repeat(DISPLAY_MATH_MAX)}${close}`);
    const maths = nodesOfType(at, "math");
    assert.equal(maths.length, 1, `${open} at the cap`);
    assert.equal(maths[0].display, true);
    const over = parseAnswer(`${open}${"x".repeat(DISPLAY_MATH_MAX + 1)}${close}`);
    assert.equal(nodesOfType(over, "math").length, 0, `${open} over the cap`);
    assert.equal(toPlainText(over), `${open}${"x".repeat(DISPLAY_MATH_MAX + 1)}${close}`);
  }
});

test("(f) math length: the cap counts the TeX source, not the delimiters", () => {
  const maths = nodesOfType(parseAnswer(`\\( ${"x".repeat(INLINE_MATH_MAX - 2)} \\)`), "math");
  assert.equal(maths.length, 1);
  assert.equal(String(maths[0].text).length, INLINE_MATH_MAX);
});

// ------------------------------------------------------------------------------------------------ list depth

test("(f) list depth: three levels nest, a fourth level flattens into the third and loses nothing", () => {
  const at = parseAnswer("- one\n  - two\n    - three");
  assert.equal(sigBlock(at), 'UL[LI[P[T"one"],UL[LI[P[T"two"],UL[LI[P[T"three"]]]]]]]');
  const over = parseAnswer("- one\n  - two\n    - three\n      - four\n        - five");
  const depthOfLists = (n: unknown): number => {
    const node = n as { type: string; children?: unknown[] };
    const below = (node.children ?? []).map(depthOfLists);
    return (node.type === "list" ? 1 : 0) + (below.length ? Math.max(...below) : 0);
  };
  assert.equal(depthOfLists(at), LIST_DEPTH_MAX);
  assert.equal(depthOfLists(over), LIST_DEPTH_MAX);
  const plain = toPlainText(over);
  for (const word of ["one", "two", "three", "four", "five"]) assert.ok(plain.includes(word), word);
  assertAstShape(over);
});

test("(f) list depth: markers never show up as text when a list is flattened", () => {
  const plain = toPlainText(parseAnswer("1. a\n   1. b\n      1. c\n         1. d\n            1. e"));
  assert.ok(!/\d\./.test(plain), "no list marker text");
});

// ------------------------------------------------------------------------------------------------ quote depth

test("(f) quote depth: two levels nest, a third flattens into the second and loses nothing", () => {
  const at = parseAnswer("> a\n> > b");
  assert.equal(sigBlock(at), 'Q[P[T"a"],Q[P[T"b"]]]');
  const over = parseAnswer("> a\n> > b\n> > > c\n> > > > d");
  const quoteDepth = (n: unknown): number => {
    const node = n as { type: string; children?: unknown[] };
    const below = (node.children ?? []).map(quoteDepth);
    return (node.type === "blockquote" ? 1 : 0) + (below.length ? Math.max(...below) : 0);
  };
  assert.equal(quoteDepth(at), QUOTE_DEPTH_MAX);
  assert.equal(quoteDepth(over), QUOTE_DEPTH_MAX);
  const plain = toPlainText(over);
  for (const word of ["a", "b", "c", "d"]) assert.ok(plain.includes(word), word);
  assert.ok(!plain.includes(">"), "no quote marker text");
});

test("(f) quote depth: lines inside the last allowed quote are one paragraph, whatever markers they carry", () => {
  assert.equal(sigBlock(parseAnswer("> > a\n> > > b")), 'Q[Q[P[T"a\\nb"]]]');
  assert.equal(sigBlock(parseAnswer("> > a\n> > > > b\n> > c")), 'Q[Q[P[T"a\\nb\\nc"]]]');
});

// ------------------------------------------------------------------------------------------------ small clamps

test("(f) heading level: 1 to 3 kept, 4 to 6 become 3, seven hashes are not a heading", () => {
  for (const [hashes, level] of [["#", 1], ["##", 2], ["###", 3], ["####", 3], ["#####", 3], ["######", 3]] as const) {
    assert.equal(sigBlock(parseAnswer(`${hashes} T`)), `H${level}[T"T"]`, hashes);
  }
  assert.equal(sigBlock(parseAnswer("####### T")), 'P[T"####### T"]');
});

test("(f) list start: kept up to 9,999, clamped above", () => {
  assert.equal(sigBlock(parseAnswer(`${LIST_START_MAX}. a`)), `OL(${LIST_START_MAX})[LI[P[T"a"]]]`);
  assert.equal(sigBlock(parseAnswer(`${LIST_START_MAX + 1}. a`)), `OL(${LIST_START_MAX})[LI[P[T"a"]]]`);
  assert.equal(sigBlock(parseAnswer("123456789. a")), `OL(${LIST_START_MAX})[LI[P[T"a"]]]`);
  assert.equal(sigBlock(parseAnswer("0. a")), 'OL(0)[LI[P[T"a"]]]');
  assert.equal(sigBlock(parseAnswer("1234567890. a")), 'P[T"1234567890. a"]', "ten digits are not a marker");
});

test("(f) link nesting: six nested link texts are read, a seventh stays literal text", () => {
  const nested = (k: number): string => {
    let s = "a";
    for (let i = 1; i <= k; i++) s = `[${s}](t${i})`;
    return s;
  };
  assert.equal(toPlainText(parseAnswer(nested(6))), "a");
  // The innermost link is the seventh level from the outside: it is not a link any more, so its text stays as typed.
  assert.equal(toPlainText(parseAnswer(nested(7))), "[a](t1)");
  assertAstShape(parseAnswer(nested(40)));
});

test("(f) link target length: a target of 2,048 characters is dropped, one of 2,049 makes no link", () => {
  const at = parseAnswer(`[x](${"a".repeat(LINK_TARGET_MAX)}) end`);
  assert.equal(toPlainText(at), "x end");
  const over = parseAnswer(`[x](${"a".repeat(LINK_TARGET_MAX + 1)}) end`);
  assert.ok(toPlainText(over).startsWith("[x]("), "stays literal text");
});

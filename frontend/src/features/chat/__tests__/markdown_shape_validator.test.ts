import test from "node:test";
import assert from "node:assert/strict";
import { assertAstShape, AstShapeError, countNodes, MAX_NODES, MAX_TREE_DEPTH, treeDepth } from "../markdown/ast.ts";
import type { AstRoot } from "../markdown/ast.ts";

// assertAstShape is what the tests and the renderer trust, so it gets its own tests: a good tree passes, and every
// kind of bad tree fails.

const good = (): AstRoot => ({
  type: "root",
  children: [
    { type: "heading", level: 2, children: [{ type: "text", text: "T" }] },
    {
      type: "paragraph",
      children: [
        { type: "text", text: "a " },
        { type: "strong", children: [{ type: "em", children: [{ type: "text", text: "b" }] }] },
        { type: "code", text: "c" },
        { type: "math", text: "x^2", display: false },
        { type: "math", text: "y", display: true },
        { type: "cite", n: 12 },
        { type: "br" },
      ],
    },
    { type: "codeBlock", text: "", open: true },
    { type: "list", ordered: true, start: 3, children: [{ type: "listItem", children: [{ type: "paragraph", children: [] }, { type: "divider" }] }] },
    { type: "blockquote", children: [{ type: "blockquote", children: [] }] },
    { type: "divider" },
  ],
});

function bad(name: string, mutate: (t: AstRoot) => unknown): void {
  test(`validator rejects: ${name}`, () => {
    const tree = good();
    const mutated = mutate(tree);
    const target = mutated === undefined ? tree : mutated;
    assert.throws(() => assertAstShape(target), AstShapeError, name);
  });
}

type Loose = Record<string, unknown> & { children: Array<Record<string, any>> };
const para = (t: AstRoot): Loose => t.children[1] as unknown as Loose;

test("validator accepts a good tree and an empty root", () => {
  assert.doesNotThrow(() => assertAstShape(good()));
  assert.doesNotThrow(() => assertAstShape({ type: "root", children: [] }));
});

bad("an unknown node type", (t) => { (t.children as unknown[]).push({ type: "html", text: "<b>" }); });
bad("an html-looking node", (t) => { (t.children as unknown[]).push({ type: "paragraph", children: [{ type: "html", text: "<b>" }] }); });
bad("an unknown key on a text node (href)", (t) => { para(t).children[0].href = "javascript:alert(1)"; });
bad("an unknown key on a block (className)", (t) => { (t.children[0] as unknown as Loose).className = "x"; });
bad("an unknown key (style) on a math node", (t) => { para(t).children[3].style = "color:red"; });
bad("a key holding a key/value map", (t) => { para(t).children[0].attrs = { a: 1 }; });
bad("a symbol key", (t) => { (para(t).children[0] as Record<symbol, unknown>)[Symbol("x")] = 1; });
bad("a missing key (text)", (t) => { delete (para(t).children[0] as Record<string, unknown>).text; });
bad("a missing key (children)", (t) => { delete (para(t) as Record<string, unknown>).children; });
bad("an empty text node", (t) => { para(t).children[0].text = ""; });
bad("text that is not a string", (t) => { para(t).children[0].text = 5; });
bad("a heading level of 0", (t) => { (t.children[0] as unknown as Loose).level = 0; });
bad("a heading level of 4", (t) => { (t.children[0] as unknown as Loose).level = 4; });
bad("a fractional heading level", (t) => { (t.children[0] as unknown as Loose).level = 1.5; });
bad("a cite number of 0", (t) => { para(t).children[5].n = 0; });
bad("a cite number of 100", (t) => { para(t).children[5].n = 100; });
bad("a cite number that is a string", (t) => { para(t).children[5].n = "3"; });
bad("a list start below 0", (t) => { (t.children[3] as unknown as Loose).start = -1; });
bad("a list start above the cap", (t) => { (t.children[3] as unknown as Loose).start = 10_000; });
bad("a list start that is NaN", (t) => { (t.children[3] as unknown as Loose).start = Number.NaN; });
bad("an ordered flag that is a string", (t) => { (t.children[3] as unknown as Loose).ordered = "yes"; });
bad("an open flag that is a number", (t) => { (t.children[2] as unknown as Loose).open = 1; });
bad("a display flag that is a string", (t) => { para(t).children[3].display = "true"; });
bad("an empty list", (t) => { (t.children[3] as unknown as Loose).children = []; });
bad("a list holding a paragraph", (t) => { (t.children[3] as unknown as Loose).children = [{ type: "paragraph", children: [] }]; });
bad("a block inside a paragraph", (t) => { para(t).children.push({ type: "paragraph", children: [] }); });
bad("an inline node at the top", (t) => { (t.children as unknown[]).push({ type: "text", text: "x" }); });
bad("a list item outside a list", (t) => { (t.children as unknown[]).push({ type: "listItem", children: [] }); });
bad("a root inside the tree", (t) => { (t.children as unknown[]).push({ type: "root", children: [] }); });
bad("math over the inline cap", (t) => { para(t).children[3].text = "x".repeat(301); });
bad("display math over the display cap", (t) => { para(t).children[4].text = "x".repeat(1_001); });
bad("math that is only whitespace", (t) => { para(t).children[3].text = "  "; });
bad("a NUL byte in text", (t) => { para(t).children[0].text = "a\u0000b"; });
bad("a bidi override in text", (t) => { para(t).children[0].text = "a\u202Eb"; });
bad("a control character in a code block", (t) => { (t.children[2] as unknown as Loose).text = "x\u001b[0m"; });
bad("not an object", () => "root");
bad("null", () => null);
bad("an array", () => []);
bad("a non-root top node", () => ({ type: "paragraph", children: [] }));
bad("a class instance", () => { class Node { type = "root"; children: unknown[] = []; } return new Node(); });
bad("an accessor property", (t) => { Object.defineProperty(para(t).children[0], "text", { get: () => "x", enumerable: true }); });
bad("a children value that is not an array", (t) => { ((t.children[0] as unknown as Record<string, unknown>).children = "x"); });

test("validator rejects a tree that is too deep and accepts one at the depth cap", () => {
  const nest = (levels: number): AstRoot => {
    let inner: unknown = { type: "text", text: "x" };
    for (let i = 0; i < levels; i++) inner = { type: i % 2 === 0 ? "strong" : "em", children: [inner] };
    return { type: "root", children: [{ type: "paragraph", children: [inner as never] }] };
  };
  const atCap = nest(MAX_TREE_DEPTH - 1); // paragraph + 7 = 8
  assert.equal(treeDepth(atCap), MAX_TREE_DEPTH);
  assert.doesNotThrow(() => assertAstShape(atCap));
  const over = nest(MAX_TREE_DEPTH);
  assert.equal(treeDepth(over), MAX_TREE_DEPTH + 1);
  assert.throws(() => assertAstShape(over), AstShapeError);
});

test("validator rejects a cyclic tree without hanging", () => {
  const tree = good();
  const quote = tree.children[4] as unknown as Loose;
  quote.children.push(quote);
  assert.throws(() => assertAstShape(tree), AstShapeError);
});

test("validator rejects more than the node cap and accepts exactly the cap", () => {
  const make = (n: number): AstRoot => ({ type: "root", children: Array.from({ length: n }, () => ({ type: "divider" as const })) });
  assert.equal(countNodes(make(MAX_NODES)), MAX_NODES);
  assert.doesNotThrow(() => assertAstShape(make(MAX_NODES)));
  assert.throws(() => assertAstShape(make(MAX_NODES + 1)), AstShapeError);
});

test("validator messages hold a path and a reason, never the text of the tree", () => {
  const tree = good();
  para(tree).children[0].text = "SECRET-STUDENT-QUESTION\u0000";
  try {
    assertAstShape(tree);
    assert.fail("should throw");
  } catch (e) {
    assert.ok(e instanceof AstShapeError);
    assert.ok(!(e as Error).message.includes("SECRET"));
  }
  const tree2 = good();
  para(tree2).children[0].SECRETKEY = "x";
  try {
    assertAstShape(tree2);
    assert.fail("should throw");
  } catch (e) {
    assert.ok(!(e as Error).message.includes("SECRETKEY"));
  }
});

// Helpers for the answer parser tests (step 6b-5a). No text from a sample is ever printed by these helpers.
import type { AstNode, AstRoot, BlockNode, InlineNode } from "../../markdown/ast.ts";

/** A short, readable signature of a tree, used by the table tests. */
export function sigInline(n: InlineNode): string {
  switch (n.type) {
    case "text":
      return `T${JSON.stringify(n.text)}`;
    case "code":
      return `K${JSON.stringify(n.text)}`;
    case "math":
      return `${n.display ? "D" : "M"}${JSON.stringify(n.text)}`;
    case "cite":
      return `C${n.n}`;
    case "br":
      return "BR";
    case "strong":
      return `S[${n.children.map(sigInline).join(",")}]`;
    case "em":
      return `E[${n.children.map(sigInline).join(",")}]`;
  }
}

export function sigBlock(n: AstNode): string {
  switch (n.type) {
    case "paragraph":
      return `P[${n.children.map(sigInline).join(",")}]`;
    case "heading":
      return `H${n.level}[${n.children.map(sigInline).join(",")}]`;
    case "codeBlock":
      return `CB${JSON.stringify(n.text)}${n.open ? "+open" : ""}`;
    case "list":
      return `${n.ordered ? `OL(${n.start})` : "UL"}[${n.children.map(sigBlock).join(",")}]`;
    case "listItem":
      return `LI[${n.children.map(sigBlock).join(",")}]`;
    case "blockquote":
      return `Q[${n.children.map(sigBlock).join(",")}]`;
    case "divider":
      return "HR";
    case "root":
      return n.children.map(sigBlock).join(",");
    default:
      return sigInline(n);
  }
}

/** Every string stored anywhere in the tree (text, code, math, code block). */
export function allStrings(root: AstRoot): string[] {
  const out: string[] = [];
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as Record<string, unknown>;
    if (typeof node.text === "string") out.push(node.text);
    if (Array.isArray(node.children)) for (const c of node.children) stack.push(c);
  }
  return out;
}

/** Text of the leaf nodes of the given types, one string per node. */
export function leafTexts(root: AstRoot, types: string[]): string[] {
  const out: string[] = [];
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as Record<string, unknown>;
    if (typeof node.type === "string" && types.includes(node.type) && typeof node.text === "string") out.push(node.text);
    if (Array.isArray(node.children)) for (const c of node.children) stack.push(c);
  }
  return out;
}

export function nodesOfType(root: AstRoot, type: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as Record<string, unknown>;
    if (node.type === type) out.push(node);
    if (Array.isArray(node.children)) for (const c of node.children) stack.push(c);
  }
  return out;
}

export function topBlocks(root: AstRoot): BlockNode[] {
  return root.children;
}

/** A small deterministic generator (mulberry32). Fixed seeds give the same strings on every machine. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pieces of the hostile alphabet: delimiters, brackets, backslashes, dollars, newlines, backticks, Devanagari, joiners. */
export const FUZZ_PIECES: readonly string[] = [
  "*", "**", "***", "_", "__", "[", "]", "(", ")", "![", "](", "\\", "\\\\", "$", "$$", "`", "``", "```", "~~~", "\n", "\n\n", "  \n", "\r\n", "\r",
  "> ", ">", "- ", "* ", "+ ", "1. ", "2) ", "# ", "###### ", "####### ", "---", "***", "    ", "\t", " ", "  ",
  "\\(", "\\)", "\\[", "\\]", "[S1]", "[S12]", "[S100]", "[S", "S1]", "<script>", "</p>", "<img src=x onerror=1>", "javascript:", "data:", "http://x.y/", "alert(1)",
  "a", "b", "xyz", "5", "10", "क", "क्\u200Dष", "श्री\u200Cमान", "\u200D", "\u200C", "ं", "😀", "\u0000", "\u202E", "\u2066", "|", "\u200B",
];

export function fuzzString(rng: () => number, maxPieces: number): string {
  const n = Math.floor(rng() * maxPieces);
  let s = "";
  for (let i = 0; i < n; i++) s += FUZZ_PIECES[Math.floor(rng() * FUZZ_PIECES.length)];
  return s;
}

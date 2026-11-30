import type { AstRoot, BlockNode } from "./ast.ts";
import { countNodes, MAX_INPUT_CHARS, MAX_NODES } from "./ast.ts";
import { parseBlocks, type TopMark } from "./blocks.ts";
import { stripControls } from "./chars.ts";
import { newCtx, type ParseLimits } from "./ctx.ts";

// parseAnswer(text) is the one entry point (step 6b-5a). Any string in, a valid tree out, never throws.
//
// 1. Remove the control and bidi override characters (they never reach the tree).
// 2. Cut the input at MAX_INPUT_CHARS; the rest becomes one plain-text paragraph.
// 3. Split lines (CRLF, lone CR and LF) and parse blocks, then inlines.
// 4. If the tree would pass MAX_NODES, keep the finished blocks that fit and make the rest of the answer one plain-text paragraph.
// 5. A last-resort net: if anything below throws (it should not), the whole answer becomes one plain-text paragraph.

export type { ParseLimits };

export interface ParseStats {
  /** Characters examined, counted by every loop; tests use it to prove linear time. */
  steps: number;
  nodes: number;
  /** The input was longer than the input cap. */
  inputTruncated: boolean;
  /** The tree would have passed the node cap, so the end of the answer is plain text. */
  overflow: boolean;
  /** The last-resort net was used. A test fails when this is true. */
  crashed: boolean;
}

export const DEFAULT_LIMITS: ParseLimits = { maxInput: MAX_INPUT_CHARS, maxNodes: MAX_NODES };

function plainParagraph(text: string): BlockNode {
  return { type: "paragraph", children: [{ type: "text", text }] };
}

function splitLines(text: string): { lines: string[]; starts: number[] } {
  const lines: string[] = [];
  const starts: number[] = [];
  const n = text.length;
  let start = 0;
  let i = 0;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) {
      lines.push(text.slice(start, i));
      starts.push(start);
      if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
      i++;
      start = i;
    } else {
      i++;
    }
  }
  if (start < n) {
    lines.push(text.slice(start));
    starts.push(start);
  }
  return { lines, starts };
}

export function parseAnswerDetailed(text: string, limits: Partial<ParseLimits> = {}): { root: AstRoot; stats: ParseStats } {
  const lim: ParseLimits = { ...DEFAULT_LIMITS, ...limits };
  const raw = typeof text === "string" ? text : "";
  const clean = stripControls(raw);
  let truncated = false;
  let head = clean;
  let tail = "";
  if (clean.length > lim.maxInput) {
    let cut = lim.maxInput;
    const last = clean.charCodeAt(cut - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut--; // never split a surrogate pair
    head = clean.slice(0, cut);
    tail = clean.slice(cut);
    truncated = true;
  }
  const ctx = newCtx(lim.maxNodes - (tail.length > 0 ? 2 : 0));
  ctx.steps += raw.length; // the control-character pass
  const stats: ParseStats = { steps: 0, nodes: 0, inputTruncated: truncated, overflow: false, crashed: false };
  let children: BlockNode[] = [];
  try {
    const { lines, starts } = splitLines(head);
    ctx.steps += head.length;
    const marks: TopMark[] = [];
    const blocks = parseBlocks(lines, { depth: 0, quoteDepth: 0, listDepth: 0 }, ctx, marks);
    if (ctx.over || ctx.nodes > ctx.budget) {
      stats.overflow = true;
      // Keep the finished blocks that leave room for the plain-text tail (a paragraph and a text node).
      let keep = 0;
      while (keep < marks.length && marks[keep].nodes + 2 <= lim.maxNodes) keep++;
      const restartLine = keep < marks.length ? marks[keep].line : ctx.topStart;
      const offset = restartLine < starts.length ? starts[restartLine] : head.length;
      const rest = clean.slice(offset);
      children = blocks.slice(0, keep);
      if (rest.trim().length > 0) children.push(plainParagraph(rest));
    } else {
      children = blocks;
      if (tail.length > 0) children.push(plainParagraph(tail));
    }
  } catch {
    stats.crashed = true;
    children = clean.length > 0 ? [plainParagraph(clean)] : [];
  }
  const root: AstRoot = { type: "root", children };
  stats.steps = ctx.steps;
  stats.nodes = countNodes(root);
  return { root, stats };
}

export function parseAnswer(text: string): AstRoot {
  return parseAnswerDetailed(text).root;
}

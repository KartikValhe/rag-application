import type { BlockNode, ListItemNode, ParagraphNode } from "./ast.ts";
import { LIST_DEPTH_MAX, LIST_START_MAX, MAX_TREE_DEPTH, QUOTE_DEPTH_MAX } from "./ast.ts";
import { indentOf, isAsciiDigit, isBlankLine, stripCols, trimEndSpaces, trimStartSpaces } from "./chars.ts";
import { addNodes, type Ctx } from "./ctx.ts";
import { parseInline } from "./inline.ts";

// Block parsing: lines in, block nodes out. Containers (quotes and list items) cut their own lines out of the parent
// lines and parse them again one level down; the depth caps keep that to a few levels. Anything that is not in the
// supported subset (tables, footnotes, indented code, HTML) is left as paragraph text.

export interface BlockState {
  /** Container nodes above this point (the depth of the node that holds these blocks). */
  depth: number;
  quoteDepth: number;
  listDepth: number;
}

export interface TopMark {
  /** Index of the first line of the block. */
  line: number;
  /** Node count after the block was built. */
  nodes: number;
}

const CH_GT = 62;
const CH_BACKTICK = 96;
const CH_TILDE = 126;

// ---------------------------------------------------------------------------------------------- line classifiers

interface Fence {
  ch: number;
  len: number;
}

/** An opening code fence at the start of rest (indentation already removed). */
function fenceOpen(rest: string): Fence | null {
  const ch = rest.charCodeAt(0);
  if (ch !== CH_BACKTICK && ch !== CH_TILDE) return null;
  let n = 1;
  while (rest.charCodeAt(n) === ch) n++;
  if (n < 3) return null;
  if (ch === CH_BACKTICK && rest.indexOf("`", n) >= 0) return null; // a backtick in the info string: inline code, not a fence
  return { ch, len: n };
}

function isFenceClose(line: string, fence: Fence): boolean {
  const ind = indentOf(line);
  if (ind.cols >= 4) return false;
  let k = ind.idx;
  while (line.charCodeAt(k) === fence.ch) k++;
  if (k - ind.idx < fence.len) return false;
  while (k < line.length) {
    const c = line.charCodeAt(k);
    if (c !== 32 && c !== 9) return false;
    k++;
  }
  return true;
}

/** Follows fences line by line, so a container knows whether it is inside a code block. */
class FenceTracker {
  fence: Fence | null = null;
  get inFence(): boolean {
    return this.fence !== null;
  }
  feed(line: string): void {
    if (this.fence) {
      if (isFenceClose(line, this.fence)) this.fence = null;
      return;
    }
    const ind = indentOf(line);
    if (ind.cols < 4) this.fence = fenceOpen(line.slice(ind.idx));
  }
}

function atxHeading(rest: string): { level: number; text: string } | null {
  let k = 0;
  while (rest.charCodeAt(k) === 35) k++;
  if (k === 0 || k > 6) return null;
  if (k < rest.length) {
    const c = rest.charCodeAt(k);
    if (c !== 32 && c !== 9) return null;
  }
  let text = trimEndSpaces(trimStartSpaces(rest.slice(k)));
  // a closing run of hashes, when a space (or nothing) comes before it
  let b = text.length;
  while (b > 0 && text.charCodeAt(b - 1) === 35) b--;
  if (b < text.length && (b === 0 || text.charCodeAt(b - 1) === 32 || text.charCodeAt(b - 1) === 9)) text = trimEndSpaces(text.slice(0, b));
  if (text.length === 0) return null;
  return { level: k, text };
}

function isHr(rest: string): boolean {
  const c = rest.charCodeAt(0);
  if (c !== 45 && c !== 42 && c !== 95) return false;
  let count = 0;
  for (let i = 0; i < rest.length; i++) {
    const d = rest.charCodeAt(i);
    if (d === c) count++;
    else if (d !== 32 && d !== 9) return false;
  }
  return count >= 3;
}

interface Marker {
  indent: number;
  ordered: boolean;
  num: number;
  /** Column where the item text starts. */
  contentCols: number;
  content: string;
}

interface MarkerAt {
  ordered: boolean;
  num: number;
  contentIdx: number;
  contentCols: number;
}

/** A list marker at idx (a bullet, or 1 to 9 digits and a dot or bracket), followed by a space, a tab or the end. */
function markerAt(line: string, idx: number, cols: number): MarkerAt | null {
  const len = line.length;
  if (idx >= len) return null;
  const c = line.charCodeAt(idx);
  let p: number;
  let ordered = false;
  let num = 0;
  if (c === 45 || c === 42 || c === 43) {
    p = idx + 1;
  } else if (isAsciiDigit(c)) {
    let q = idx;
    while (q < len && q - idx < 10 && isAsciiDigit(line.charCodeAt(q))) q++;
    if (q - idx > 9) return null;
    const d = line.charCodeAt(q);
    if (d !== 46 && d !== 41) return null;
    ordered = true;
    num = parseInt(line.slice(idx, q), 10);
    p = q + 1;
  } else {
    return null;
  }
  if (p < len) {
    const w = line.charCodeAt(p);
    if (w !== 32 && w !== 9) return null;
  }
  let q2 = p;
  while (q2 < len && (line.charCodeAt(q2) === 32 || line.charCodeAt(q2) === 9)) q2++;
  const run = q2 - p;
  const markerCols = p - idx;
  if (q2 >= len) return { ordered, num, contentIdx: len, contentCols: cols + markerCols + 1 };
  const pad = run >= 5 ? 1 : run;
  return { ordered, num, contentIdx: p + pad, contentCols: cols + markerCols + pad };
}

function markerInfo(line: string, ind: { cols: number; idx: number }): Marker | null {
  const r = markerAt(line, ind.idx, ind.cols);
  if (!r) return null;
  return { indent: ind.cols, ordered: r.ordered, num: r.num, contentCols: r.contentCols, content: line.slice(r.contentIdx) };
}

/** Remove every list marker at the start of the text ("- - x" gives "x"). One slice at the end. */
function skipLeadingMarkers(ctx: Ctx, text: string): string {
  let idx = 0;
  for (;;) {
    ctx.steps++;
    let p = idx;
    while (p < text.length && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) p++;
    const r = markerAt(text, p, 0);
    if (!r) break;
    idx = r.contentIdx;
  }
  return idx === 0 ? text : text.slice(idx);
}

/** Can this line interrupt a paragraph? (A fence, heading, divider, quote, or a list marker that starts a real list.) */
function interrupts(line: string): boolean {
  const ind = indentOf(line);
  if (ind.cols >= 4) return false;
  const rest = line.slice(ind.idx);
  if (rest.length === 0) return false;
  if (fenceOpen(rest) || atxHeading(rest) || isHr(rest)) return true;
  if (rest.charCodeAt(0) === CH_GT) return true;
  const m = markerAt(line, ind.idx, ind.cols);
  if (m && m.contentIdx < line.length && !isBlankLine(line.slice(m.contentIdx)) && (!m.ordered || m.num === 1)) return true;
  return false;
}

/** Remove one quote marker (and one space after it) from a line that starts with one. */
function stripOneQuote(line: string, idx: number): string {
  let p = idx + 1;
  const c = line.charCodeAt(p);
  if (c === 32 || c === 9) p++;
  return line.slice(p);
}

/** Remove every quote marker at the start of a line. No slicing in the loop, so a line of markers stays linear. */
function stripAllQuotes(line: string): string {
  let pos = 0;
  let did = false;
  for (;;) {
    let p = pos;
    let cols = 0;
    while (p < line.length && cols < 4) {
      const c = line.charCodeAt(p);
      if (c === 32) cols++;
      else if (c === 9) cols += 4 - (cols % 4);
      else break;
      p++;
    }
    if (cols >= 4 || line.charCodeAt(p) !== CH_GT) break;
    p++;
    const c = line.charCodeAt(p);
    if (c === 32 || c === 9) p++;
    pos = p;
    did = true;
  }
  return did ? line.slice(pos) : line;
}

// ---------------------------------------------------------------------------------------------- block builders

function paragraphFrom(lines: string[], st: BlockState, ctx: Ctx): ParagraphNode | null {
  const parts: string[] = [];
  for (let k = 0; k < lines.length; k++) {
    let ln = trimStartSpaces(lines[k]);
    if (k === lines.length - 1) ln = trimEndSpaces(ln);
    parts.push(ln);
  }
  const text = parts.join("\n");
  if (text.length === 0) return null;
  const children = parseInline(text, ctx, MAX_TREE_DEPTH - (st.depth + 1));
  if (children.length === 0) return null;
  addNodes(ctx, 1);
  return { type: "paragraph", children };
}

interface Built {
  node: BlockNode | null;
  next: number;
}

function parseParagraph(L: string[], i: number, st: BlockState, ctx: Ctx): Built {
  const lines: string[] = [L[i]];
  let j = i + 1;
  while (j < L.length) {
    ctx.steps++;
    const ln = L[j];
    if (isBlankLine(ln) || interrupts(ln)) break;
    lines.push(ln);
    j++;
  }
  return { node: paragraphFrom(lines, st, ctx), next: j };
}

function parseFence(L: string[], i: number, fence: Fence, indentCols: number, ctx: Ctx): Built {
  const content: string[] = [];
  let j = i + 1;
  let closed = false;
  while (j < L.length) {
    ctx.steps++;
    if (isFenceClose(L[j], fence)) {
      closed = true;
      j++;
      break;
    }
    content.push(stripCols(L[j], indentCols));
    j++;
  }
  addNodes(ctx, 1);
  return { node: { type: "codeBlock", text: content.join("\n"), open: !closed }, next: j };
}

function parseQuote(L: string[], i: number, st: BlockState, ctx: Ctx): Built {
  const flatten = st.quoteDepth + 1 >= QUOTE_DEPTH_MAX; // markers inside the last allowed quote are dropped, not nested
  const inner: string[] = [];
  const tracker = new FenceTracker();
  let j = i;
  while (j < L.length) {
    ctx.steps++;
    const line = L[j];
    const ind = indentOf(line);
    if (ind.cols < 4 && line.charCodeAt(ind.idx) === CH_GT) {
      let content = stripOneQuote(line, ind.idx);
      if (flatten) content = stripAllQuotes(content);
      inner.push(content);
      tracker.feed(content);
      j++;
      continue;
    }
    if (isBlankLine(line)) break;
    // a line without a marker continues the quoted paragraph (lazy continuation)
    if (inner.length > 0 && !isBlankLine(inner[inner.length - 1]) && !tracker.inFence && !interrupts(line)) {
      inner.push(trimStartSpaces(line));
      j++;
      continue;
    }
    break;
  }
  const children = parseBlocks(inner, { depth: st.depth + 1, quoteDepth: st.quoteDepth + 1, listDepth: st.listDepth }, ctx);
  addNodes(ctx, 1);
  return { node: { type: "blockquote", children }, next: j };
}

function parseList(L: string[], i: number, st: BlockState, ctx: Ctx, first: Marker): Built {
  const ordered = first.ordered;
  // The last allowed list level: a marker inside it is a new item of the same list, not a deeper list.
  const atCap = st.listDepth + 1 >= LIST_DEPTH_MAX;
  const start = ordered ? Math.min(first.num, LIST_START_MAX) : 1;
  const items: ListItemNode[] = [];
  let m: Marker = first;
  let j = i;
  for (;;) {
    ctx.steps++;
    if (ctx.over) break;
    const content = atCap ? skipLeadingMarkers(ctx, m.content) : m.content;
    const lines: string[] = [content];
    const tracker = new FenceTracker();
    tracker.feed(content);
    const contentOffset = m.contentCols;
    const markerIndent = m.indent;
    j++;
    let sibling: Marker | null = null;
    while (j < L.length) {
      ctx.steps++;
      let line = L[j];
      let blanks = 0;
      if (isBlankLine(line)) {
        let k = j + 1;
        while (k < L.length && isBlankLine(L[k])) {
          k++;
          ctx.steps++;
        }
        if (k >= L.length) {
          j = k;
          break;
        }
        blanks = k - j;
        j = k;
        line = L[j];
      }
      const ind = indentOf(line);
      let kind: "content" | "sibling" | "lazy" | "end";
      let mk: Marker | null = null;
      if (tracker.inFence) {
        kind = ind.cols >= contentOffset ? "content" : "end";
      } else {
        if (atCap || ind.cols < contentOffset) {
          mk = markerInfo(line, ind);
          if (mk && isHr(line.slice(ind.idx))) mk = null;
        }
        if (atCap && mk) kind = "sibling";
        else if (ind.cols >= contentOffset) kind = "content";
        else if (mk) {
          if (ind.cols - markerIndent >= 2) kind = "content"; // a nested list written with less indentation than the text offset
          else if (mk.ordered === ordered) kind = "sibling";
          else kind = "end";
        } else if (blanks > 0 || interrupts(line)) kind = "end";
        else kind = "lazy";
      }
      if (kind === "sibling") {
        sibling = mk;
        break;
      }
      if (kind === "end") break;
      for (let b = 0; b < blanks; b++) lines.push("");
      if (kind === "content") {
        const stripped = stripCols(line, Math.min(ind.cols, contentOffset));
        lines.push(stripped);
        tracker.feed(stripped);
      } else {
        lines.push(trimStartSpaces(line));
      }
      j++;
    }
    const children = parseBlocks(lines, { depth: st.depth + 2, quoteDepth: st.quoteDepth, listDepth: st.listDepth + 1 }, ctx);
    addNodes(ctx, 1);
    items.push({ type: "listItem", children });
    if (!sibling) break;
    m = sibling;
  }
  addNodes(ctx, 1);
  return { node: { type: "list", ordered, start, children: items }, next: j };
}

/**
 * Parse lines into blocks. When marks is given (the top level), the start line and node count of every finished block
 * are recorded, so a caller can cut the answer at a block boundary.
 */
export function parseBlocks(L: string[], st: BlockState, ctx: Ctx, marks?: TopMark[]): BlockNode[] {
  const out: BlockNode[] = [];
  let i = 0;
  while (i < L.length) {
    ctx.steps++;
    if (ctx.over) break;
    const line = L[i];
    if (isBlankLine(line)) {
      i++;
      continue;
    }
    if (marks) ctx.topStart = i;
    const startLine = i;
    const ind = indentOf(line);
    let built: Built | null = null;
    if (ind.cols < 4) {
      const rest = line.slice(ind.idx);
      const fence = fenceOpen(rest);
      if (fence) {
        built = parseFence(L, i, fence, ind.cols, ctx);
      } else {
        const h = atxHeading(rest);
        if (h) {
          const children = parseInline(h.text, ctx, MAX_TREE_DEPTH - (st.depth + 1));
          addNodes(ctx, 1);
          built = { node: { type: "heading", level: Math.min(h.level, 3) as 1 | 2 | 3, children }, next: i + 1 };
        } else if (isHr(rest)) {
          addNodes(ctx, 1);
          built = { node: { type: "divider" }, next: i + 1 };
        } else if (rest.charCodeAt(0) === CH_GT) {
          if (st.quoteDepth >= QUOTE_DEPTH_MAX || st.depth > MAX_TREE_DEPTH - 2) {
            // no deeper quote: drop the markers and read the line again as an ordinary line
            L[i] = stripAllQuotes(line);
            continue;
          }
          built = parseQuote(L, i, st, ctx);
        } else {
          const mk = markerInfo(line, ind);
          if (mk && st.listDepth < LIST_DEPTH_MAX && st.depth <= MAX_TREE_DEPTH - 3) built = parseList(L, i, st, ctx, mk);
        }
      }
    }
    if (built === null) built = parseParagraph(L, i, st, ctx);
    if (built.node) {
      out.push(built.node);
      if (marks) marks.push({ line: startLine, nodes: ctx.nodes });
    }
    i = Math.max(built.next, i + 1);
  }
  return out;
}

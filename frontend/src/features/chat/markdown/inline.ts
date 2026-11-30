import type { InlineNode } from "./ast.ts";
import { DISPLAY_MATH_MAX, INLINE_MATH_MAX, LINK_TARGET_MAX } from "./ast.ts";
import { codePointAt, codePointBefore, isDigitCode, isWordCodePoint, isWsCode } from "./chars.ts";
import { addNodes, type Ctx } from "./ctx.ts";

// Inline parsing: the text of one paragraph or heading becomes a list of inline nodes.
//
// One left-to-right scan makes a flat list of tokens (text, finished nodes, emphasis delimiter runs). Code spans, math
// and citation tokens are taken whole in that scan, so nothing inside them is ever read as emphasis. A second step
// pairs the delimiter runs with a stack and builds the nodes. Everything is linear: every search for a closing
// delimiter remembers its last answer (Finder), so a closer is never looked for twice from the same area.

/** Link and image texts nest at most this deep (a link text is scanned again inside its outer link). */
const MAX_LINK_NEST = 6;
/** One delimiter run opens or closes at most this many emphasis nodes. */
const MAX_EVENTS = 8;

const CH_BACKSLASH = 92;
const CH_BACKTICK = 96;
const CH_DOLLAR = 36;
const CH_STAR = 42;
const CH_UNDERSCORE = 95;
const CH_OPEN_BRACKET = 91;
const CH_CLOSE_BRACKET = 93;
const CH_OPEN_PAREN = 40;
const CH_CLOSE_PAREN = 41;
const CH_BANG = 33;
const CH_NEWLINE = 10;

interface Match {
  id: number;
  strong: boolean;
  used: number;
  ch: string;
}

interface Delim {
  k: "d";
  ch: string;
  count: number;
  canOpen: boolean;
  canClose: boolean;
  openUsed: number;
  closeUsed: number;
  openEv: Match[];
  closeEv: Match[];
  idx: number;
}

type Tok = { k: "t"; s: string } | { k: "n"; node: InlineNode } | Delim;

/** Next index at or after a query where a predicate holds. Fast for queries that never go backwards. */
class Finder {
  private from = 0;
  private idx = -2; // -2: nothing remembered yet; -1: nothing found
  private readonly n: number;
  private readonly pred: (i: number) => boolean;
  private readonly ctx: Ctx;
  constructor(n: number, pred: (i: number) => boolean, ctx: Ctx) {
    this.n = n;
    this.pred = pred;
    this.ctx = ctx;
  }
  next(q: number): number {
    if (this.idx !== -2 && q >= this.from && (this.idx === -1 || q <= this.idx)) return this.idx;
    let i = q;
    while (i < this.n) {
      this.ctx.steps++;
      if (this.pred(i)) {
        this.from = q;
        this.idx = i;
        return i;
      }
      i++;
    }
    this.from = q;
    this.idx = -1;
    return -1;
  }
}

interface Scan {
  s: string;
  n: number;
  ctx: Ctx;
  toks: Tok[];
  parenClose: Finder; // \)
  bracketClose: Finder; // \]
  doubleDollar: Finder; // $$
  anyDollar: Finder; // an unescaped $
  runs: Map<number, number[]> | null; // backtick runs by length
  runPtr: Map<number, number>;
  closeBr: Int32Array | null;
  closeParen: Int32Array | null;
  /** Whether the text holds "](" at all (checked once; without it no link can exist). */
  hasLinkSyntax: boolean | null;
}

function newScan(s: string, ctx: Ctx): Scan {
  const n = s.length;
  return {
    s,
    n,
    ctx,
    toks: [],
    parenClose: new Finder(n, (i) => s.charCodeAt(i) === CH_BACKSLASH && s.charCodeAt(i + 1) === CH_CLOSE_PAREN, ctx),
    bracketClose: new Finder(n, (i) => s.charCodeAt(i) === CH_BACKSLASH && s.charCodeAt(i + 1) === CH_CLOSE_BRACKET, ctx),
    doubleDollar: new Finder(n, (i) => s.charCodeAt(i) === CH_DOLLAR && s.charCodeAt(i + 1) === CH_DOLLAR, ctx),
    anyDollar: new Finder(n, (i) => s.charCodeAt(i) === CH_DOLLAR && (i === 0 || s.charCodeAt(i - 1) !== CH_BACKSLASH), ctx),
    runs: null,
    runPtr: new Map(),
    closeBr: null,
    closeParen: null,
    hasLinkSyntax: null,
  };
}

function pushText(sc: Scan, str: string): void {
  if (str.length === 0) return;
  const last = sc.toks[sc.toks.length - 1];
  if (last && last.k === "t") last.s += str;
  else sc.toks.push({ k: "t", s: str });
}

function pushNode(sc: Scan, node: InlineNode): void {
  sc.toks.push({ k: "n", node });
}

// ---------------------------------------------------------------------------------------------- backtick runs

function ensureRuns(sc: Scan): Map<number, number[]> {
  if (sc.runs) return sc.runs;
  const runs = new Map<number, number[]>();
  const { s, n, ctx } = sc;
  let i = 0;
  while (i < n) {
    ctx.steps++;
    if (s.charCodeAt(i) === CH_BACKTICK) {
      let j = i;
      while (j < n && s.charCodeAt(j) === CH_BACKTICK) {
        j++;
        ctx.steps++;
      }
      const arr = runs.get(j - i);
      if (arr) arr.push(i);
      else runs.set(j - i, [i]);
      i = j;
    } else {
      i++;
    }
  }
  sc.runs = runs;
  return runs;
}

/** Start of the next run of exactly len backticks that starts at or after from, or -1. */
function nextRun(sc: Scan, len: number, from: number): number {
  const arr = ensureRuns(sc).get(len);
  if (!arr) return -1;
  let p = sc.runPtr.get(len) ?? 0;
  while (p < arr.length && arr[p] < from) {
    p++;
    sc.ctx.steps++;
  }
  sc.runPtr.set(len, p);
  return p < arr.length ? arr[p] : -1;
}

// ---------------------------------------------------------------------------------------------- bracket matching

/** Match every [ with its ] and every ( with its ) once for the whole text (escaped characters are skipped). */
function ensureMatches(sc: Scan): boolean {
  if (sc.closeBr) return true;
  if (sc.hasLinkSyntax === null) {
    sc.hasLinkSyntax = sc.s.includes("](");
    sc.ctx.steps += sc.n;
  }
  if (!sc.hasLinkSyntax) return false;
  const { s, n, ctx } = sc;
  const closeBr = new Int32Array(n).fill(-1);
  const closeParen = new Int32Array(n).fill(-1);
  const brackets: number[] = [];
  const parens: number[] = [];
  for (let i = 0; i < n; i++) {
    ctx.steps++;
    const c = s.charCodeAt(i);
    if (c === CH_BACKSLASH) {
      i++;
      continue;
    }
    if (c === CH_OPEN_BRACKET) brackets.push(i);
    else if (c === CH_CLOSE_BRACKET) {
      const open = brackets.pop();
      if (open !== undefined) closeBr[open] = i;
    } else if (c === CH_OPEN_PAREN) parens.push(i);
    else if (c === CH_CLOSE_PAREN) {
      const open = parens.pop();
      if (open !== undefined) closeParen[open] = i;
    }
  }
  sc.closeBr = closeBr;
  sc.closeParen = closeParen;
  return true;
}

/** A link or image whose [ is at open: the index of its ] and the index after its closing ), or null. */
function linkSpan(sc: Scan, open: number, hi: number, depth: number): { close: number; end: number } | null {
  if (depth >= MAX_LINK_NEST) return null;
  if (!ensureMatches(sc)) return null;
  const closeBr = sc.closeBr as Int32Array;
  const closeParen = sc.closeParen as Int32Array;
  const close = closeBr[open];
  if (close < 0 || close >= hi) return null;
  const p = close + 1;
  if (p >= hi || sc.s.charCodeAt(p) !== CH_OPEN_PAREN) return null;
  const e = closeParen[p];
  if (e < 0 || e >= hi) return null;
  if (e - p - 1 > LINK_TARGET_MAX) return null;
  return { close, end: e + 1 };
}

// ---------------------------------------------------------------------------------------------- citations and maths

/** [S1] to [S99] at index i (exactly this shape): the number and the length of the token, or null. */
function citeAt(s: string, i: number, hi: number): { n: number; len: number } | null {
  if (s.charCodeAt(i + 1) !== 83) return null; // S
  const d1 = s.charCodeAt(i + 2);
  if (d1 < 49 || d1 > 57) return null; // 1 to 9
  const c3 = s.charCodeAt(i + 3);
  if (c3 === CH_CLOSE_BRACKET && i + 3 < hi) return { n: d1 - 48, len: 4 };
  if (c3 >= 48 && c3 <= 57 && s.charCodeAt(i + 4) === CH_CLOSE_BRACKET && i + 4 < hi) return { n: (d1 - 48) * 10 + (c3 - 48), len: 5 };
  return null;
}

function hasNonWs(s: string, a: number, b: number): boolean {
  for (let i = a; i < b; i++) if (!isWsCode(s.charCodeAt(i))) return true;
  return false;
}

/** Try a math span between a two-character opener at i and a closer found by finder. Returns the index after it, or -1. */
function tryMathPair(sc: Scan, i: number, hi: number, finder: Finder, closerLen: number, cap: number, display: boolean): number {
  const from = i + 2;
  const k = finder.next(from);
  if (k < 0 || k + closerLen > hi) return -1;
  const len = k - from;
  if (len === 0 || len > cap || !hasNonWs(sc.s, from, k)) return -1;
  pushNode(sc, { type: "math", text: sc.s.slice(from, k), display });
  return k + closerLen;
}

/** Single-dollar math: the pandoc rule. Returns the index after the closing dollar, or -1. */
function tryDollar(sc: Scan, i: number, hi: number): number {
  const { s } = sc;
  const next = i + 1 < hi ? s.charCodeAt(i + 1) : -1;
  if (next < 0 || isWsCode(next) || next === CH_DOLLAR) return -1;
  const k = sc.anyDollar.next(i + 1);
  if (k < 0 || k >= hi) return -1;
  if (isWsCode(s.charCodeAt(k - 1))) return -1;
  const after = k + 1 < sc.n ? s.charCodeAt(k + 1) : -1;
  if (after === CH_DOLLAR || (after >= 0 && isDigitCode(after))) return -1;
  const len = k - (i + 1);
  if (len > INLINE_MATH_MAX) return -1;
  pushNode(sc, { type: "math", text: s.slice(i + 1, k), display: false });
  return k + 1;
}

// ---------------------------------------------------------------------------------------------- the scan

function scanRange(sc: Scan, lo: number, hi: number, depth: number): void {
  const { s, ctx } = sc;
  let i = lo;
  let lit = lo; // start of the literal text that has not been pushed yet
  const flush = (end: number): void => {
    if (end > lit) pushText(sc, s.slice(lit, end));
  };
  while (i < hi) {
    ctx.steps++;
    const c = s.charCodeAt(i);

    if (c === CH_BACKSLASH) {
      const next = i + 1 < hi ? s.charCodeAt(i + 1) : -1;
      if (next === 40 || next === CH_OPEN_BRACKET) {
        const display = next === CH_OPEN_BRACKET;
        flush(i);
        const before = sc.toks.length;
        const end = display
          ? tryMathPair(sc, i, hi, sc.bracketClose, 2, DISPLAY_MATH_MAX, true)
          : tryMathPair(sc, i, hi, sc.parenClose, 2, INLINE_MATH_MAX, false);
        if (end >= 0) {
          i = end;
          lit = i;
        } else {
          sc.toks.length = before;
          lit = i; // the opener stays literal text
          i += 2;
        }
        continue;
      }
      if (next === CH_STAR || next === CH_UNDERSCORE || next === CH_BACKTICK || next === CH_DOLLAR) {
        flush(i);
        pushText(sc, s[i + 1]);
        i += 2;
        lit = i;
        continue;
      }
      if (next === CH_BACKSLASH) {
        i += 2;
        continue;
      }
      if (next === CH_NEWLINE) {
        flush(i);
        pushNode(sc, { type: "br" });
        i += 2;
        lit = i;
        continue;
      }
      i++;
      continue;
    }

    if (c === CH_BACKTICK) {
      let j = i;
      while (j < hi && s.charCodeAt(j) === CH_BACKTICK) {
        j++;
        ctx.steps++;
      }
      const len = j - i;
      const closer = nextRun(sc, len, j);
      if (closer >= 0 && closer + len <= hi) {
        let code = s.slice(j, closer).replace(/\n/g, " ");
        if (code.length >= 2 && code.charCodeAt(0) === 32 && code.charCodeAt(code.length - 1) === 32 && /[^ ]/.test(code)) code = code.slice(1, -1);
        flush(i);
        pushNode(sc, { type: "code", text: code });
        i = closer + len;
        lit = i;
      } else {
        i = j; // an unclosed run stays literal text
      }
      continue;
    }

    if (c === CH_DOLLAR) {
      if (i + 1 < hi && s.charCodeAt(i + 1) === CH_DOLLAR) {
        flush(i);
        const before = sc.toks.length;
        const end = tryMathPair(sc, i, hi, sc.doubleDollar, 2, DISPLAY_MATH_MAX, true);
        if (end >= 0) {
          i = end;
          lit = i;
        } else {
          sc.toks.length = before;
          lit = i;
          i++; // one dollar stays text; the next one is looked at on its own
        }
        continue;
      }
      flush(i);
      const before = sc.toks.length;
      const end = tryDollar(sc, i, hi);
      if (end >= 0) {
        i = end;
        lit = i;
      } else {
        sc.toks.length = before;
        lit = i;
        i++;
      }
      continue;
    }

    if (c === CH_OPEN_BRACKET || (c === CH_BANG && i + 1 < hi && s.charCodeAt(i + 1) === CH_OPEN_BRACKET)) {
      const open = c === CH_BANG ? i + 1 : i;
      const span = linkSpan(sc, open, hi, depth);
      if (span) {
        flush(i);
        scanRange(sc, open + 1, span.close, depth + 1); // the text stays, the target is dropped
        i = span.end;
        lit = i;
        continue;
      }
      if (c === CH_OPEN_BRACKET) {
        const cite = citeAt(s, i, hi);
        if (cite) {
          flush(i);
          pushNode(sc, { type: "cite", n: cite.n });
          i += cite.len;
          lit = i;
          continue;
        }
      }
      i++;
      continue;
    }

    if (c === CH_STAR || c === CH_UNDERSCORE) {
      let j = i;
      while (j < hi && s.charCodeAt(j) === c) {
        j++;
        ctx.steps++;
      }
      const prev = codePointBefore(s, i);
      const next = codePointAt(s, j);
      const wsPrev = prev < 0 || isWsCode(prev);
      const wsNext = next < 0 || isWsCode(next);
      let canOpen = !wsNext;
      let canClose = !wsPrev;
      if (c === CH_UNDERSCORE) {
        canOpen = canOpen && !isWordCodePoint(prev);
        canClose = canClose && !isWordCodePoint(next);
      }
      if (canOpen || canClose) {
        flush(i);
        sc.toks.push({ k: "d", ch: s[i], count: j - i, canOpen, canClose, openUsed: 0, closeUsed: 0, openEv: [], closeEv: [], idx: 0 });
        lit = j;
      }
      i = j;
      continue;
    }

    if (c === CH_NEWLINE) {
      let sp = 0;
      while (i - sp - 1 >= lit && s.charCodeAt(i - sp - 1) === 32) {
        sp++;
        ctx.steps++;
      }
      if (sp >= 2) {
        flush(i - sp);
        pushNode(sc, { type: "br" });
        i++;
        lit = i;
      } else if (sp === 1) {
        flush(i - 1);
        pushText(sc, "\n");
        i++;
        lit = i;
      } else {
        i++;
      }
      continue;
    }

    i++;
  }
  flush(hi);
}

// ---------------------------------------------------------------------------------------------- emphasis pairing

function matchEmphasis(toks: Tok[], ctx: Ctx): void {
  const stacks: Record<string, Delim[]> = { "*": [], _: [] };
  let nextId = 0;
  for (let ti = 0; ti < toks.length; ti++) {
    const t = toks[ti];
    if (t.k !== "d") continue;
    ctx.steps++;
    t.idx = ti;
    const stack = stacks[t.ch];
    const other = stacks[t.ch === "*" ? "_" : "*"];
    if (t.canClose) {
      while (t.count - t.openUsed - t.closeUsed > 0 && stack.length > 0 && t.closeEv.length < MAX_EVENTS) {
        ctx.steps++;
        const op = stack[stack.length - 1];
        const opRem = op.count - op.openUsed - op.closeUsed;
        if (opRem <= 0 || op.openEv.length >= MAX_EVENTS) {
          stack.pop();
          continue;
        }
        const rem = t.count - t.openUsed - t.closeUsed;
        // A closer must be at least as long as the opener it meets: "**x*" is not closed yet.
        if (rem < opRem) break;
        const used = opRem >= 2 ? 2 : 1;
        const m: Match = { id: nextId++, strong: used === 2, used, ch: t.ch };
        op.openEv.push(m);
        op.openUsed += used;
        t.closeEv.push(m);
        t.closeUsed += used;
        // Anything opened between the pair can no longer be closed.
        while (other.length > 0 && other[other.length - 1].idx > op.idx) {
          other.pop();
          ctx.steps++;
        }
        if (op.count - op.openUsed - op.closeUsed <= 0) stack.pop();
      }
    }
    if (t.canOpen && t.count - t.openUsed - t.closeUsed > 0) stack.push(t);
  }
}

interface Frame {
  kind: "root" | "strong" | "em";
  id: number;
  kids: InlineNode[];
}

function build(sc: Scan, inlineBudget: number): InlineNode[] {
  const { ctx, toks } = sc;
  matchEmphasis(toks, ctx);
  const frames: Frame[] = [{ kind: "root", id: -1, kids: [] }];
  const refused = new Set<number>();
  const top = (): Frame => frames[frames.length - 1];

  const text = (str: string): void => {
    if (str.length === 0) return;
    const kids = top().kids;
    const last = kids[kids.length - 1];
    if (last && last.type === "text") {
      last.text += str;
    } else {
      kids.push({ type: "text", text: str });
      addNodes(ctx, 1);
    }
  };
  const popFrame = (): void => {
    const f = frames.pop() as Frame;
    if (f.kind === "root") return;
    top().kids.push({ type: f.kind, children: f.kids });
    addNodes(ctx, 1);
  };
  const open = (m: Match): void => {
    if (frames.length - 1 >= inlineBudget) {
      refused.add(m.id);
      text(m.ch.repeat(m.used));
      return;
    }
    frames.push({ kind: m.strong ? "strong" : "em", id: m.id, kids: [] });
  };
  const close = (m: Match): void => {
    if (refused.has(m.id)) {
      text(m.ch.repeat(m.used));
      return;
    }
    let k = frames.length - 1;
    while (k > 0 && frames[k].id !== m.id) k--;
    if (k === 0) {
      text(m.ch.repeat(m.used));
      return;
    }
    while (frames.length - 1 > k) popFrame();
    popFrame();
  };

  for (const t of toks) {
    if (ctx.over) break;
    ctx.steps++;
    if (t.k === "t") {
      text(t.s);
    } else if (t.k === "n") {
      top().kids.push(t.node);
      addNodes(ctx, 1);
    } else {
      for (const m of t.closeEv) close(m);
      const literal = t.count - t.openUsed - t.closeUsed;
      if (literal > 0) text(t.ch.repeat(literal));
      for (let q = t.openEv.length - 1; q >= 0; q--) open(t.openEv[q]);
    }
  }
  while (frames.length > 1) popFrame();
  return frames[0].kids;
}

/**
 * Parse the text of one paragraph or heading. inlineBudget is how many strong or em nodes may nest here (the tree depth
 * cap minus the depth of the paragraph); a deeper pair stays literal text.
 */
export function parseInline(src: string, ctx: Ctx, inlineBudget: number): InlineNode[] {
  if (src.length === 0) return [];
  const sc = newScan(src, ctx);
  scanRange(sc, 0, src.length, 0);
  return build(sc, Math.max(0, inlineBudget));
}

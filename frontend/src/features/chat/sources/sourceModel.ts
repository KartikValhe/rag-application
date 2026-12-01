// The plain data behind the sources panel (step 6b-8). Pure TypeScript: no React, no DOM, no network, no storage, no logging.
//
// Everything in a citation comes from an uploaded document and is UNTRUSTED text. This file turns the citations array of one answer
// into a short, clean list of entries the panel can draw as plain text nodes. It keeps only what the panel shows (a number, a title,
// a location, a snippet); every other field of a citation is dropped here, so no component can reach it.
import type { Citation } from "../api/chatSchemas.ts";

/** At most this many sources are shown for one answer (the server sends at most 6 per question; 10 leaves room). */
export const MAX_SOURCES = 10;
/** A snippet shows at most this many characters (counted as visible characters), then an ellipsis added here. */
export const SNIPPET_MAX_CHARS = 400;
/** A title or a heading path shows at most this many characters, then an ellipsis. */
export const TITLE_MAX_CHARS = 200;
export const HEADING_MAX_CHARS = 200;
/** The fixed separator of a heading path: a single right-pointing angle quotation mark, with a space on each side. */
export const HEADING_SEPARATOR = " " + String.fromCharCode(0x203a) + " ";
export const ELLIPSIS = String.fromCharCode(0x2026);
/** The longest label number the answer parser accepts is S99. */
export const MAX_LABEL_NUMBER = 99;

/** How much raw text is looked at before cutting (a cheap bound, so a huge hostile string costs a fixed amount of work). */
const SCAN_FACTOR = 6;

// Characters that become a plain space: the control characters (tab, line feed, the rest of C0 and C1), no-break space, and the
// line and paragraph separators.
function isSpaceLike(c: number): boolean {
  return c <= 0x20 || (c >= 0x7f && c <= 0xa0) || c === 0x2028 || c === 0x2029;
}
// Characters that are removed: bidirectional overrides and isolates (they can make text read in a different order than it is
// written), the zero-width space, the byte order mark. The zero-width joiner and non-joiner (200C, 200D) are KEPT: Devanagari
// needs them.
function isRemoved(c: number): boolean {
  return c === 0x200b || c === 0x200e || c === 0x200f || c === 0x061c || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff;
}

type SegmenterCtor = new (locale?: string, options?: { granularity: "grapheme" }) => { segment(text: string): Iterable<{ segment: string }> };

/** The first `max` visible characters of `text` (grapheme clusters when the browser can count them, else code points). */
function firstChars(text: string, max: number): { head: string; more: boolean } {
  const Segmenter = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
  const parts: string[] = [];
  let more = false;
  if (typeof Segmenter === "function") {
    for (const part of new Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
      if (parts.length >= max) {
        more = true;
        break;
      }
      parts.push(part.segment);
    }
  } else {
    for (const ch of text) {
      if (parts.length >= max) {
        more = true;
        break;
      }
      parts.push(ch);
    }
  }
  return { head: parts.join(""), more };
}

/**
 * Display text from untrusted text: control characters and line breaks become one space, runs of spaces collapse, direction
 * overrides and zero-width spaces are removed, and the result is cut to `max` visible characters with an ellipsis added HERE
 * (the data never carries one). Anything that is not a string gives "".
 */
export function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== "string" || raw.length === 0 || max < 1) return "";
  const limit = max * SCAN_FACTOR;
  const cut = raw.length > limit;
  const source = cut ? raw.slice(0, limit) : raw;
  let out = "";
  let pendingSpace = false;
  for (let i = 0; i < source.length; i++) {
    const c = source.charCodeAt(i);
    if (isRemoved(c)) continue;
    if (isSpaceLike(c)) {
      pendingSpace = out.length > 0;
      continue;
    }
    if (pendingSpace) {
      out += " ";
      pendingSpace = false;
    }
    out += source[i];
  }
  const { head, more } = firstChars(out, max);
  return more || cut ? head.trimEnd() + ELLIPSIS : head;
}

/** The number of a label "S1" to "S99" (exactly this shape), else null. "S0", "S01", "s1", " S1", "S100" and "X1" give null. */
export function labelNumber(label: unknown): number | null {
  if (typeof label !== "string") return null;
  const m = /^S([1-9][0-9]?)$/.exec(label);
  return m ? Number(m[1]) : null;
}

/** A page or slide number: a whole number of at least 1, else null. */
function pageNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 1_000_000 ? value : null;
}

export type SourceLocation =
  | { kind: "page" | "slide"; start: number; end: number | null }
  | { kind: "section"; path: string }
  | { kind: "none" };

/** One source as the panel draws it. Plain strings and numbers only. */
export interface SourceEntry {
  /** The number of the label: S2 gives 2. */
  n: number;
  title: string;
  location: SourceLocation;
  snippet: string;
}

/**
 * What the contract says about where in the document a passage is. A page or slide: its number, and the last number of a range.
 * A section: the heading path, split on ">" and joined again with the fixed separator. Any other kind, or a kind with no usable
 * field, gives "none": nothing is guessed.
 */
export function locationOf(c: { location_kind?: unknown; page_start?: unknown; page_end?: unknown; heading_path?: unknown }): SourceLocation {
  const kind = c.location_kind;
  if (kind === "page" || kind === "slide") {
    const first = pageNumber(c.page_start);
    const last = pageNumber(c.page_end);
    const start = first ?? last;
    if (start === null) return { kind: "none" };
    const end = first !== null && last !== null && last > first ? last : null;
    return { kind, start, end };
  }
  if (kind === "section") {
    const raw = typeof c.heading_path === "string" ? c.heading_path.slice(0, HEADING_MAX_CHARS * SCAN_FACTOR) : "";
    const parts = raw
      .split(">")
      .map((part) => cleanText(part, HEADING_MAX_CHARS))
      .filter((part) => part.length > 0);
    const path = cleanText(parts.join(HEADING_SEPARATOR), HEADING_MAX_CHARS);
    return { kind: "section", path };
  }
  return { kind: "none" };
}

/**
 * The entries of one answer, in label order. Rules:
 *  - only labels of the exact shape S1 to S99 count; anything else is ignored;
 *  - when a label appears twice, the first one wins;
 *  - at most MAX_SOURCES entries (the lowest numbers);
 *  - text is cleaned and cut here; only the four shown fields are kept (any other field of an item is dropped).
 */
export function buildSources(citations: readonly Citation[] | null | undefined): SourceEntry[] {
  if (!Array.isArray(citations)) return [];
  const byNumber = new Map<number, SourceEntry>();
  for (const item of citations as readonly unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const c = item as Record<string, unknown>;
    const n = labelNumber(c.label);
    if (n === null || byNumber.has(n)) continue;
    byNumber.set(n, {
      n,
      title: cleanText(c.document_title, TITLE_MAX_CHARS),
      location: locationOf(c),
      snippet: cleanText(c.snippet, SNIPPET_MAX_CHARS),
    });
  }
  return [...byNumber.values()].sort((a, b) => a.n - b.n).slice(0, MAX_SOURCES);
}

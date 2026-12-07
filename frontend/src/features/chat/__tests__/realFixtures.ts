// Helpers for the real stream fixtures of step 6b-3c (fixtures/real/*.sse): load them, read their facts with the PRODUCTION parser,
// and cut them into chunks in the ways a network cuts a stream. Not a test file (no .test suffix). Plain TypeScript, no alias.
import fs from "node:fs";
import path from "node:path";
import { createSseParser } from "../sse/parseSse.ts";
import type { Citation } from "../api/chatSchemas.ts";

export const FIXTURE_DIR = path.join(import.meta.dirname ?? ".", "fixtures", "real");

export interface RealRow {
  name: string;
  /** The outcome of the done event, or the code of the error event. */
  expect: string;
  language: "en" | "mr";
  recorded: string;
}

/** The nine fixtures, written out by hand (the expectations of the tests do not come from the scrubber). */
export const REAL_TABLE: readonly RealRow[] = [
  { name: "answered_en", expect: "answered", language: "en", recorded: "2026-12-06" },
  { name: "answered_mr", expect: "answered", language: "mr", recorded: "2026-12-07" },
  { name: "refused_by_model_en", expect: "refused_by_model", language: "en", recorded: "2026-12-07" },
  { name: "not_found_mr", expect: "not_found", language: "mr", recorded: "2026-12-06" },
  { name: "not_found_en", expect: "not_found", language: "en", recorded: "2026-11-30" },
  { name: "schedule_answered", expect: "schedule_answered", language: "en", recorded: "2026-11-30" },
  { name: "fallback_retrieval_only_mr", expect: "fallback_retrieval_only", language: "mr", recorded: "2026-11-30" },
  { name: "error_answer_unavailable", expect: "answer_unavailable", language: "en", recorded: "2026-11-30" },
  { name: "error_internal", expect: "internal_error", language: "en", recorded: "2026-12-07" },
];
export const FIXTURE_NAMES: readonly string[] = REAL_TABLE.map((r) => r.name);

export function readFixture(file: string): string {
  return fs.readFileSync(path.join(FIXTURE_DIR, file), "utf8");
}
export const loadWire = (name: string): string => readFixture(`${name}.sse`);

/** The fixture files (not the README), sorted. */
export function listFixtureFiles(): string[] {
  return fs
    .readdirSync(FIXTURE_DIR)
    .filter((f) => f.endsWith(".sse"))
    .sort();
}

export interface ParsedEvent {
  name: string;
  data: Record<string, unknown>;
}

/** Every event of a wire text, read by the production parser in ONE chunk. Protocol errors would throw: a fixture has none. */
export function parseWhole(wire: string): ParsedEvent[] {
  const items = createSseParser().push(new TextEncoder().encode(wire));
  return items.map((item) => {
    if (item.kind !== "event") throw new Error("the fixture has a protocol error");
    return { name: item.name, data: item.data as Record<string, unknown> };
  });
}

export interface Facts {
  events: ParsedEvent[];
  names: string[];
  language: string;
  route: string;
  /** The outcome of `done`, or null for a stream that ends in `error`. */
  outcome: string | null;
  errorCode: string | null;
  /** The text the student must end up with: the replace text if there is one, else every token joined. */
  text: string;
  tokenCount: number;
  hasReplace: boolean;
  /** The items of the `citations` event, as recorded (empty when there is none). */
  citations: Citation[];
}

export function factsOf(wire: string): Facts {
  const events = parseWhole(wire);
  const tokens = events.filter((e) => e.name === "token").map((e) => e.data.text as string);
  const replace = events.find((e) => e.name === "replace");
  const done = events.find((e) => e.name === "done");
  const error = events.find((e) => e.name === "error");
  const citations = events.find((e) => e.name === "citations");
  const meta = events.find((e) => e.name === "meta");
  return {
    events,
    names: events.map((e) => e.name),
    language: meta?.data.language as string,
    route: meta?.data.route as string,
    outcome: done ? (done.data.outcome as string) : null,
    errorCode: error ? (error.data.code as string) : null,
    text: replace ? (replace.data.text as string) : tokens.join(""),
    tokenCount: tokens.length,
    hasReplace: replace !== undefined,
    citations: citations ? ((citations.data.items as Citation[]) ?? []) : [],
  };
}

// ── chunking ─────────────────────────────────────────────────────────────────────────────────────────

const encoder = new TextEncoder();

/** Cut the bytes at the given offsets (duplicates and out-of-range offsets ignored). The chunks joined are exactly the bytes. */
export function cutAt(bytes: Uint8Array, offsets: Iterable<number>): Uint8Array[] {
  const points = [...new Set([...offsets].filter((o) => o > 0 && o < bytes.length))].sort((a, b) => a - b);
  const out: Uint8Array[] = [];
  let from = 0;
  for (const p of points) {
    out.push(bytes.slice(from, p));
    from = p;
  }
  out.push(bytes.slice(from));
  return out;
}

/** Offsets that fall INSIDE a multi-byte character: before every continuation byte. */
export function insideCharacterOffsets(bytes: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 1; i < bytes.length; i++) if ((bytes[i] & 0xc0) === 0x80) out.push(i);
  return out;
}

/** Offsets inside every `event: name` line: after each of its characters but the last. */
export function insideEventNameOffsets(wire: string): number[] {
  const out: number[] = [];
  let at = 0;
  for (const line of wire.split("\n")) {
    if (line.startsWith("event:")) {
      const start = encoder.encode(wire.slice(0, at)).length;
      const length = encoder.encode(line).length;
      for (let k = 1; k < length; k++) out.push(start + k);
    }
    at += line.length + 1;
  }
  return out;
}

export interface Chunking {
  name: string;
  cut(wire: string): Uint8Array[];
}

const fixedSize = (size: number): Chunking => ({
  name: `${size} bytes at a time`,
  cut: (wire) => {
    const bytes = encoder.encode(wire);
    return cutAt(bytes, Array.from({ length: Math.ceil(bytes.length / size) }, (_v, i) => i * size));
  },
});

export const CHUNKINGS: readonly Chunking[] = [
  { name: "whole file", cut: (wire) => [encoder.encode(wire)] },
  { name: "1 byte at a time", cut: (wire) => cutAt(encoder.encode(wire), Array.from({ length: encoder.encode(wire).length }, (_v, i) => i)) },
  { name: "inside every multi-byte character", cut: (wire) => cutAt(encoder.encode(wire), insideCharacterOffsets(encoder.encode(wire))) },
  { name: "inside every event name", cut: (wire) => cutAt(encoder.encode(wire), insideEventNameOffsets(wire)) },
  fixedSize(7),
  fixedSize(64),
];

/** Every cut into two chunks, one per byte offset. */
export function everyTwoChunkSplit(wire: string): Uint8Array[][] {
  const bytes = encoder.encode(wire);
  const out: Uint8Array[][] = [];
  for (let k = 1; k < bytes.length; k++) out.push([bytes.slice(0, k), bytes.slice(k)]);
  return out;
}

export function joinChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

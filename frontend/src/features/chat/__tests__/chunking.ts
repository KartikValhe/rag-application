// Test helpers for the chat core: turn a wire string into byte chunks.
import fs from "node:fs";
import path from "node:path";

const encoder = new TextEncoder();

export function toBytes(wire: string): Uint8Array {
  return encoder.encode(wire);
}

/** Every two-chunk split of the wire, one split per byte offset (1 .. length - 1), cut inside multi-byte characters too. */
export function splitAtEveryOffset(wire: string): Uint8Array[][] {
  const bytes = toBytes(wire);
  const out: Uint8Array[][] = [];
  for (let k = 1; k < bytes.length; k++) {
    out.push([bytes.slice(0, k), bytes.slice(k)]);
  }
  return out;
}

/** One chunk per byte. */
export function byteByByte(wire: string): Uint8Array[] {
  const bytes = toBytes(wire);
  return Array.from(bytes, (_b, i) => bytes.slice(i, i + 1));
}

export function sse(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** The three recorded wire streams of docs/api/phase6.md section 4.3 (answered, replace, error). */
export function recordedStreams(): Record<string, string> {
  const here = import.meta.dirname ?? ".";
  const docPath = path.resolve(here, "../../../../../docs/api/phase6.md");
  const doc = fs.readFileSync(docPath, "utf-8").replace(/\r\n/g, "\n");
  const out: Record<string, string> = {};
  const re = /<!-- stream: (\w+) -->\n```text\n([\s\S]*?)```/g;
  for (const m of doc.matchAll(re)) {
    out[m[1]] = m[2];
  }
  return out;
}

/** Record console calls while installed (a test asserts the list stays empty). */
export function installConsoleSpy(): { calls: unknown[][]; restore: () => void } {
  const calls: unknown[][] = [];
  const target = globalThis as unknown as { console: Record<string, (...args: unknown[]) => void> };
  const methods = ["log", "info", "warn", "error", "debug", "trace"];
  const saved = methods.map((m) => target.console[m]);
  methods.forEach((m) => {
    target.console[m] = (...args: unknown[]) => {
      calls.push(args);
    };
  });
  return {
    calls,
    restore: () => {
      methods.forEach((m, i) => {
        target.console[m] = saved[i];
      });
    },
  };
}

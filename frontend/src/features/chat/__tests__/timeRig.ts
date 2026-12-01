// A manual clock and timer set for the 6b-9 tests (countdown and polling). Plain TypeScript: node:test and Vitest both use it.
// Not a test file (no .test suffix). `advance` moves time and fires timers in order; `jump` moves only the clock (a sleeping tab or
// phone: the timers did not run); `fireDue` then runs what is due, once each, like a browser that wakes up.
import { settle } from "./streamHarness.ts";

export interface ManualTime {
  now(): number;
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  advance(ms: number): Promise<void>;
  jump(ms: number): void;
  fireDue(): Promise<void>;
  /** Timers that are waiting. */
  pending(): number;
  /** The delays (ms) of every timer ever set, in order. */
  readonly delays: number[];
}

export function createManualTime(start = 1_000_000): ManualTime {
  let now = start;
  let seq = 0;
  const timers = new Map<number, { at: number; cb: () => void }>();
  const delays: number[] = [];
  const nextDue = (limit: number): number => {
    let id = -1;
    let at = Infinity;
    for (const [key, t] of timers) {
      if (t.at <= limit && t.at < at) {
        at = t.at;
        id = key;
      }
    }
    return id;
  };
  return {
    now: () => now,
    setTimeout(cb, ms) {
      seq += 1;
      delays.push(ms);
      timers.set(seq, { at: now + ms, cb });
      return seq;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        const id = nextDue(target);
        if (id === -1) break;
        const t = timers.get(id);
        timers.delete(id);
        if (t) {
          now = Math.max(now, t.at);
          t.cb();
        }
        await settle();
      }
      now = target;
      await settle();
    },
    jump(ms) {
      now += ms;
    },
    async fireDue() {
      const due = [...timers.entries()].filter(([, t]) => t.at <= now).sort((a, b) => a[1].at - b[1].at);
      for (const [id, t] of due) {
        if (!timers.has(id)) continue;
        timers.delete(id);
        t.cb();
        await settle();
      }
      await settle();
    },
    pending: () => timers.size,
    delays,
  };
}

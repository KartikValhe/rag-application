// The clock and the timers that the countdown and the polling use (step 6b-9). Both are injected, so a test moves time by hand and a
// sleeping tab can be simulated. Production wiring is in stream/chatTurnBinding.ts.

export interface Clock {
  /** Wall-clock milliseconds. A countdown is an end timestamp read against this, never a count of ticks. */
  now(): number;
}

export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

// The countdown model of step 6b-9. Pure: no timer, no clock of its own, no React.
//
// A countdown is an end timestamp. What is left is always computed from the clock that the caller passes in, so a tab that was
// asleep (or a phone that was locked) shows the right number the moment it wakes. Nothing here counts ticks.
//
// Display (owner decision 1): up to 120 seconds the number of seconds; above 120 seconds a plain "a few minutes" until the
// real time has come down to 120; then "ready". Step 6b-10: above one hour (3,600 s) the text is "later" instead, because "a few
// minutes" would be untrue. The button of the screen is off until `ready`, whatever the display says.

/** Above this many seconds the screen says "a few minutes" instead of a number. */
export const DISPLAY_CAP_SECONDS = 120;

/** Above this many seconds the screen says "later" instead of "a few minutes" (step 6b-10). */
export const LATER_ABOVE_SECONDS = 3600;

/** The most a tick waits when nothing visible changes (a long wait): a safety net against a timer that runs late. */
const MAX_IDLE_TICK_MS = 60_000;

export interface Countdown {
  readonly startedAtMs: number;
  readonly endsAtMs: number;
}

export type CountdownDisplay = { kind: "seconds"; n: number } | { kind: "minutes" } | { kind: "later" } | { kind: "ready" };

/** Start a countdown of `seconds` at `nowMs`. A wait that is not a finite positive number becomes zero; a fraction rounds up. */
export function startCountdown(nowMs: number, seconds: number): Countdown {
  const whole = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 0;
  return { startedAtMs: nowMs, endsAtMs: nowMs + whole * 1000 };
}

/** Whole seconds left, rounded up, never negative. */
export function remainingSeconds(c: Countdown, nowMs: number): number {
  const left = c.endsAtMs - nowMs;
  return left <= 0 ? 0 : Math.ceil(left / 1000);
}

export function isFinished(c: Countdown, nowMs: number): boolean {
  return nowMs >= c.endsAtMs;
}

export function displayOf(c: Countdown, nowMs: number): CountdownDisplay {
  const left = remainingSeconds(c, nowMs);
  if (left <= 0) return { kind: "ready" };
  if (left > LATER_ABOVE_SECONDS) return { kind: "later" };
  if (left > DISPLAY_CAP_SECONDS) return { kind: "minutes" };
  return { kind: "seconds", n: left };
}

/**
 * Milliseconds until what the screen shows can change: at most one second for a number, at most a minute for the
 * "a few minutes" text. Null when the countdown is over. The timer lands on the moment the shown number changes, so the screen
 * updates once a second at most.
 */
export function nextTickMs(c: Countdown, nowMs: number): number | null {
  const left = remainingSeconds(c, nowMs);
  if (left <= 0) return null;
  const toEnd = c.endsAtMs - nowMs;
  if (left > LATER_ABOVE_SECONDS) {
    // The text changes when 3,600 s are left.
    return Math.max(1, Math.min(toEnd - LATER_ABOVE_SECONDS * 1000, MAX_IDLE_TICK_MS));
  }
  if (left > DISPLAY_CAP_SECONDS) {
    // The text changes when 120 s are left.
    return Math.max(1, Math.min(toEnd - DISPLAY_CAP_SECONDS * 1000, MAX_IDLE_TICK_MS));
  }
  // The number changes when the time left drops to (left - 1) whole seconds.
  return Math.max(1, Math.min(toEnd - (left - 1) * 1000, 1000));
}

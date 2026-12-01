// The store over the countdown model (step 6b-9): one countdown at a time, an injected clock and injected timers.
//
//  - start(seconds) stores an END TIMESTAMP (clock.now() + seconds). Every number shown is computed from the clock, so a late timer
//    or a woken tab shows the right value.
//  - A timer runs only while counting, and lands on the moment the shown number changes (at most once a second). It is a plain
//    re-read of the clock, never a count.
//  - view() returns the same object while nothing the screen shows has changed (React does not redraw for nothing). `startDisplay`
//    never changes during one countdown: the one polite status region is announced from it, once, so nothing is read out per second.
//  - The countdown holds no text of the question or the answer, and no identifier.
import { displayOf, nextTickMs, startCountdown, type Countdown, type CountdownDisplay } from "../limits/countdown.ts";
import type { Clock, Timers } from "./time.ts";

export interface WaitView {
  readonly phase: "counting" | "ready";
  /** What to show now. */
  readonly display: CountdownDisplay;
  /** What was shown when the countdown began: the text of the one announcement at the start. */
  readonly startDisplay: CountdownDisplay;
}

export interface WaitCountdown {
  start(seconds: number): void;
  cancel(): void;
  /** Read the clock again now (the tab is visible again). */
  refresh(): void;
  view(): WaitView | null;
  /** True while the wait has not ended. The turn store refuses Try again and Send while this is true. */
  counting(): boolean;
}

export interface WaitCountdownDeps {
  clock: Clock;
  timers: Timers;
  /** Called when the view changed (not once per tick, only when the shown number or phase changed). */
  onChange: () => void;
}

const same = (a: CountdownDisplay, b: CountdownDisplay): boolean => a.kind === b.kind && (a.kind !== "seconds" || (b.kind === "seconds" && a.n === b.n));

export function createWaitCountdown(deps: WaitCountdownDeps): WaitCountdown {
  let countdown: Countdown | null = null;
  let current: WaitView | null = null;
  let startDisplay: CountdownDisplay = { kind: "ready" };
  let handle: unknown = null;
  let timerOn = false;

  function stopTimer(): void {
    if (timerOn) deps.timers.clearTimeout(handle);
    timerOn = false;
    handle = null;
  }

  /** Recompute from the clock. Returns true when the view changed. */
  function recompute(): boolean {
    if (countdown === null) return false;
    const display = displayOf(countdown, deps.clock.now());
    const phase = display.kind === "ready" ? "ready" : "counting";
    if (current !== null && current.phase === phase && same(current.display, display)) return false;
    current = { phase, display, startDisplay };
    return true;
  }

  function schedule(): void {
    stopTimer();
    if (countdown === null) return;
    const wait = nextTickMs(countdown, deps.clock.now());
    if (wait === null) return;
    timerOn = true;
    handle = deps.timers.setTimeout(() => {
      timerOn = false;
      handle = null;
      if (countdown === null) return;
      if (recompute()) deps.onChange();
      schedule();
    }, wait);
  }

  return {
    start(seconds) {
      stopTimer();
      countdown = startCountdown(deps.clock.now(), seconds);
      startDisplay = displayOf(countdown, deps.clock.now());
      current = null;
      recompute();
      schedule();
      deps.onChange();
    },
    cancel() {
      stopTimer();
      countdown = null;
      current = null;
    },
    refresh() {
      if (countdown === null) return;
      if (recompute()) deps.onChange();
      schedule();
    },
    view: () => current,
    counting: () => current !== null && current.phase === "counting",
  };
}

// Looking again for a stored answer (step 6b-9, owner decision 5): a generic poller with an injected clock, injected timers and an
// injected `check`. The turn store gives it a check that reloads the stored messages of the conversation (the existing messages
// call, no new route) and looks for the one row it waits for.
//
// Schedule: the first check after 3 s, then 5, 8, 13 s, then every 15 s. Each reply that says "slow down" (a 429 of the messages
// route, B120) doubles the next wait, at most eightfold and at most 60 s, and the server's own retry_after is the least it waits.
// A reply that is not a refusal sets the doubling back to none.
//
// Rules:
//  - At most ONE check is out at any time. A timer or a nudge that arrives while one is out does nothing.
//  - A total cap: no check is scheduled that would start later than POLL_CAP_MS after the start. When no further check fits, the
//    poller gives up (onGiveUp), once.
//  - It stops at once on cancel (a new question, logout, leaving the page): the timer is cleared, the callbacks are dropped, and a
//    check that comes back late is ignored.
//  - nudge() is for "the tab is visible again": it makes the next check now instead of at its slot (still one at a time).
//
// The poller holds no text of the question or the answer. After it ends it holds no callbacks at all.
import type { Clock, Timers } from "./time.ts";

/** Waits before the first four checks, in milliseconds. */
export const POLL_DELAYS_MS: readonly number[] = [3000, 5000, 8000, 13000];
/** Every check after those. */
export const POLL_REPEAT_MS = 15_000;
/**
 * No check starts later than this after the poller was started. The server reports a pending row older than 120 s as interrupted
 * (contract section 9), so a check at 120 s or later already tells the truth; 150 s leaves room for the slow-down steps.
 */
export const POLL_CAP_MS = 150_000;
/** The longest single wait, also when the messages route asks for more. */
export const POLL_MAX_DELAY_MS = 60_000;
/** The doubling stops after this many refusals in a row (a factor of eight). */
export const POLL_MAX_THROTTLE_LEVEL = 3;

/** The wait before check number `attempt` (0 is the first), after `throttleLevel` refusals in a row. */
export function pollDelayMs(attempt: number, throttleLevel = 0, retryAfterSeconds?: number): number {
  const base = attempt >= 0 && attempt < POLL_DELAYS_MS.length ? POLL_DELAYS_MS[attempt] : POLL_REPEAT_MS;
  const level = Math.max(0, Math.min(Math.floor(throttleLevel), POLL_MAX_THROTTLE_LEVEL));
  const slowed = Math.min(base * 2 ** level, POLL_MAX_DELAY_MS);
  const asked = typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0 ? Math.min(retryAfterSeconds * 1000, POLL_MAX_DELAY_MS) : 0;
  return Math.max(slowed, asked);
}

/** What one check found. `failed` is a trouble that may pass (no network, a 5xx); `stop` is one that will not (the conversation is gone). */
export type PollCheck<T> =
  | { kind: "found"; value: T }
  | { kind: "pending" }
  | { kind: "throttled"; retryAfterSeconds?: number }
  | { kind: "failed" }
  | { kind: "stop" };

export interface PollStart<T> {
  /** Wait before the first check. Default: the first step of the schedule (3 s). 0 means "now" (a stored answer is already known). */
  firstDelayMs?: number;
  check: () => Promise<PollCheck<T>>;
  onFound: (value: T) => void;
  onGiveUp: () => void;
}

export interface Poller<T> {
  start(options: PollStart<T>): void;
  cancel(): void;
  nudge(): void;
  readonly active: boolean;
  /** True while the poller still holds its callbacks (a test uses it to prove nothing is kept after the end). */
  readonly holdsCallbacks: boolean;
}

export function createPoller<T>(deps: { clock: Clock; timers: Timers }): Poller<T> {
  let run: PollStart<T> | null = null;
  let epoch = 0;
  let startedAt = 0;
  let attempt = 0;
  let throttle = 0;
  let inFlight = false;
  let handle: unknown = null;
  let timerOn = false;

  function clearTimer(): void {
    if (timerOn) deps.timers.clearTimeout(handle);
    timerOn = false;
    handle = null;
  }

  function end(): PollStart<T> | null {
    const finished = run;
    clearTimer();
    run = null;
    epoch += 1;
    inFlight = false;
    return finished;
  }

  function schedule(delayMs: number): void {
    clearTimer();
    const myEpoch = epoch;
    timerOn = true;
    handle = deps.timers.setTimeout(() => {
      timerOn = false;
      handle = null;
      if (epoch === myEpoch) void checkNow();
    }, delayMs);
  }

  async function checkNow(): Promise<void> {
    const current = run;
    if (current === null || inFlight) return;
    clearTimer();
    inFlight = true;
    const myEpoch = epoch;
    let reply: PollCheck<T>;
    try {
      reply = await current.check();
    } catch {
      // The check is expected to map its own errors. If it throws, what it threw may hold anything: dropped.
      reply = { kind: "failed" };
    }
    if (epoch !== myEpoch || run === null) return; // cancelled or restarted while the check was out
    inFlight = false;

    if (reply.kind === "found") {
      const done = end();
      done?.onFound(reply.value);
      return;
    }
    if (reply.kind === "stop") {
      const done = end();
      done?.onGiveUp();
      return;
    }
    let asked: number | undefined;
    if (reply.kind === "throttled") {
      throttle = Math.min(throttle + 1, POLL_MAX_THROTTLE_LEVEL);
      asked = reply.retryAfterSeconds;
    } else {
      throttle = 0;
    }
    attempt += 1;
    const delay = pollDelayMs(attempt, throttle, asked);
    const elapsed = deps.clock.now() - startedAt;
    if (elapsed + delay > POLL_CAP_MS) {
      const done = end();
      done?.onGiveUp();
      return;
    }
    schedule(delay);
  }

  return {
    start(options) {
      end();
      run = options;
      startedAt = deps.clock.now();
      attempt = 0;
      throttle = 0;
      inFlight = false;
      const first = options.firstDelayMs ?? pollDelayMs(0);
      schedule(Math.max(0, first));
    },
    cancel() {
      end();
    },
    nudge() {
      if (run === null || inFlight) return;
      void checkNow();
    },
    get active() {
      return run !== null;
    },
    get holdsCallbacks() {
      return run !== null;
    },
  };
}

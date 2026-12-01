// Step 6b-9: the pending-row poller (pure schedule, then the poller over an injected clock, timers and check).
import test from "node:test";
import assert from "node:assert/strict";
import { POLL_CAP_MS, POLL_DELAYS_MS, POLL_REPEAT_MS, createPoller, pollDelayMs, type PollCheck } from "../controller/pendingPoller.ts";
import { createManualTime } from "./timeRig.ts";
import { settle } from "./streamHarness.ts";

// ---- the schedule ----

test("schedule: 3, 5, 8, 13 seconds, then every 15 seconds", () => {
  assert.deepEqual([...POLL_DELAYS_MS], [3000, 5000, 8000, 13000]);
  assert.equal(POLL_REPEAT_MS, 15_000);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9, 40].map((i) => pollDelayMs(i)), [3000, 5000, 8000, 13000, 15000, 15000, 15000, 15000]);
});

test("schedule: each refusal of the messages route doubles the wait (at most eightfold, at most 60 s)", () => {
  assert.equal(pollDelayMs(0, 1), 6000);
  assert.equal(pollDelayMs(0, 2), 12000);
  assert.equal(pollDelayMs(0, 3), 24000);
  assert.equal(pollDelayMs(0, 9), 24000);
  assert.equal(pollDelayMs(4, 3), 60000);
  assert.equal(pollDelayMs(4, 9), 60000);
});

test("schedule: the server's own wait is respected when it is longer (capped at 60 s)", () => {
  assert.equal(pollDelayMs(0, 1, 20), 20_000);
  assert.equal(pollDelayMs(0, 1, 4), 6000);
  assert.equal(pollDelayMs(0, 1, 100_000), 60_000);
});

test("the total cap is a documented number above the 120 s at which the server calls a pending row interrupted", () => {
  assert.ok(POLL_CAP_MS > 120_000 && POLL_CAP_MS <= 180_000);
});

// ---- the poller ----

type Reply = PollCheck<string>;

function rig(script: Reply[] | ((n: number) => Reply)) {
  const time = createManualTime();
  const started = time.now();
  const poller = createPoller<string>({ clock: time, timers: time });
  const log = { calls: [] as number[], found: [] as string[], gaveUp: 0, inFlight: 0, maxInFlight: 0 };
  let release: (() => void) | null = null;
  let hold = false;
  const check = async (): Promise<Reply> => {
    log.calls.push(time.now() - started);
    log.inFlight += 1;
    log.maxInFlight = Math.max(log.maxInFlight, log.inFlight);
    if (hold) await new Promise<void>((resolve) => (release = resolve));
    log.inFlight -= 1;
    const n = log.calls.length - 1;
    return typeof script === "function" ? script(n) : (script[Math.min(n, script.length - 1)] ?? { kind: "pending" });
  };
  const start = (firstDelayMs?: number) =>
    poller.start({
      firstDelayMs,
      check,
      onFound: (v) => log.found.push(v),
      onGiveUp: () => {
        log.gaveUp += 1;
      },
    });
  return {
    time,
    poller,
    log,
    start,
    holdChecks: () => {
      hold = true;
    },
    releaseCheck: async () => {
      hold = false;
      release?.();
      release = null;
      await settle();
    },
  };
}

test("poller: the first check after 3 s, then 5, 8, 13, then every 15 s, until the cap, then it gives up", async () => {
  const { time, log, start, poller } = rig(() => ({ kind: "pending" }));
  start();
  assert.equal(poller.active, true);
  await time.advance(200_000);
  assert.deepEqual(log.calls, [3000, 8000, 16000, 29000, 44000, 59000, 74000, 89000, 104000, 119000, 134000, 149000]);
  assert.equal(log.gaveUp, 1);
  assert.equal(poller.active, false);
  assert.equal(time.pending(), 0);
  assert.ok(Math.max(...log.calls) <= POLL_CAP_MS);
});

test("poller: a found row stops it at once and delivers the value once", async () => {
  const { time, log, start, poller } = rig([{ kind: "pending" }, { kind: "found", value: "ROW" }]);
  start();
  await time.advance(60_000);
  assert.deepEqual(log.found, ["ROW"]);
  assert.equal(log.calls.length, 2);
  assert.equal(log.gaveUp, 0);
  assert.equal(poller.active, false);
  assert.equal(time.pending(), 0);
});

test("poller: a first delay of zero checks at once (a 409 whose answer is already stored)", async () => {
  const { time, log, start } = rig([{ kind: "found", value: "ROW" }]);
  start(0);
  await time.advance(0);
  assert.deepEqual(log.calls, [0]);
  assert.deepEqual(log.found, ["ROW"]);
});

test("poller: never two checks at the same time, even when a nudge arrives during one", async () => {
  const { time, log, start, holdChecks, releaseCheck, poller } = rig([{ kind: "pending" }, { kind: "found", value: "ROW" }]);
  holdChecks();
  start();
  await time.advance(3000);
  assert.equal(log.inFlight, 1);
  poller.nudge();
  poller.nudge();
  await time.advance(60_000);
  assert.equal(log.calls.length, 1, "no second check while the first one is out");
  await releaseCheck();
  assert.equal(log.maxInFlight, 1);
});

test("poller: a refusal (429) of the messages route slows the schedule and is never stacked", async () => {
  const { time, log, start } = rig((n) => (n < 2 ? { kind: "throttled" } : { kind: "pending" }));
  start();
  await time.advance(120_000);
  // 3 s, then (throttled once) 5 s x 2 = 10 s, then (twice) 8 s x 4 = 32 s, then pending resets the level: 13 s.
  assert.deepEqual(log.calls.slice(0, 4), [3000, 13000, 45000, 58000]);
  assert.ok(log.maxInFlight === 1);
});

test("poller: the server's retry_after of a refusal is the least it waits", async () => {
  const { time, log, start } = rig((n) => (n === 0 ? { kind: "throttled", retryAfterSeconds: 40 } : { kind: "pending" }));
  start();
  await time.advance(100_000);
  assert.deepEqual(log.calls.slice(0, 2), [3000, 43000]);
});

test("poller: a failed check (network, 5xx) goes on with the schedule", async () => {
  const { time, log, start } = rig((n) => (n === 0 ? { kind: "failed" } : { kind: "found", value: "ROW" }));
  start();
  await time.advance(30_000);
  assert.deepEqual(log.calls, [3000, 8000]);
  assert.deepEqual(log.found, ["ROW"]);
});

test("poller: 'stop' (the conversation is gone, the session ended) gives up at once", async () => {
  const { time, log, start, poller } = rig([{ kind: "stop" }]);
  start();
  await time.advance(30_000);
  assert.deepEqual(log.calls, [3000]);
  assert.equal(log.gaveUp, 1);
  assert.equal(poller.active, false);
});

test("poller: cancel stops it; a check that comes back late is ignored", async () => {
  const { time, log, start, holdChecks, releaseCheck, poller } = rig([{ kind: "found", value: "LATE" }]);
  holdChecks();
  start();
  await time.advance(3000);
  poller.cancel();
  await releaseCheck();
  assert.deepEqual(log.found, []);
  assert.equal(log.gaveUp, 0);
  assert.equal(time.pending(), 0);
  assert.equal(poller.active, false);
  await time.advance(100_000);
  assert.equal(log.calls.length, 1);
});

test("poller: cancel before the first check means no check, ever", async () => {
  const { time, log, start, poller } = rig([{ kind: "pending" }]);
  start();
  poller.cancel();
  await time.advance(100_000);
  assert.deepEqual(log.calls, []);
});

test("poller: starting again cancels the first run (one poller at a time)", async () => {
  const { time, log, start } = rig([{ kind: "pending" }]);
  start();
  await time.advance(1000);
  start();
  await time.advance(20_000);
  assert.deepEqual(log.calls, [4000, 9000, 17000]);
  assert.equal(log.maxInFlight, 1);
  assert.equal(time.pending() <= 1, true);
});

test("poller: a nudge (the tab is visible again) checks at once instead of waiting for the slot", async () => {
  const { time, log, start, poller } = rig([{ kind: "pending" }, { kind: "found", value: "ROW" }]);
  start();
  await time.advance(1000);
  poller.nudge();
  await settle();
  await time.advance(0);
  assert.deepEqual(log.calls, [1000]);
  assert.equal(time.pending(), 1, "only the next slot is waiting, not the old one as well");
  assert.deepEqual(log.found, []);
});

test("poller: a nudge after a long sleep makes one last check, then gives up at the cap", async () => {
  const { time, log, start, poller } = rig([{ kind: "pending" }]);
  start();
  time.jump(400_000);
  poller.nudge();
  await settle();
  await time.advance(0);
  assert.equal(log.calls.length, 1);
  assert.equal(log.gaveUp, 1);
  assert.equal(time.pending(), 0);
});

test("poller: a nudge that finds the answer delivers it", async () => {
  const { time, log, start, poller } = rig([{ kind: "found", value: "ROW" }]);
  start();
  poller.nudge();
  await time.advance(0);
  assert.deepEqual(log.found, ["ROW"]);
  assert.equal(time.pending(), 0);
});

test("poller: a nudge when nothing is running does nothing", async () => {
  const { time, log, poller } = rig([{ kind: "pending" }]);
  poller.nudge();
  await time.advance(10_000);
  assert.deepEqual(log.calls, []);
});

test("poller: after it ends it holds no callbacks (nothing of the question stays in a closure)", async () => {
  const { time, start, poller } = rig([{ kind: "found", value: "ROW" }]);
  start();
  await time.advance(5000);
  assert.equal(poller.holdsCallbacks, false);
  const second = rig([{ kind: "pending" }]);
  second.start();
  assert.equal(second.poller.holdsCallbacks, true);
  second.poller.cancel();
  assert.equal(second.poller.holdsCallbacks, false);
});

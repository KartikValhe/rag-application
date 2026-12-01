// Step 6b-9: the countdown model (pure), the wait policy (defaults) and the store over them (injected clock and timers).
import test from "node:test";
import assert from "node:assert/strict";
import { DISPLAY_CAP_SECONDS, displayOf, isFinished, nextTickMs, remainingSeconds, startCountdown } from "../limits/countdown.ts";
import { DEFAULT_WAIT_SECONDS, waitSecondsFor } from "../limits/waitPolicy.ts";
import { createWaitCountdown } from "../controller/waitCountdown.ts";
import { mapChatErrorCode, mapChatHttpError } from "../errors/chatErrors.ts";
import { createManualTime } from "./timeRig.ts";

const T0 = 5_000_000;

// ---- the model ----

test("remaining seconds come from the end timestamp, rounded up", () => {
  const c = startCountdown(T0, 30);
  assert.equal(c.endsAtMs, T0 + 30_000);
  assert.equal(remainingSeconds(c, T0), 30);
  assert.equal(remainingSeconds(c, T0 + 1), 30);
  assert.equal(remainingSeconds(c, T0 + 999), 30);
  assert.equal(remainingSeconds(c, T0 + 1000), 29);
  assert.equal(remainingSeconds(c, T0 + 29_001), 1);
  assert.equal(remainingSeconds(c, T0 + 30_000), 0);
  assert.equal(remainingSeconds(c, T0 + 99_000), 0);
});

test("a jump of the clock (a sleeping tab) gives the right number at once, not a count of ticks", () => {
  const c = startCountdown(T0, 90);
  assert.equal(remainingSeconds(c, T0 + 61_000), 29);
  assert.deepEqual(displayOf(c, T0 + 61_000), { kind: "seconds", n: 29 });
  assert.deepEqual(displayOf(c, T0 + 500_000), { kind: "ready" });
  assert.equal(isFinished(c, T0 + 500_000), true);
});

test("display bucket: above 120 s a plain 'a few minutes', from 120 s down the number, then ready", () => {
  assert.equal(DISPLAY_CAP_SECONDS, 120);
  const c = startCountdown(T0, 300);
  assert.deepEqual(displayOf(c, T0), { kind: "minutes" });
  assert.deepEqual(displayOf(c, T0 + 179_000), { kind: "minutes" }); // 121 s left
  assert.deepEqual(displayOf(c, T0 + 180_000), { kind: "seconds", n: 120 });
  assert.deepEqual(displayOf(c, T0 + 299_000), { kind: "seconds", n: 1 });
  assert.deepEqual(displayOf(c, T0 + 300_000), { kind: "ready" });
  assert.deepEqual(displayOf(startCountdown(T0, 120), T0), { kind: "seconds", n: 120 });
  assert.deepEqual(displayOf(startCountdown(T0, 121), T0), { kind: "minutes" });
});

test("a nonsense wait becomes zero or a whole number, never NaN", () => {
  for (const bad of [Number.NaN, -5, Number.POSITIVE_INFINITY]) {
    const c = startCountdown(T0, bad);
    assert.ok(Number.isFinite(c.endsAtMs));
    assert.ok(c.endsAtMs >= T0);
  }
  assert.equal(startCountdown(T0, 2.4).endsAtMs, T0 + 3000);
});

test("the next tick is at most one second away, and lands on the moment the number changes", () => {
  const c = startCountdown(T0, 5);
  assert.equal(nextTickMs(c, T0), 1000);
  assert.equal(nextTickMs(c, T0 + 400), 600);
  assert.equal(nextTickMs(c, T0 + 4500), 500);
  assert.equal(nextTickMs(c, T0 + 5000), null);
  const long = startCountdown(T0, 300);
  const d = nextTickMs(long, T0);
  assert.ok(d !== null && d > 0 && d <= 60_000);
});

// ---- the wait policy: body, then default per code ----

test("the wait comes from retry_after_seconds when there is one, else a documented default per code", () => {
  const withBody = mapChatHttpError({ isAxiosError: true, response: { status: 429, data: { detail: { code: "chat_busy", message: "x", retry_after_seconds: 17 } }, headers: {} } });
  assert.equal(waitSecondsFor(withBody), 17);
  for (const code of ["service_unavailable", "internal_error"] as const) {
    assert.equal(mapChatErrorCode(code).retryAfterSeconds, undefined);
    assert.equal(waitSecondsFor(mapChatErrorCode(code)), DEFAULT_WAIT_SECONDS[code]);
  }
  // A 429 without retry_after_seconds: the mapper already falls back (body, header, 30 s); the policy keeps what the mapper says.
  const bare = mapChatHttpError({ isAxiosError: true, response: { status: 429, data: { detail: { code: "chat_busy", message: "x" } }, headers: {} } });
  assert.equal(waitSecondsFor(bare), 30);
  for (const code of ["chat_rate_limit_exceeded", "chat_daily_limit_reached", "chat_stream_in_progress", "chat_busy", "conversation_rate_limit_exceeded", "rate_limited", "service_unavailable", "internal_error"]) {
    assert.ok(Number.isInteger(DEFAULT_WAIT_SECONDS[code]) && DEFAULT_WAIT_SECONDS[code] > 0, `default for ${code}`);
  }
  assert.equal(waitSecondsFor(null), 30);
});

// ---- the store over the model ----

function rig() {
  const time = createManualTime(T0);
  let changes = 0;
  const wait = createWaitCountdown({
    clock: time,
    timers: time,
    onChange: () => {
      changes += 1;
    },
  });
  return { time, wait, changes: () => changes };
}

test("store: counts down once per second from the clock, finishes, and says so once", async () => {
  const { time, wait, changes } = rig();
  assert.equal(wait.view(), null);
  wait.start(5);
  assert.deepEqual(wait.view()?.display, { kind: "seconds", n: 5 });
  assert.equal(wait.view()?.phase, "counting");
  assert.equal(wait.counting(), true);
  const seen: string[] = [];
  for (let i = 0; i < 5; i++) {
    await time.advance(1000);
    const v = wait.view();
    seen.push(v?.display.kind === "seconds" ? String(v.display.n) : (v?.display.kind ?? "none"));
  }
  assert.deepEqual(seen, ["4", "3", "2", "1", "ready"]);
  assert.equal(wait.view()?.phase, "ready");
  assert.equal(wait.counting(), false);
  assert.equal(time.pending(), 0, "no timer is left running after the end");
  assert.ok(changes() <= 6, `updates: ${changes()} (the start plus one per second)`);
});

test("store: the start display stays the same for the whole countdown (the announcement is made from it, once)", async () => {
  const { time, wait } = rig();
  wait.start(90);
  const start = wait.view()?.startDisplay;
  assert.deepEqual(start, { kind: "seconds", n: 90 });
  await time.advance(30_000);
  assert.deepEqual(wait.view()?.startDisplay, start);
  assert.deepEqual(wait.view()?.display, { kind: "seconds", n: 60 });
});

test("store: a view object is reused while nothing changed (so React does not redraw)", async () => {
  const { time, wait } = rig();
  wait.start(10);
  const a = wait.view();
  await time.advance(300);
  assert.equal(wait.view(), a);
  await time.advance(800);
  assert.notEqual(wait.view(), a);
});

test("store: a sleeping tab. The clock jumps, no timer ran; refresh() shows the right number at once", async () => {
  const { time, wait } = rig();
  wait.start(90);
  time.jump(61_000);
  wait.refresh();
  assert.deepEqual(wait.view()?.display, { kind: "seconds", n: 29 });
  time.jump(100_000);
  wait.refresh();
  assert.equal(wait.view()?.phase, "ready");
  assert.equal(time.pending(), 0);
});

test("store: when the late timer fires after a jump it also shows the right number", async () => {
  const { time, wait } = rig();
  wait.start(90);
  time.jump(45_000);
  await time.fireDue();
  assert.deepEqual(wait.view()?.display, { kind: "seconds", n: 45 });
});

test("store: 300 s shows minutes, then the number from 120 s, and is not ready before the real time has passed", async () => {
  const { time, wait } = rig();
  wait.start(300);
  assert.deepEqual(wait.view()?.display, { kind: "minutes" });
  await time.advance(100_000);
  assert.deepEqual(wait.view()?.display, { kind: "minutes" });
  assert.equal(wait.counting(), true);
  await time.advance(81_000);
  assert.deepEqual(wait.view()?.display, { kind: "seconds", n: 119 });
  await time.advance(118_999);
  assert.equal(wait.counting(), true, "one millisecond early");
  await time.advance(1);
  assert.equal(wait.counting(), false);
});

test("store: cancel stops the timers and clears the view", async () => {
  const { time, wait } = rig();
  wait.start(30);
  wait.cancel();
  assert.equal(wait.view(), null);
  assert.equal(wait.counting(), false);
  assert.equal(time.pending(), 0);
  await time.advance(60_000);
  assert.equal(wait.view(), null);
});

test("store: starting again replaces the old countdown (one timer at a time)", async () => {
  const { time, wait } = rig();
  wait.start(30);
  wait.start(10);
  assert.equal(time.pending(), 1);
  assert.deepEqual(wait.view()?.display, { kind: "seconds", n: 10 });
});

// Step 6b-7: the frame coalescer. Many schedule() calls inside one animation frame run the callback once.
import test from "node:test";
import assert from "node:assert/strict";
import { createFrameCoalescer } from "../controller/frameCoalescer.ts";
import { createManualFrames } from "./turnRig.ts";

test("a hundred schedule calls request one frame and run once", () => {
  const frames = createManualFrames();
  let runs = 0;
  const c = createFrameCoalescer(frames, () => void (runs += 1));
  for (let i = 0; i < 100; i++) c.schedule();
  assert.equal(frames.requested, 1);
  assert.equal(c.pending, true);
  assert.equal(runs, 0, "nothing runs before the frame");
  frames.run();
  assert.equal(runs, 1);
  assert.equal(c.pending, false);
});

test("after a frame the next schedule requests a new one", () => {
  const frames = createManualFrames();
  let runs = 0;
  const c = createFrameCoalescer(frames, () => void (runs += 1));
  c.schedule();
  frames.run();
  c.schedule();
  c.schedule();
  frames.run();
  assert.equal(runs, 2);
  assert.equal(frames.requested, 2);
});

test("flushNow runs at once, cancels the waiting frame, and a late frame runs nothing more", () => {
  const frames = createManualFrames();
  let runs = 0;
  const c = createFrameCoalescer(frames, () => void (runs += 1));
  c.schedule();
  c.flushNow();
  assert.equal(runs, 1);
  assert.equal(frames.pending, 0);
  assert.equal(frames.run(), 0);
  assert.equal(runs, 1);
});

test("flushNow with nothing waiting still runs once (a state change that is not a token)", () => {
  const frames = createManualFrames();
  let runs = 0;
  const c = createFrameCoalescer(frames, () => void (runs += 1));
  c.flushNow();
  assert.equal(runs, 1);
});

test("cancel drops the waiting frame without running", () => {
  const frames = createManualFrames();
  let runs = 0;
  const c = createFrameCoalescer(frames, () => void (runs += 1));
  c.schedule();
  c.cancel();
  assert.equal(frames.pending, 0);
  assert.equal(frames.run(), 0);
  assert.equal(runs, 0);
  assert.equal(c.pending, false);
});

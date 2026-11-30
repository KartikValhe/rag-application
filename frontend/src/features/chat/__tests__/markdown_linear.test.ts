import test from "node:test";
import assert from "node:assert/strict";
import { parseAnswerDetailed } from "../markdown/parse.ts";
import { PATHOLOGICAL } from "./fixtures/markdownCorpus.ts";

// Test (e): linear time. The step counter counts every character the parser examines. The caps are lifted for the
// ratio runs (otherwise the input cap would hide the growth), and the default caps are checked separately.

const UNLIMITED = { maxInput: Number.MAX_SAFE_INTEGER, maxNodes: Number.MAX_SAFE_INTEGER };
const SMALL = 8_000;
const BIG = 64_000; // 8x
const HUGE = 100_000;

test("(e) linear time: steps grow about linearly (8x input, ratio under 12) for every pathological generator", (t) => {
  let worst = 0;
  let worstId = "";
  for (const p of PATHOLOGICAL) {
    const small = parseAnswerDetailed(p.make(SMALL), UNLIMITED);
    const big = parseAnswerDetailed(p.make(BIG), UNLIMITED);
    assert.equal(small.stats.crashed || big.stats.crashed, false, `${p.id}: crashed`);
    assert.ok(small.stats.steps >= SMALL / 16, `${p.id}: the counter is not counting (${small.stats.steps})`);
    const ratio = big.stats.steps / small.stats.steps;
    if (ratio > worst) {
      worst = ratio;
      worstId = p.id;
    }
    assert.ok(ratio < 12, `${p.id}: step ratio ${ratio.toFixed(1)} for 8x input`);
  }
  t.diagnostic(`linear time: worst step ratio for 8x input = ${worst.toFixed(2)} (${worstId}); an exactly linear parser gives 8`);
});

test("(e) linear time: wall-clock time grows about linearly too (best of 3 runs, 8x input, ratio under 40)", (t) => {
  // The step counter only sees loops that count themselves. The clock sees everything, so it is the second signal.
  const best = (text: string): number => {
    let b = Number.POSITIVE_INFINITY;
    for (let r = 0; r < 3; r++) {
      const t0 = performance.now();
      parseAnswerDetailed(text, UNLIMITED);
      b = Math.min(b, performance.now() - t0);
    }
    return b;
  };
  let worst = 0;
  let worstId = "";
  for (const p of PATHOLOGICAL) {
    const small = p.make(SMALL);
    best(small); // warm up
    const tSmall = best(small);
    const tBig = best(p.make(BIG));
    const ratio = tBig / Math.max(tSmall, 2);
    if (ratio > worst) {
      worst = ratio;
      worstId = p.id;
    }
    assert.ok(ratio < 40, `${p.id}: ${tSmall.toFixed(1)} ms for 8,000 and ${tBig.toFixed(1)} ms for 64,000 characters`);
  }
  t.diagnostic(`wall-clock: worst time ratio for 8x input = ${worst.toFixed(1)} (${worstId}), against a 2 ms floor`);
});

test("(e) linear time: the steps per character stay small (no hidden big constant)", () => {
  for (const p of PATHOLOGICAL) {
    const text = p.make(HUGE);
    const { stats } = parseAnswerDetailed(text, UNLIMITED);
    assert.ok(stats.steps / text.length < 60, `${p.id}: ${(stats.steps / text.length).toFixed(1)} steps per character`);
  }
});

test("(e) linear time: 8,000 and 100,000 characters of every pathological sample stay under a generous wall-clock budget", () => {
  for (const p of PATHOLOGICAL) {
    for (const n of [SMALL, HUGE]) {
      const text = p.make(n);
      const start = performance.now();
      parseAnswerDetailed(text);
      const ms = performance.now() - start;
      assert.ok(ms < 3_000, `${p.id}@${n}: ${ms.toFixed(0)} ms with the default caps`);
    }
    const start = performance.now();
    const { stats } = parseAnswerDetailed(p.make(HUGE), UNLIMITED);
    const ms = performance.now() - start;
    assert.equal(stats.crashed, false, p.id);
    assert.ok(ms < 8_000, `${p.id}: ${ms.toFixed(0)} ms for 100,000 characters without caps`);
  }
});

test("(e) linear time: with the default caps the work is bounded whatever the input size", () => {
  for (const p of PATHOLOGICAL.slice(0, 20)) {
    // The control-character pass reads every character once (it is counted as one step each); the parsing itself stops at the cap.
    const a = parseAnswerDetailed(p.make(40_000));
    const b = parseAnswerDetailed(p.make(400_000));
    const parseA = a.stats.steps - 40_000;
    const parseB = b.stats.steps - 400_000;
    assert.ok(parseB < parseA * 1.5 + 1_000, `${p.id}: input beyond the cap still costs parsing work`);
    assert.equal(b.stats.inputTruncated, true);
  }
});

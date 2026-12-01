// Step 6b-9, housekeeping (7b): two number chips side by side must not share a touch area. jsdom has no layout, so this test reads
// the sizing constants and the class tokens the chip is built from, and does the arithmetic of the box model on them.
import test from "node:test";
import assert from "node:assert/strict";
import { CHIP_CLASS, CHIP_SIZING } from "../sources/chipSizing.ts";

const has = (token: string) => CHIP_CLASS.split(/\s+/).includes(token);

test("the visible chip has a minimum width, and a gap on both sides", () => {
  assert.ok(CHIP_SIZING.minVisibleWidthPx >= 32);
  assert.ok(CHIP_SIZING.marginEachSidePx >= 6);
  assert.ok(has(CHIP_SIZING.minWidthClass), "the min-width class is on the chip");
  assert.ok(has(CHIP_SIZING.marginClass), "the horizontal margin class is on the chip");
});

test("the touch box is 44 px tall and at least 44 px wide, for any visible width at or above the minimum", () => {
  assert.equal(CHIP_SIZING.hitHeightPx, 44);
  assert.ok(has("after:h-11"), "vertical box is h-11 (44 px)");
  for (const visible of [CHIP_SIZING.minVisibleWidthPx, 36, 44, 60]) {
    assert.ok(visible + 2 * CHIP_SIZING.hitReachPx >= 44, `width ${visible}`);
  }
});

test("two neighbouring touch boxes do not overlap: the gap between visible chips is at least twice the reach", () => {
  const gapBetweenVisibleChips = 2 * CHIP_SIZING.marginEachSidePx;
  assert.ok(gapBetweenVisibleChips >= 2 * CHIP_SIZING.hitReachPx, `gap ${gapBetweenVisibleChips} vs reach ${CHIP_SIZING.hitReachPx}`);
});

test("the touch box is made from the reach on both sides (not from a fixed 44 px width that ignores the chip)", () => {
  assert.ok(has(CHIP_SIZING.reachClass), "the reach class is on the chip");
  assert.ok(!has("after:w-11"), "a fixed 44 px wide box is what made the boxes overlap");
});

test("the classes agree with the numbers (Tailwind rem steps of 0.25 rem = 4 px at a 16 px root)", () => {
  const px = (cls: string, prefix: string) => (Number(cls.slice(prefix.length)) * 4);
  assert.equal(px(CHIP_SIZING.minWidthClass, "min-w-"), CHIP_SIZING.minVisibleWidthPx);
  assert.equal(px(CHIP_SIZING.marginClass, "mx-"), CHIP_SIZING.marginEachSidePx);
  assert.equal(px(CHIP_SIZING.reachClass, "after:-inset-x-"), CHIP_SIZING.hitReachPx);
});

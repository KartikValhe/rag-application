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
  assert.equal(CHIP_SIZING.borderPx, 1);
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
  // The ::after box is measured from the PADDING edge, which is inside the border: to reach hitReachPx past the drawn box (the border box)
  // the inset must be the reach plus the border. Measured in a real browser in 6b-12b: an inset of the reach alone gave 42 px (B200).
  const inset = Number(/^after:-inset-x-\[(\d+)px\]$/.exec(CHIP_SIZING.reachClass)?.[1]);
  assert.ok(Number.isFinite(inset), "the reach class is an inset in px, written in square brackets");
  assert.equal(inset, CHIP_SIZING.hitReachPx + CHIP_SIZING.borderPx);
});

test("the width of the touch box, from the box model, is at least 44 px for the smallest chip (B200)", () => {
  // border box = min-w (32, border included); padding box = border box - 2 x border; the ::after box = padding box + 2 x inset
  const paddingBox = CHIP_SIZING.minVisibleWidthPx - 2 * CHIP_SIZING.borderPx;
  const inset = CHIP_SIZING.hitReachPx + CHIP_SIZING.borderPx;
  assert.ok(paddingBox + 2 * inset >= 44, `touch width ${paddingBox + 2 * inset}`);
});

test("the chip has a hover cue that keeps the text readable, and a surface that gives the text enough contrast in both themes (6b-12c)", () => {
  // text-primary on bg-surface (white / #111827) passes 4.5:1 in the light and the dark theme; on bg-surface-muted it fails in the dark one,
  // and on the old hover background (bg-border-subtle) it failed in the light one. The hover cue is the border, not the fill.
  assert.ok(has("bg-surface"), "chip fill is the plain surface");
  assert.ok(!has("bg-surface-muted"), "no tinted fill (3.96:1 in the dark theme)");
  assert.ok(!has("hover:bg-border-subtle"), "no hover fill (4.1:1 in the light theme)");
  assert.ok(has("hover:border-primary"), "the hover cue is the border");
});

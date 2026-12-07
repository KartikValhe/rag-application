// Step 6b-12b (flow j): a number chip followed by a full stop, a comma or another closing mark must touch it. The chip keeps a gap of
// 6 px on each side for the touch area (sources, chipSizing.ts); that gap is wrong before punctuation. The decision is this pure function; the
// real pixel gap is measured by the browser flow e2e/flows/j_chip_punctuation.spec.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { CHIP_SIZING } from "../sources/chipSizing.ts";
import { chipEndsTight, CITE_WRAP_TIGHT_CLASS, TIGHT_END_MARKS } from "../render/chipPunctuation.ts";

test("text that starts with a closing mark keeps the chip tight on its right", () => {
  for (const next of [".", ",", ";", ":", "!", "?", ")", "]", "…", "।", "॥", ". Next sentence", ", and more", ".\n", "।\nदुसरे वाक्य"]) {
    assert.equal(chipEndsTight(next), true, JSON.stringify(next));
  }
});

test("a space, a word, another chip, an opening mark, a quote, or nothing leaves the normal gap", () => {
  for (const next of [" .", " and", "and", "(", "[", "\"", "'", "-", "—", "", "\n", "1", "%"]) {
    assert.equal(chipEndsTight(next), false, JSON.stringify(next));
  }
  assert.equal(chipEndsTight(undefined), false);
  assert.equal(chipEndsTight(null), false);
  assert.equal(chipEndsTight(42 as unknown as string), false);
});

test("the list of marks is the one the function reads, and holds no letter or digit", () => {
  assert.ok(TIGHT_END_MARKS.length >= 8);
  for (const mark of TIGHT_END_MARKS) {
    assert.equal(chipEndsTight(`${mark}x`), true, mark);
    assert.doesNotMatch(mark, /[\p{L}\p{N}\s]/u, mark);
  }
});

test("the tight class cancels the chip's own right margin exactly (same step, opposite sign) and changes nothing else", () => {
  const margin = CHIP_SIZING.marginClass; // mx-1.5 on the chip button
  const step = margin.replace(/^mx-/, "");
  assert.deepEqual(CITE_WRAP_TIGHT_CLASS.split(/\s+/).sort(), ["-mr-" + step, "inline"].sort());
  assert.equal(CHIP_SIZING.marginEachSidePx, 6);
});

import type { Locator } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { ask, openChatReady } from "../support/ui.ts";

// Flow j: a source chip followed by a full stop or a comma must not leave a visible gap before the punctuation. The gap is measured in
// the browser: the right edge of the chip button against the left edge of the text that follows it (a Range over the first character).
// The answers are the real answered_en events plus extra tokens after the last label (see DERIVED in mock-api/streams.ts).
const MAX_GAP_PX = 2;

async function gapAfterChip(chip: Locator): Promise<{ gap: number; next: string }> {
  return chip.evaluate((el) => {
    // The chip button sits inside a wrapper span; the text that follows is the next sibling of the wrapper (or of a node above it).
    let node: Node = el;
    while (node.nextSibling === null && node.parentNode !== null) node = node.parentNode;
    const next = node.nextSibling;
    if (next === null || next.nodeType !== Node.TEXT_NODE || (next.textContent ?? "").length === 0) throw new Error("no text right after the chip");
    const range = document.createRange();
    range.setStart(next, 0);
    range.setEnd(next, 1);
    const punct = range.getBoundingClientRect();
    const chipBox = el.getBoundingClientRect();
    return { gap: punct.left - chipBox.right, next: (next.textContent ?? "").slice(0, 1) };
  });
}

test.describe("flow j: no gap between a chip and the punctuation after it", () => {
  for (const [stream, mark] of [
    ["derived_chip_period", "."],
    ["derived_chip_comma", ","],
  ] as const) {
    test(`a chip followed by "${mark}" (${stream})`, async ({ page, context, mock }) => {
      await mock.plan({ stream });
      await openChatReady(page, context);
      await ask(page, "What is encapsulation?");
      const chip = page.getByRole("button", { name: "Source 1" });
      await expect(chip).toBeVisible();
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
      const { gap, next } = await gapAfterChip(chip);
      expect(next).toBe(mark);
      expect(gap, `the gap between the chip and "${mark}" in pixels`).toBeLessThanOrEqual(MAX_GAP_PX);
      expect(gap).toBeGreaterThanOrEqual(-MAX_GAP_PX);
    });
  }
});

// Step 6b-9, housekeeping (7b): the chip really carries the sizing tokens, so two chips in a row keep their touch boxes apart.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CiteChip } from "../sources/CiteChip";
import { SourcesUiContext } from "../sources/sourcesUi";
import { CHIP_CLASS, CHIP_SIZING } from "../sources/chipSizing";

afterEach(cleanup);

describe("number chips side by side", () => {
  it("every chip is built from the sizing classes: minimum width, gap, reach on both sides, 44 px tall", () => {
    render(
      <SourcesUiContext.Provider value={{ open: false, panelId: "p", press: () => undefined }}>
        <p>
          <CiteChip n={1} /> <CiteChip n={2} /> <CiteChip n={3} />
        </p>
      </SourcesUiContext.Provider>,
    );
    const chips = screen.getAllByRole("button");
    expect(chips.length).toBe(3);
    for (const chip of chips) {
      const tokens = chip.className.split(/\s+/);
      for (const token of [CHIP_SIZING.minWidthClass, CHIP_SIZING.marginClass, CHIP_SIZING.reachClass, "after:h-11"]) expect(tokens).toContain(token);
      expect(tokens).not.toContain("after:w-11");
      expect(chip.className).toBe(CHIP_CLASS);
    }
  });
});

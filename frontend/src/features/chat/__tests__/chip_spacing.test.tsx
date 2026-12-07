// Step 6b-9, housekeeping (7b): the chip really carries the sizing tokens, so two chips in a row keep their touch boxes apart.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CiteChip } from "../sources/CiteChip";
import { SourcesUiContext } from "../sources/sourcesUi";
import { CHIP_CLASS, CHIP_SIZING } from "../sources/chipSizing";
import { CITE_WRAP_TIGHT_CLASS } from "../render/chipPunctuation";
import { AnswerWithSources } from "../sources/AnswerWithSources";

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

// Step 6b-12b (flow j): the wrapper of a chip that is followed by a full stop, a comma or a Marathi danda carries the tight class, so
// the chip's right margin does not leave a gap before the mark. The pixel gap itself is measured in the browser (e2e flow j).
describe("a chip before punctuation", () => {
  const citations = [
    { label: "S1", document_title: "Doc", location_kind: "page", page_start: 1, page_end: 1, heading_path: null, snippet: "s" },
    { label: "S2", document_title: "Doc", location_kind: "page", page_start: 2, page_end: 2, heading_path: null, snippet: "s" },
  ];
  const wrapOf = (label: string) => screen.getByRole("button", { name: label }).parentElement as HTMLElement;
  const draw = (text: string) => render(<AnswerWithSources text={text} citations={citations} />);

  it.each([["full stop", "Fields[S1]. Next."], ["comma", "Fields[S1], and more."], ["Marathi danda", "वर्ग[S1]। पुढे."], ["closing bracket", "(see[S1])"]])("a chip before a %s is tight", (_name, text) => {
    draw(text);
    expect(wrapOf("Source 1").className.split(/\s+/)).toEqual(expect.arrayContaining(CITE_WRAP_TIGHT_CLASS.split(/\s+/)));
  });

  it.each([["a space", "Fields[S1] and more"], ["the end of the text", "Fields[S1]"], ["a word", "Fields[S1]and"]])("a chip before %s keeps the normal gap", (_name, text) => {
    draw(text);
    expect(wrapOf("Source 1").className).not.toContain("-mr-1.5");
  });

  it("only the chip that has the mark after it is tight: in 'a[S1] b[S2].' the first keeps its gap and the second is tight", () => {
    draw("a[S1] b[S2].");
    expect(wrapOf("Source 1").className).not.toContain("-mr-1.5");
    expect(wrapOf("Source 2").className).toContain("-mr-1.5");
  });

  it("a chip right before another chip keeps its gap (two chips must keep their touch areas apart)", () => {
    draw("Fields[S1][S2].");
    expect(wrapOf("Source 1").className).not.toContain("-mr-1.5");
    expect(wrapOf("Source 2").className).toContain("-mr-1.5");
  });
});

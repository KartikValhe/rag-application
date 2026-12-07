import { expect, test } from "../support/fixtures.ts";
import { byName } from "../support/states.ts";
import { chipTouchArea, targetsOnPage } from "../support/targets.ts";

// Flow o (step 6b-12c, touch project only): every control a finger can press in the chat is at least 44 x 44 CSS px (the project's own
// rule, stricter than the 24 x 24 px minimum of WCAG 2.2 criterion 2.5.8, which the axe scan of flow k checks on every page). The source
// chip's target is its ::after box, measured through the browser (B200 made it 44 wide).
const MIN = 44;
const CHAT_STATES = ["chat empty", "chat typed question", "chat streaming", "chat answered with chips", "sources panel open", "history list", "chat menu open", "delete dialog", "chat error", "chat 429 countdown"];

test.describe("flow o: touch targets in the chat @phone-only", () => {
  for (const name of CHAT_STATES) {
    test(`${name}: every control is at least 44 x 44 px @phone-only${name === "chat answered with chips" ? " @smoke @smoke-phone" : ""}`, async ({ page, context, mock, guard }) => {
      await byName(name).open({ page, context, mock, guard });
      const targets = await targetsOnPage(page);
      expect(targets.length).toBeGreaterThan(0);
      const small = targets.filter((t) => t.width < MIN - 0.5 || t.height < MIN - 0.5);
      expect(small.map((t) => `${t.name}: ${t.width} x ${t.height}`), `${name}: controls under ${MIN} px`).toEqual([]);
    });
  }

  test("the hit area of a source chip is 44 x 44 px (B200) @phone-only @smoke @smoke-phone", async ({ page, context, mock, guard }) => {
    await byName("chat answered with chips").open({ page, context, mock, guard });
    const area = await chipTouchArea(page, page.getByRole("button", { name: /^Source 1/ }));
    expect(area.width, `chip hit area ${area.width} x ${area.height}`).toBeGreaterThanOrEqual(MIN);
    expect(area.height, `chip hit area ${area.width} x ${area.height}`).toBeGreaterThanOrEqual(MIN);
  });
});

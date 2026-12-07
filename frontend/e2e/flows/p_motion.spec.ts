import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { byName } from "../support/states.ts";

// Flow p (step 6b-12c): reduced motion. With prefers-reduced-motion: reduce nothing in the thinking and streaming states may run for ever
// (WCAG 2.2.2 and 2.3.3): no CSS animation or transition with an endless iteration count. A control run without the setting shows the check
// can see the animation at all (the three thinking dots).

async function endlessAnimations(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    document
      .getAnimations()
      .filter((a) => a.effect?.getComputedTiming().iterations === Infinity)
      .map((a) => `${(a as CSSAnimation).animationName ?? a.constructor.name} on ${(a.effect as KeyframeEffect | null)?.target?.getAttribute("data-testid") ?? (a.effect as KeyframeEffect | null)?.target?.tagName}`),
  );
}

test.describe("flow p: reduced motion", () => {
  test.describe("reduce", () => {
    test.use({ reducedMotion: "reduce" });
    for (const name of ["chat thinking", "chat streaming"]) {
      test(`${name}: no endless animation, the dots are still @phone`, async ({ page, context, mock, guard }) => {
        await byName(name).open({ page, context, mock, guard });
        expect(await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(true);
        expect(await endlessAnimations(page), `${name}: animations that never end`).toEqual([]);
        if (name === "chat thinking") {
          const names = await page.getByTestId("thinking-dot").evaluateAll((dots) => dots.map((d) => getComputedStyle(d).animationName));
          expect(names).toEqual(["none", "none", "none"]);
        }
      });
    }
  });

  test("control, without the setting: the thinking dots do run (so the check can see an animation) @phone", async ({ page, context, mock, guard }) => {
    await byName("chat thinking").open({ page, context, mock, guard });
    expect(await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(false);
    expect((await endlessAnimations(page)).length).toBeGreaterThanOrEqual(3);
  });
});

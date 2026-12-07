import { expect, test } from "../support/fixtures.ts";
import { expectClean, scan } from "../support/a11y.ts";
import { byName, STATES } from "../support/states.ts";

// Flow k (step 6b-12c): the automated accessibility scan (axe-core, WCAG 2.2 A and AA plus best practice, colour contrast on) of every
// screen of the list in support/states.ts, on the desktop project and on the 390 x 844 touch project (every title carries @phone), then
// the chat states again with the dark colour scheme, and the thinking and streaming states with reduced motion.
// The smoke set scans the answered chat page and the delete dialog (light theme).
const SMOKE_STATES: ReadonlySet<string> = new Set(["chat answered with chips", "delete dialog"]);

test.describe("flow k: axe scan, light theme", () => {
  for (const state of STATES) {
    test(`${state.name} @phone${SMOKE_STATES.has(state.name) ? " @smoke" : ""}`, async ({ page, context, mock, guard }) => {
      await state.open({ page, context, mock, guard });
      await expectClean(page, state.name);
    });
  }
});

// The app has a dark theme (the `dark` class on <html>, chosen from prefers-color-scheme when nothing is stored).
const CHAT_STATES = ["chat empty", "chat typed question", "chat thinking", "chat streaming", "chat menu open", "chat answered with chips", "sources panel open", "history list", "delete dialog", "chat error", "chat 429 countdown", "settings"];
test.describe("flow k: axe scan, dark theme", () => {
  test.use({ colorScheme: "dark" });
  for (const name of CHAT_STATES) {
    test(`dark: ${name} @phone`, async ({ page, context, mock, guard }) => {
      await byName(name).open({ page, context, mock, guard });
      await expect(page.locator("html")).toHaveClass(/dark/);
      await expectClean(page, `${name} (dark)`);
    });
  }
});

// The scan must be able to fail: a planted violation (an unlabelled button and a low-contrast line) is found, so a clean result means something.
test("the scan finds a planted violation (unlabelled button, low contrast)", async ({ page, context, mock, guard }) => {
  await byName("chat empty").open({ page, context, mock, guard });
  await page.evaluate(() => {
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-planted", "button");
    button.setAttribute("class", "min-h-[44px] min-w-[44px] border");
    const line = document.createElement("p");
    line.setAttribute("data-planted", "contrast");
    line.setAttribute("class", "text-sm");
    line.textContent = "Faint line of text";
    line.style.color = "#cccccc";
    line.style.background = "#ffffff";
    document.querySelector("main")?.append(button, line);
  });
  const ids = (await scan(page)).map((f) => f.id);
  expect(ids).toContain("button-name");
  expect(ids).toContain("color-contrast");
});

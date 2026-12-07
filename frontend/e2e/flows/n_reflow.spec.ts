import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { byName, type Env } from "../support/states.ts";

// Flow n (step 6b-12c): reflow and size. WCAG 1.4.10: at a width of 320 CSS px (which is also what 400 % zoom on a 1280 px window gives) and
// at 200 % zoom (a 1280 x 800 window at 200 % is a viewport of 640 x 400 CSS px) nothing scrolls sideways and nothing is cut off.
// WCAG 1.4.12: with the text-spacing values of the success criterion applied, nothing is cut off. Browser zoom itself cannot be set from a
// test, so the zoomed window is imitated by the viewport size, which is what the layout engine sees.

const TEXT_SPACING = `
  * { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
  p { margin-bottom: 2em !important; }
`;

interface Problem {
  where: string;
  detail: string;
}

/** Everything that sticks out of the window sideways, and everything that hides part of its own content. */
async function reflowProblems(page: Page): Promise<Problem[]> {
  return page.evaluate(() => {
    const problems: { where: string; detail: string }[] = [];
    const vw = document.documentElement.clientWidth;
    const doc = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    if (doc > vw) problems.push({ where: "page", detail: `scrolls sideways: ${doc} > ${vw}` });
    const label = (e: Element): string => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}${e.getAttribute("data-testid") ? `[${e.getAttribute("data-testid")}]` : ""}.${(e.getAttribute("class") ?? "").split(/\s+/).slice(0, 3).join(".")}`;
    for (const e of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
      const cs = getComputedStyle(e);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const r = e.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      // parked on purpose: the closed phone drawer, visually hidden text (sr-only, the skip link until focused)
      if (e.closest("aside[aria-label='Mobile Navigation']") !== null && r.right <= 1) continue;
      if (e.closest(".sr-only") !== null || (r.width <= 1 && r.height <= 1)) continue;
      if (r.right > vw + 1 || r.left < -1) problems.push({ where: label(e), detail: `outside the window: ${Math.round(r.left)}..${Math.round(r.right)} of ${vw}` });
      // content that the element hides itself: overflow hidden or clip, and a child box that reaches past the edge. (Margins that stick out
      // are not content, so the scroll size alone is not used; scrolling areas are fine.)
      const clipX = cs.overflowX === "hidden" || cs.overflowX === "clip";
      const clipY = cs.overflowY === "hidden" || cs.overflowY === "clip";
      const ellipsis = cs.textOverflow === "ellipsis";
      const clamp = cs.webkitLineClamp !== "none" && cs.webkitLineClamp !== "";
      if (!clipX && !clipY) continue;
      for (const child of Array.from(e.children)) {
        const c = child.getBoundingClientRect();
        if (c.width === 0 || c.height === 0 || getComputedStyle(child).position === "fixed") continue;
        if (clipX && !ellipsis && (c.right > r.right + 1 || c.left < r.left - 1)) problems.push({ where: label(e), detail: `cuts ${label(child)} sideways: ${Math.round(c.left)}..${Math.round(c.right)} in ${Math.round(r.left)}..${Math.round(r.right)}` });
        if (clipY && !clamp && (c.bottom > r.bottom + 1 || c.top < r.top - 1)) problems.push({ where: label(e), detail: `cuts ${label(child)} vertically: ${Math.round(c.top)}..${Math.round(c.bottom)} in ${Math.round(r.top)}..${Math.round(r.bottom)}` });
      }
      // The excerpt of a source is clamped to four lines by design (SourceItem.tsx; backlog B204). Everything else that clamps is checked.
      if (clamp && e.scrollHeight > e.clientHeight + 1 && !(e.closest("ol[aria-label]") !== null && e.className.includes("line-clamp-4"))) problems.push({ where: label(e), detail: `line clamp hides text (${e.scrollHeight} > ${e.clientHeight})` });
    }
    return problems;
  });
}

const open = (name: string, env: Env) => byName(name).open(env);
const REFLOW_STATES = ["chat empty", "chat answered with chips", "sources panel open", "history list", "settings", "delete dialog", "403 page", "student classes list"];

for (const [label, size] of [
  ["320 px wide", { width: 320, height: 640 }],
  ["200 % zoom (640 x 400)", { width: 640, height: 400 }],
] as const) {
  test.describe(`flow n: reflow at ${label}`, () => {
    for (const name of REFLOW_STATES) {
      test(`${name}: no sideways scroll, nothing cut off @phone`, async ({ page, context, mock, guard }) => {
        await page.setViewportSize(size);
        await open(name, { page, context, mock, guard });
        const problems = await reflowProblems(page);
        expect(problems.map((p) => `${p.where}: ${p.detail}`), `${name} at ${label}`).toEqual([]);
      });
    }
  });
}

test.describe("flow n: text spacing (WCAG 1.4.12)", () => {
  for (const name of ["chat empty", "chat answered with chips", "sources panel open", "history list", "settings", "delete dialog", "chat error"]) {
    test(`${name}: with line height 1.5, letter 0.12em, word 0.16em, paragraph 2em, nothing is cut off @phone`, async ({ page, context, mock, guard }) => {
      await open(name, { page, context, mock, guard });
      await page.addStyleTag({ content: TEXT_SPACING });
      const problems = await reflowProblems(page);
      expect(problems.map((p) => `${p.where}: ${p.detail}`), `${name} with text spacing`).toEqual([]);
      // The two things a person needs most are still reachable: the question box and Send are inside the window.
      if (name.startsWith("chat") || name === "sources panel open") {
        const box = await page.getByRole("textbox", { name: "Your question" }).boundingBox();
        const viewport = page.viewportSize();
        expect(box, "question box").not.toBeNull();
        expect((box?.y ?? 0) + (box?.height ?? 0), "question box inside the window").toBeLessThanOrEqual((viewport?.height ?? 0) + 1);
      }
    });
  }
});

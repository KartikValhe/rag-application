import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect } from "./fixtures.ts";

// The accessibility scan of step 6b-12c: axe-core with the rules of WCAG 2.0, 2.1 and 2.2 level A and AA plus the best-practice rules.
// The colour-contrast rule is switched on by name through the options (it is also part of the tags). Not withRules(): in axe-playwright
// that REPLACES the tag selection, so the scan would run the one rule and nothing else.
// The scan runs in the page that the test already guards (console, off-site requests), against the mock API only.
export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] as const;

export interface Found {
  id: string;
  impact: string;
  help: string;
  targets: string[];
}

/** Wait until every finite animation and transition has ended, so a colour that is still fading is not measured. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.all(finite.map((a) => a.finished.catch(() => undefined)));
  });
}

/**
 * Findings that are known, written down in docs/backlog.md and waiting for a decision of the owner. A node is let through only when its rule
 * AND its markup match an entry here, so the same rule on any other element still fails. e2e/__tests__/a11y_known.test.ts pins this list.
 */
export const KNOWN_FINDINGS: readonly { rule: string; html: RegExp; backlog: string; why: string }[] = [
  {
    rule: "label-content-name-mismatch",
    // the source chip: visible text [S1], accessible name "Source 1" (a real button inside an answer, with aria-controls)
    html: /^<button type="button" class="relative mx-1\.5 [^"]*"[^>]*aria-label="[^"]+"[^>]*aria-controls=/,
    backlog: "B202",
    why: "WCAG 2.5.3 Label in Name: the owner fixed the chip's name as Source n; the choice of the new name is the owner's",
  },
];

export async function scan(page: Page): Promise<Found[]> {
  await settle(page);
  const results = await new AxeBuilder({ page }).withTags([...AXE_TAGS]).options({ rules: { "color-contrast": { enabled: true } } }).analyze();
  const found: Found[] = [];
  for (const v of results.violations) {
    const nodes = v.nodes.filter((n) => !KNOWN_FINDINGS.some((k) => k.rule === v.id && k.html.test(n.html)));
    if (nodes.length === 0) continue;
    found.push({ id: v.id, impact: v.impact ?? "unknown", help: v.help, targets: nodes.slice(0, 4).map((n) => n.target.join(" ")) });
  }
  return found;
}

/** Fails with the rule id, the impact and where it is, for every violation axe finds on the page as it is now. */
export async function expectClean(page: Page, where: string): Promise<void> {
  const found = await scan(page);
  expect(
    found.map((f) => `${f.id} [${f.impact}] ${f.help}: ${f.targets.join(" | ")}`),
    `axe violations on ${where}`,
  ).toEqual([]);
}

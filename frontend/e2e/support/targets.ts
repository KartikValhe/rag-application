import type { Locator, Page } from "@playwright/test";

// Touch-target measuring (step 6b-12c). A control's target is the box a finger can hit, which is not always its drawn box:
//  - a radio or checkbox is hit through its label;
//  - a source chip is small on purpose and carries its target in an ::after box, so it is measured by asking the browser which element
//    sits under each pixel around it (the method of flow h).

export interface Target {
  name: string;
  width: number;
  height: number;
}

/** The size of the box that opens the chip when touched, found by walking out from the chip's centre. */
export async function chipTouchArea(page: Page, chip: Locator): Promise<{ width: number; height: number }> {
  const box = await chip.boundingBox();
  if (box === null) throw new Error("no chip");
  const label = await chip.getAttribute("aria-label");
  return page.evaluate(
    ([x, y, name]) => {
      const isChip = (px: number, py: number) => document.elementFromPoint(px, py)?.closest("button")?.getAttribute("aria-label") === name;
      let left = x;
      while (isChip(left - 1, y)) left -= 1;
      let right = x;
      while (isChip(right + 1, y)) right += 1;
      let top = y;
      while (isChip(x, top - 1)) top -= 1;
      let bottom = y;
      while (isChip(x, bottom + 1)) bottom += 1;
      return { width: right - left + 1, height: bottom - top + 1 };
    },
    [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2), label] as const,
  );
}

/** Every visible control of the page that a finger can press, with the size of its target (chips: their ::after area is measured by the caller). */
export async function targetsOnPage(page: Page): Promise<Target[]> {
  return page.evaluate(() => {
    const out: { name: string; width: number; height: number }[] = [];
    const selector = 'a[href], button, input:not([type="hidden"]), select, textarea, [role="menuitem"], summary';
    for (const e of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      const cs = getComputedStyle(e);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      if ((e as HTMLButtonElement).disabled) continue;
      if (e.closest("aside[aria-label='Mobile Navigation']") !== null && e.getBoundingClientRect().right <= 1) continue;
      let box = e.getBoundingClientRect();
      if (e instanceof HTMLInputElement && (e.type === "radio" || e.type === "checkbox") && e.labels && e.labels.length > 0) box = e.labels[0].getBoundingClientRect();
      if (e.closest(".sr-only") !== null && !e.matches(":focus")) continue;
      if (box.width === 0 || box.height === 0) continue;
      // a source chip is measured by its hit area, not by its drawn box
      if (e.closest("[data-answer]") !== null && e.tagName === "BUTTON") continue;
      const name = (e.getAttribute("aria-label") ?? (e as HTMLInputElement).labels?.[0]?.textContent ?? e.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || e.tagName.toLowerCase();
      out.push({ name: `${e.tagName.toLowerCase()} "${name}"`, width: Math.round(box.width * 10) / 10, height: Math.round(box.height * 10) / 10 });
    }
    return out;
  });
}

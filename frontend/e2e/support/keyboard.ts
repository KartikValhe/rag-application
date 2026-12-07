import type { Page } from "@playwright/test";

// Keyboard helpers of step 6b-12c. They read the page the way a person who only has a keyboard meets it.

export interface Stop {
  /** What a screen reader would call it (aria-label, label text, text, title: in that order). Plain, for messages. */
  name: string;
  tag: string;
  role: string | null;
  tabindex: string | null;
  /** The element has a visible focus indicator (an outline or a ring) on itself or on one of its three parents. */
  indicator: boolean;
  /** The element is inside the visible area of the window (not parked off-screen). */
  onScreen: boolean;
  rect: { x: number; y: number; width: number; height: number };
}

/** The element that has the focus now, described. */
export async function focused(page: Page): Promise<Stop | null> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (el === null || el === document.body || el === document.documentElement) return null;
    const nameOf = (e: HTMLElement): string => {
      const aria = e.getAttribute("aria-label");
      if (aria) return aria.trim();
      const labelled = e.getAttribute("aria-labelledby");
      if (labelled) {
        const text = labelled
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? "")
          .join(" ")
          .trim();
        if (text) return text;
      }
      const labels = (e as HTMLInputElement).labels;
      if (labels && labels.length > 0) return (labels[0].textContent ?? "").trim();
      const text = (e.textContent ?? "").replace(/\s+/g, " ").trim();
      return text || e.getAttribute("title") || "";
    };
    const hasRing = (e: Element): boolean => {
      const cs = getComputedStyle(e);
      const outline = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0;
      const shadow = cs.boxShadow !== "none" && cs.boxShadow !== "";
      return outline || shadow;
    };
    let indicator = false;
    let node: Element | null = el;
    for (let i = 0; i < 4 && node !== null && !indicator; i += 1) {
      indicator = hasRing(node);
      node = node.parentElement;
    }
    const r = el.getBoundingClientRect();
    const onScreen = r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight;
    return {
      name: nameOf(el),
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role"),
      tabindex: el.getAttribute("tabindex"),
      indicator,
      onScreen,
      rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
    };
  });
}

/** Every element a Tab press can reach, in document order, as the browser sees it now (visible, enabled, not inert, tabindex 0 or none). */
export async function tabbablesInDocumentOrder(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const selector = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex], summary';
    const out: string[] = [];
    for (const e of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      if ((e as HTMLButtonElement).disabled) continue;
      const tabindex = e.getAttribute("tabindex");
      if (tabindex !== null && Number(tabindex) < 0) continue;
      if (e.closest("[inert]") !== null) continue;
      const cs = getComputedStyle(e);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      if (e.getClientRects().length === 0) continue;
      // a radio group is one stop, at the checked radio (or the first one when none is checked)
      if (e instanceof HTMLInputElement && e.type === "radio") {
        const group = Array.from(document.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(e.name)}"]`));
        const stop = group.find((r) => r.checked) ?? group[0];
        if (stop !== e) continue;
      }
      const aria = e.getAttribute("aria-label");
      const labels = (e as HTMLInputElement).labels;
      out.push((aria ?? (labels && labels.length > 0 ? labels[0].textContent : null) ?? e.textContent ?? "").replace(/\s+/g, " ").trim() || e.tagName.toLowerCase());
    }
    return out;
  });
}

/**
 * Press Tab from the start of the page until the focus leaves the page (or `max` presses), and describe every stop.
 * `fromStart` first puts the focus before the first element, so the first Tab reaches the first stop.
 */
export async function tabThrough(page: Page, max = 80): Promise<Stop[]> {
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo(0, 0);
    // Put the "sequential focus starting point" at the top of the document, so the next Tab reaches the first element.
    const probe = document.createElement("span");
    probe.setAttribute("tabindex", "-1");
    document.body.prepend(probe);
    probe.focus();
    probe.remove();
  });
  const stops: Stop[] = [];
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press("Tab");
    const now = await focused(page);
    if (now === null) break;
    stops.push(now);
  }
  return stops;
}

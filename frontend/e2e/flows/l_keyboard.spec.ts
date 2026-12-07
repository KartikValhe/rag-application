import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { focused, tabbablesInDocumentOrder, tabThrough } from "../support/keyboard.ts";
import { byName, historyButton } from "../support/states.ts";
import { composer } from "../support/ui.ts";

// Flow l (step 6b-12c): the keyboard and the focus. Tab order, visible focus, the Sources panel, the delete dialog, the radio group, and no
// keyboard trap anywhere. Every title carries @phone, so it also runs on the 390 x 844 touch project (a keyboard still works there).

/** The sidebar and the top bar come first in the page; what matters for the chat is the order inside <main>. */
async function mainStops(page: Page, names: string[]): Promise<string[]> {
  const inMain = await page.evaluate(() => {
    const main = document.querySelector("main");
    const names: string[] = [];
    for (const e of Array.from(document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]"))) {
      if (!main?.contains(e) || (e as HTMLButtonElement).disabled) continue;
      const t = e.getAttribute("tabindex");
      if (t !== null && Number(t) < 0) continue;
      if (e.getClientRects().length === 0 || getComputedStyle(e).visibility === "hidden") continue;
      names.push((e.getAttribute("aria-label") ?? e.textContent ?? "").replace(/\s+/g, " ").trim());
    }
    return names;
  });
  return names.filter((n) => inMain.includes(n));
}

test.describe("flow l: keyboard and focus", () => {
  test("Tab order follows the page, every stop is on screen and has a visible focus indicator: chat empty, answered, history @phone", async ({ page, context, mock, guard }) => {
    for (const name of ["chat empty", "chat answered with chips", "history list", "chat menu open"]) {
      await mock.reset();
      await byName(name).open({ page, context, mock, guard });
      if (name === "chat menu open") await page.keyboard.press("Escape");
      const stops = await tabThrough(page);
      const expected = await tabbablesInDocumentOrder(page);
      // The Tab sequence is the document order of the page (no positive tabindex, nothing skipped, nothing reached twice).
      expect(stops.map((s) => s.name), `${name}: tab order`).toEqual(expected);
      expect(stops.filter((s) => s.tabindex !== null && Number(s.tabindex) > 0), `${name}: positive tabindex`).toEqual([]);
      expect(stops.filter((s) => !s.onScreen).map((s) => `${s.name} at ${s.rect.x},${s.rect.y}`), `${name}: a stop outside the window`).toEqual([]);
      expect(stops.filter((s) => !s.indicator).map((s) => s.name), `${name}: no visible focus indicator`).toEqual([]);
    }
  });

  test("the order inside the chat is History, New chat, the more menu, the answer's chips and Sources, the thumbs, the question box @phone", async ({ page, context, mock, guard }) => {
    await byName("chat answered with chips").open({ page, context, mock, guard });
    const stops = await tabThrough(page);
    const names = await mainStops(page, stops.map((s) => s.name));
    const wanted = ["History", "New chat", "More options", "Source 1", "Sources (1)", "Good answer", "Not a good answer", "Your question"];
    expect(names).toEqual(wanted);
  });

  test("Send, Stop, the chips, History and the settings radios can be reached and show where the focus is @phone", async ({ page, context, mock, guard }) => {
    // Send (typed question) and its focus ring
    await mock.defaultPlan({ delayMs: 500 });
    await byName("chat typed question").open({ page, context, mock, guard });
    await composer(page).focus();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toMatchObject({ name: "Send", indicator: true });
    // Pressing Send with the keyboard sends; then Stop sits where Send was and is the next stop after the box.
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
    await composer(page).focus();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toMatchObject({ name: "Stop", indicator: true });
    // History
    await historyButton(page).focus();
    expect(await focused(page)).toMatchObject({ name: "History", indicator: true });
  });

  test("the radios of Settings are reached by Tab, and the arrow keys move and choose @phone", async ({ page, context, mock, guard }) => {
    await byName("settings").open({ page, context, mock, guard });
    const stops = await tabThrough(page);
    const radio = stops.find((s) => s.name === "English");
    expect(radio, "the English radio is a Tab stop").toBeDefined();
    expect(radio?.indicator, "the radio group shows where the focus is").toBe(true);
    // exactly ONE stop for the whole group
    expect(stops.filter((s) => s.name === "English" || s.name === "मराठी")).toHaveLength(1);
    await page.getByRole("radio", { name: "English" }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "मराठी" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "मराठी" })).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByRole("radio", { name: "English" })).toBeChecked();
    await expect(page.getByRole("radio", { name: "English" })).toBeFocused();
  });

  test("Sources panel: an inline disclosure. A chip moves the focus to its source, there is no trap, Escape does not close it @phone", async ({ page, context, mock, guard }) => {
    await byName("chat answered with chips").open({ page, context, mock, guard });
    const chip = page.getByRole("button", { name: /^Source 1/ });
    await chip.focus();
    await page.keyboard.press("Enter");
    await expect(chip).toHaveAttribute("aria-expanded", "true");
    // The focus moved into the list, onto the source that belongs to the chip.
    const inList = await page.evaluate(() => document.activeElement?.closest("ol")?.getAttribute("aria-label") ?? null);
    expect(inList).toBe("List of sources");
    expect(await focused(page)).toMatchObject({ indicator: true });
    // Design (SourcesPanel.tsx): the panel is part of the page, not a dialog: no focus trap. Tab leaves it forward, Shift+Tab goes back.
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.closest("ol") ?? null)).toBeNull();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Shift+Tab");
    // Escape does nothing here (backlog B203: an optional "Escape returns to the chip"); the panel stays open and the focus is not lost.
    await page.keyboard.press("Escape");
    await expect(chip).toHaveAttribute("aria-expanded", "true");
    expect(await focused(page)).not.toBeNull();
    // The toggle closes it with the keyboard and keeps the focus on itself.
    const toggle = page.getByRole("button", { name: /^Sources/ });
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(chip).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toBeFocused();
  });

  test("the delete dialog: focus on the safe button, Tab stays inside, Escape cancels, focus comes back @phone", async ({ page, context, mock, guard }) => {
    await byName("history list").open({ page, context, mock, guard });
    const trash = page.getByTestId("history-row").first().getByRole("button", { name: "Delete chat" });
    await trash.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    // Tab cycles Cancel -> Delete -> Close -> Cancel and never leaves; Shift+Tab goes the other way round.
    const inside = async () => page.evaluate(() => document.activeElement?.closest('[role="alertdialog"]') !== null);
    const seen: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      await page.keyboard.press("Tab");
      expect(await inside(), `Tab ${i + 1} left the dialog`).toBe(true);
      seen.push((await focused(page))?.name ?? "");
    }
    expect(new Set(seen).size, `three controls: ${seen.join(", ")}`).toBe(3);
    expect(seen).toContain("Cancel");
    expect(seen).toContain("Close");
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press("Shift+Tab");
      expect(await inside(), `Shift+Tab ${i + 1} left the dialog`).toBe(true);
    }
    // Escape cancels, nothing is deleted, and the focus goes back to the button that opened the dialog.
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("history-row")).toHaveCount(2);
    expect(await mock.calls("DELETE", /\/chat\/conversations\//)).toHaveLength(0);
    await expect(trash).toBeFocused();
  });

  test("phone: the navigation drawer is out of the page until opened, then holds the focus, and Escape closes it and returns the focus @phone-only", async ({ page, context, mock, guard }) => {
    await byName("chat empty").open({ page, context, mock, guard });
    await expect(page.getByRole("navigation", { name: "Sidebar Navigation" })).toHaveCount(0);
    const hamburger = page.getByRole("button", { name: "Open mobile navigation" });
    await hamburger.focus();
    await page.keyboard.press("Enter");
    const nav = page.getByRole("navigation", { name: "Sidebar Navigation" });
    await expect(nav).toBeVisible();
    // the focus is inside the drawer, and Tab does not leave it
    const inside = () => page.evaluate(() => document.activeElement?.closest("aside") !== null);
    await expect.poll(inside).toBe(true);
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press("Tab");
      expect(await inside(), `Tab ${i + 1} left the drawer`).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(nav).toHaveCount(0);
    await expect(hamburger).toBeFocused();
  });

  test("the menu: Escape closes it and gives the focus back to its button; Tab never gets stuck @phone", async ({ page, context, mock, guard }) => {
    await byName("chat menu open").open({ page, context, mock, guard });
    await expect(page.getByRole("menuitem", { name: "Delete chat" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "More options" })).toBeFocused();
  });

  for (const name of ["login", "chat empty", "history list", "settings", "no-access", "403 page", "student classes list", "student classes failed", "teacher preview chat", "admin table page"]) {
    test(`no keyboard trap on ${name}: Tab reaches every control once, Shift+Tab walks back @phone`, async ({ page, context, mock, guard }) => {
      await byName(name).open({ page, context, mock, guard });
      const forward = await tabThrough(page, 120);
      const all = await tabbablesInDocumentOrder(page);
      expect(forward.map((s) => s.name), `${name}: Tab reaches every control, in order`).toEqual(all);
      expect(forward.length, `${name}: the focus leaves the page at the end (no loop)`).toBeLessThan(120);
      // Backwards from the end.
      const names: string[] = [];
      for (let i = 0; i < forward.length; i += 1) {
        await page.keyboard.press("Shift+Tab");
        const now = await focused(page);
        if (now === null) break;
        names.push(now.name);
      }
      expect(names, `${name}: Shift+Tab walks the same controls back`).toEqual([...forward.map((s) => s.name)].reverse());
    });
  }
});

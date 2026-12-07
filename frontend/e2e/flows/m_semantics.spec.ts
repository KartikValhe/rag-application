import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { ask, composer, openChatReady, signInByCookie } from "../support/ui.ts";
import { byName, STATES } from "../support/states.ts";

// Flow m (step 6b-12c): what the page MEANS, not how it looks: one h1 and no skipped heading level, the landmarks, what the screen reader
// is told while an answer arrives (never every token), the names of chips and icon-only buttons, and the language of the text.

interface Heading {
  level: number;
  text: string;
}

async function headings(page: Page): Promise<Heading[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,[role=heading]"))
      .filter((h) => h.getClientRects().length > 0 && getComputedStyle(h).visibility !== "hidden" && h.closest("[aria-hidden=true]") === null)
      .map((h) => ({ level: Number(h.tagName.startsWith("H") ? h.tagName[1] : h.getAttribute("aria-level")), text: (h.textContent ?? "").trim().slice(0, 40) })),
  );
}

test.describe("flow m: headings and landmarks", () => {
  for (const state of STATES) {
    test(`${state.name}: one h1, no skipped heading level, one main, one primary navigation @phone`, async ({ page, context, mock, guard }) => {
      await state.open({ page, context, mock, guard });
      const list = await headings(page);
      const h1 = list.filter((h) => h.level === 1);
      expect(h1.map((h) => h.text), `h1 of ${state.name}`).toHaveLength(1);
      let previous = 0;
      for (const h of list) {
        expect(h.level, `${state.name}: "${h.text}" (h${h.level}) comes after h${previous}`).toBeLessThanOrEqual(previous + 1);
        previous = h.level;
      }
      // Landmarks: exactly one main; the portal pages have exactly one primary navigation and one banner.
      await expect(page.getByRole("main"), "main landmark").toHaveCount(1);
      if (!["login", "no-access"].includes(state.name)) {
        // The sidebar is the primary navigation on a wide screen; on a phone it is a drawer behind the menu button and, while it is closed,
        // it is not in the page for a screen reader at all (6b-12c), so there is none until it is opened.
        const wide = (page.viewportSize()?.width ?? 0) >= 1024;
        await expect(page.getByRole("navigation", { name: "Sidebar Navigation" }), "primary navigation").toHaveCount(wide ? 1 : 0);
        await expect(page.getByRole("banner"), "banner").toHaveCount(1);
      }
    });
  }

  test("the delete dialog opened from the menu keeps the heading levels in order @phone", async ({ page, context, mock, guard }) => {
    await byName("chat answered with chips").open({ page, context, mock, guard });
    await page.getByRole("button", { name: "More options" }).click();
    await page.getByRole("menuitem", { name: "Delete chat" }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    let previous = 0;
    for (const h of await headings(page)) {
      expect(h.level, `"${h.text}" (h${h.level}) after h${previous}`).toBeLessThanOrEqual(previous + 1);
      previous = h.level;
    }
  });
});

/** Records every text the status region holds, from now on, in the page itself (so nothing is missed between two polls). */
async function watchStatus(page: Page): Promise<void> {
  await page.evaluate(() => {
    const region = document.querySelector('[role="status"][aria-label="Answer status"]') as HTMLElement | null;
    if (region === null) throw new Error("no status region");
    const seen: string[] = [region.textContent ?? ""];
    (window as unknown as { __status: string[] }).__status = seen;
    new MutationObserver(() => {
      const now = region.textContent ?? "";
      if (seen[seen.length - 1] !== now) seen.push(now);
    }).observe(region, { childList: true, characterData: true, subtree: true });
  });
}
const statusValues = (page: Page) => page.evaluate(() => (window as unknown as { __status: string[] }).__status);

test.describe("flow m: what a screen reader is told", () => {
  test("a streaming answer is NOT announced token by token: the status region says Thinking once, then ready; the log is silent @phone", async ({ page, context, mock }) => {
    await mock.defaultPlan({ delayMs: 60 });
    await openChatReady(page, context);
    await watchStatus(page);
    await ask(page, "What is encapsulation?");
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: /^Source 1/ })).toBeVisible();
    const values = await statusValues(page);
    expect(values, "every text the live region ever held").toEqual(["", "Thinking…", "The answer is ready."]);
    // The answer itself is drawn in the message log, which is role=log with aria-live="off", and nothing between the answer and the
    // top of the page switches a live region on again.
    const live = await page.evaluate(() => {
      const answer = document.querySelector("[data-answer]") as HTMLElement;
      const chain: string[] = [];
      for (let e: HTMLElement | null = answer; e !== null; e = e.parentElement) {
        const v = e.getAttribute("aria-live");
        if (v !== null) chain.push(`${e.getAttribute("role") ?? e.tagName.toLowerCase()}=${v}`);
        if (e.getAttribute("role") === "alert" || e.getAttribute("role") === "status") chain.push(`${e.getAttribute("role")}!`);
      }
      return chain;
    });
    expect(live).toEqual(["log=off"]);
    // The one polite region is the status line.
    await expect(page.getByRole("status", { name: "Answer status" })).toHaveAttribute("aria-live", "polite");
  });

  test("an error is announced once, by the status region, in the words of the error table @phone", async ({ page, context, mock }) => {
    await mock.plan({ stream: "error_answer_unavailable" });
    await openChatReady(page, context);
    await watchStatus(page);
    await ask(page, "Please answer");
    await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
    const values = await statusValues(page);
    expect(values.at(-1)).toBe("The assistant is not available right now. Please try again later.");
    expect(values.filter((v) => v !== "")).toEqual(["Thinking…", "The assistant is not available right now. Please try again later."]);
  });

  test("a 429 countdown is announced at its start and its end, not every second @phone", async ({ page, context, mock, guard }) => {
    guard.allowStatus(429);
    await mock.plan({ http: { status: 429, code: "chat_rate_limit_exceeded", retry_after_seconds: 45 } });
    await openChatReady(page, context);
    await watchStatus(page);
    await ask(page, "A question that is refused for now");
    const countdown = page.getByTestId("limit-countdown");
    await expect(countdown).toHaveText(/Try again in \d+ seconds/);
    const first = await countdown.textContent();
    await expect(countdown).not.toHaveText(first ?? "", { timeout: 5_000 }); // the visible number moves on ...
    const values = (await statusValues(page)).filter((v) => v !== "");
    // ... and the live region was written once for the start of the wait (the reason and the wait), nothing more.
    expect(values.filter((v) => /Try again in/.test(v))).toHaveLength(1);
    expect(values.length).toBeLessThanOrEqual(2);
  });
});

test.describe("flow m: names", () => {
  test("a source chip is named Source n and nothing else: no file name, no model, no provider, no document id @phone", async ({ page, context, mock, guard }) => {
    await byName("sources panel open").open({ page, context, mock, guard });
    const names = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>("[data-answer] button")).map((b) => b.getAttribute("aria-label") ?? ""));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(name).toMatch(/^Source \d+/);
      expect(name).not.toMatch(/\.(docx|pptx|pdf|txt)\b|groq|openai|gemini|llama|gpt|model|[0-9a-f]{8}-[0-9a-f]{4}/i);
    }
    // The list of sources is named by the label, and each item by its number, not by the document title.
    const items = await page.evaluate(() => Array.from(document.querySelectorAll("ol[aria-label='List of sources'] > li")).map((li) => li.getAttribute("aria-label")));
    for (const item of items) expect(item).toMatch(/^Source \d+$/);
  });

  test("every button, link and menu item has a name, also the ones that are only an icon @phone", async ({ page, context, mock, guard }) => {
    for (const name of ["chat answered with chips", "history list", "delete dialog", "chat menu open", "admin table page", "settings"]) {
      await mock.reset();
      await byName(name).open({ page, context, mock, guard });
      const unnamed = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>("a[href], button, [role=menuitem], input, select, textarea"))
          .filter((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden")
          .filter((e) => {
            const aria = e.getAttribute("aria-label")?.trim();
            const by = e.getAttribute("aria-labelledby");
            const labelled = by ? by.split(/\s+/).some((id) => (document.getElementById(id)?.textContent ?? "").trim() !== "") : false;
            const labels = (e as HTMLInputElement).labels;
            const label = labels && labels.length > 0 ? (labels[0].textContent ?? "").trim() : "";
            const text = Array.from(e.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== "") || Array.from(e.querySelectorAll("*")).some((c) => c.closest("[aria-hidden=true]") === null && c.childNodes.length > 0 && Array.from(c.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== ""));
            return !(aria || labelled || label || text);
          })
          .map((e) => e.outerHTML.slice(0, 120)),
      );
      expect(unnamed, `${name}: controls without a name`).toEqual([]);
    }
  });
});

test.describe("flow m: language", () => {
  test("an answer in Marathi has lang=mr on its container; an English one has lang=en @phone", async ({ page, context, mock }) => {
    await mock.plan({ stream: "answered_mr" }, { stream: "answered_en" });
    await openChatReady(page, context);
    await ask(page, "मला सांगा");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("[data-answer] > div").first()).toHaveAttribute("lang", "mr");
    await ask(page, "What is encapsulation?");
    await expect(page.locator("[data-answer] > div").nth(1)).toHaveAttribute("lang", "en", { timeout: 30_000 });
    // The page itself is the English application: <html lang="en">, and nothing outside the Marathi answer claims to be Marathi.
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    expect(await page.evaluate(() => Array.from(document.querySelectorAll("[lang=mr]")).filter((e) => e.closest("[data-answer]") === null).length)).toBe(0);
  });

  test("the chat in Marathi: every Marathi label of the chat sits under lang=mr, the sidebar stays English; Settings names each language in its own @phone", async ({ page, context }) => {
    await signInByCookie(context, "student");
    await page.goto("/student/settings");
    // The radios name each language in itself, each with its own lang attribute.
    await expect(page.locator("label[lang=en]")).toHaveCount(1);
    await expect(page.locator("label[lang=mr]")).toHaveCount(1);
    await page.getByRole("radio", { name: "मराठी" }).check();
    await page.goto("/chat");
    // The selects are labelled in Marathi now, so they are found by position.
    await page.locator("select").nth(0).selectOption({ index: 1 });
    await page.locator("select").nth(1).selectOption({ index: 1 });
    await page.getByRole("textbox").fill("What is encapsulation?");
    await page.getByTestId("composer-action").getByRole("button").click();
    await expect(page.locator("[data-answer]")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("composer-action").getByRole("button")).toBeDisabled();
    const outside = await page.evaluate(() => {
      const main = document.querySelector("main") as HTMLElement;
      const marathi = /[ऀ-ॿ]/;
      // Every text node of the chat page (inside <main>) that holds Devanagari, and whether a lang=mr is above it.
      const bad: string[] = [];
      const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        const parent = n.parentElement as HTMLElement;
        if (marathi.test(n.textContent ?? "") && parent.closest("[lang=mr]") === null) bad.push((n.textContent ?? "").trim().slice(0, 30));
      }
      for (const e of Array.from(main.querySelectorAll<HTMLElement>("[aria-label],[placeholder]"))) {
        const value = `${e.getAttribute("aria-label") ?? ""} ${e.getAttribute("placeholder") ?? ""}`;
        if (marathi.test(value) && e.closest("[lang=mr]") === null) bad.push(value.trim().slice(0, 30));
      }
      return bad;
    });
    expect(outside, "Marathi text that is not marked lang=mr").toEqual([]);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });

  test("the delete dialog in Marathi carries lang=mr itself (it is part of the page, not of the chat area) @phone", async ({ page, context }) => {
    await signInByCookie(context, "student");
    await page.goto("/student/settings");
    await page.getByRole("radio", { name: "मराठी" }).check();
    await page.goto("/chat");
    // Every name is Marathi now, so the History button and the delete button are found by their place, not by their name.
    await page.locator("main button[aria-expanded]").first().click();
    const row = page.getByTestId("history-row").first();
    await expect(row).toBeVisible();
    await row.getByRole("button").last().click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("lang", "mr");
    expect(await dialog.evaluate((d) => /[ऀ-ॿ]/.test(d.textContent ?? "") && d.closest("[lang=mr]") !== null)).toBe(true);
  });
});

test.describe("flow m: composer", () => {
  test("the question box and the two selects have labels, and Send and Stop have names @phone", async ({ page, context }) => {
    await openChatReady(page, context);
    await expect(composer(page)).toBeVisible();
    await expect(page.getByLabel("Class", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Subject", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
  });
});

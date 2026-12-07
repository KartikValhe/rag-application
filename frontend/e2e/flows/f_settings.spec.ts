import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { composer, signInByCookie } from "../support/ui.ts";

// Flow f: the chat language is chosen on the Settings page, survives a reload, and the chat keeps nothing else in the browser: its one
// key holds a language code, and no text of any question or answer is stored anywhere.
// The application itself (not the chat) also keeps the PUBLIC branding of the school in localStorage under app_branding_<tenant>
// (BrandingProvider, older than the chat; backlog B199). It is the only other key that is let through, by name, and its value is checked.
const BRANDING_KEY = "app_branding_acme";
function chatKeysOnly(local: Record<string, string>): Record<string, string> {
  const rest: Record<string, string> = {};
  for (const [key, value] of Object.entries(local)) if (key !== BRANDING_KEY) rest[key] = value;
  return rest;
}
async function storageDump(page: Page) {
  return page.evaluate(async () => {
    const local: Record<string, string> = {};
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i) as string;
      local[key] = localStorage.getItem(key) as string;
    }
    const session: Record<string, string> = {};
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const key = sessionStorage.key(i) as string;
      session[key] = sessionStorage.getItem(key) as string;
    }
    const databases = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
    const caches = typeof window.caches !== "undefined" ? await window.caches.keys() : [];
    return { local, session, indexedDb: databases.map((d) => d.name), caches, cookie: document.cookie };
  });
}

test.describe("flow f: chat language and what the browser keeps", () => {
  test("choose Marathi, reload, still Marathi; storage holds only the language code", async ({ page, context }) => {
    await signInByCookie(context, "student");
    await page.goto("/student/settings");
    const english = page.getByRole("radio", { name: "English" });
    const marathi = page.getByRole("radio", { name: "मराठी" });
    await expect(english).toBeChecked();

    await marathi.check();
    await expect(page.getByRole("status").filter({ hasText: "Chat language set to मराठी." })).toBeVisible();
    await expect(marathi).toBeChecked();

    await page.reload();
    await expect(page.getByRole("radio", { name: "मराठी" })).toBeChecked();

    // The chat itself now speaks Marathi, and still does after a reload.
    await page.goto("/chat");
    await expect(composer(page)).toHaveCount(0); // the English name of the box is gone
    await expect(page.getByRole("textbox")).toHaveAttribute("placeholder", /.+/);
    await expect(page.getByRole("textbox")).not.toHaveAttribute("placeholder", "Type your question");

    // Ask one question (in Marathi labels), then look at everything the browser stores.
    await chooseScopeAnyLanguage(page);
    await page.getByRole("textbox").fill("A distinctive question text 7Q9");
    await page.getByTestId("composer-action").getByRole("button").click();
    await expect(page.getByTestId("message-assistant").last()).toContainText("Encapsulation is the object-oriented", { timeout: 15_000 });

    const dump = await storageDump(page);
    expect(chatKeysOnly(dump.local)).toEqual({ chat_ui_language: "mr" });
    expect(Object.keys(dump.local).filter((k) => k !== "chat_ui_language")).toEqual([BRANDING_KEY]);
    const cached = JSON.parse(dump.local[BRANDING_KEY]) as { branding: Record<string, unknown> };
    expect(Object.keys(cached.branding).sort()).toEqual(["display_name", "favicon_url", "footer_text", "logo_url", "support_email", "tagline", "tokens", "version"]);
    expect(dump.session).toEqual({});
    expect(dump.indexedDb).toEqual([]);
    expect(dump.caches).toEqual([]);
    expect(dump.cookie).not.toMatch(/7Q9|Encapsulation/);
    expect(JSON.stringify(dump)).not.toMatch(/7Q9|Encapsulation|encapsulation/);
  });

  test("English again: the choice is stored as the code en, and the chat is English", async ({ page, context }) => {
    await signInByCookie(context, "student");
    await page.goto("/student/settings");
    await page.getByRole("radio", { name: "मराठी" }).check();
    await page.getByRole("radio", { name: "English" }).check();
    await page.goto("/chat");
    await expect(page.getByRole("textbox", { name: "Your question" })).toBeVisible();
    const dump = await storageDump(page);
    expect(chatKeysOnly(dump.local)).toEqual({ chat_ui_language: "en" });
  });
});

// The class and subject selects are labelled in the UI language, so in Marathi they are found by their position.
async function chooseScopeAnyLanguage(page: Page): Promise<void> {
  const selects = page.locator("select");
  await selects.nth(0).selectOption({ index: 1 });
  await selects.nth(1).selectOption({ index: 1 });
}

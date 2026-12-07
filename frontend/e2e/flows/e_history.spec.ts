import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { signInByCookie } from "../support/ui.ts";

// Flow e: history (list, open an old chat), the delete confirmation (Escape and Cancel keep the chat, Delete removes it), New chat,
// and the thumbs (one PUT, then the saved state). The mock starts the student with two stored chats.
const historyButton = (page: Page) => page.getByRole("button", { name: "History", exact: true });
const rows = (page: Page) => page.getByTestId("history-row");
const header = (page: Page) => page.getByTestId("chat-header");

async function openHistory(page: Page): Promise<void> {
  await historyButton(page).click();
  await expect(page.getByRole("list", { name: "List of chats" })).toBeVisible();
}

test.describe("flow e: history, delete, new chat, feedback", () => {
  test("the list is newest first, an old chat opens with its sources, and a thumb sends one PUT @phone", async ({ page, context, mock }) => {
    await signInByCookie(context, "student");
    await page.goto("/chat");
    await openHistory(page);
    await expect(rows(page)).toHaveCount(2);
    await expect(rows(page).first().getByTestId("history-title")).toHaveText("What is encapsulation?");
    await expect(rows(page).nth(1).getByTestId("history-title")).toHaveText("A question the notes do not cover");

    await rows(page).first().getByRole("link").click();
    await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("student-bubble")).toHaveText("What is encapsulation?");
    await expect(page.getByTestId("message-assistant")).toContainText("Encapsulation is the object-oriented");
    await expect(page.getByRole("button", { name: "Source 1" })).toBeVisible();
    // The class and subject of a stored chat are plain text, not pickers.
    await expect(page.getByLabel("Class", { exact: true })).toHaveCount(0);

    // Thumbs: pressing one sends nothing yet; Send feedback sends exactly one PUT; then the saved state shows.
    await page.getByRole("button", { name: "Good answer", exact: true }).click();
    expect(await mock.calls("PUT", /\/feedback$/)).toHaveLength(0);
    await page.getByRole("button", { name: "Send feedback" }).click();
    await expect(page.getByText("Thank you. Your feedback was saved.")).toBeVisible();
    const puts = await mock.calls("PUT", /\/feedback$/);
    expect(puts).toHaveLength(1);
    expect(puts[0].body).toMatchObject({ rating: "up" });
    await expect(page.getByRole("button", { name: "Good answer", exact: true })).toHaveAttribute("aria-pressed", "true");
  });

  test("delete: Escape and Cancel keep the chat, Delete removes it after one DELETE @phone @smoke", async ({ page, context, mock }) => {
    await signInByCookie(context, "student");
    await page.goto("/chat");
    await openHistory(page);
    const dialog = page.getByRole("alertdialog");

    // Escape keeps it.
    await rows(page).first().getByRole("button", { name: "Delete chat" }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Delete this chat?");
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(rows(page)).toHaveCount(2);
    expect(await mock.calls("DELETE", /\/chat\/conversations\//)).toHaveLength(0);

    // Cancel keeps it.
    await rows(page).first().getByRole("button", { name: "Delete chat" }).click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(rows(page)).toHaveCount(2);
    expect(await mock.calls("DELETE", /\/chat\/conversations\//)).toHaveLength(0);

    // Delete removes it: one request, and the row goes.
    await rows(page).first().getByRole("button", { name: "Delete chat" }).click();
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByTestId("history-title")).toHaveText("A question the notes do not cover");
    expect(await mock.calls("DELETE", /\/chat\/conversations\//)).toHaveLength(1);
  });

  test("an open chat is deleted from the menu and the page goes to a new chat; New chat starts empty @phone", async ({ page, context, mock }) => {
    await signInByCookie(context, "student");
    await page.goto("/chat");
    await openHistory(page);
    await rows(page).first().getByRole("link").click();
    await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId("student-bubble")).toBeVisible();

    // New chat: back to /chat, empty, the pickers are free again.
    await header(page).getByRole("link", { name: "New chat" }).click();
    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByText("Ask a question about your class material to begin.")).toBeVisible();
    await expect(page.getByLabel("Class", { exact: true })).toBeVisible();
    await expect(page.getByTestId("student-bubble")).toHaveCount(0);

    // Open it again and delete it through the menu.
    await openHistory(page);
    await rows(page).first().getByRole("link").click();
    await expect(page.getByTestId("student-bubble")).toBeVisible();
    await header(page).getByRole("button", { name: "More options" }).click();
    await page.getByRole("menuitem", { name: "Delete chat" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page).toHaveURL(/\/chat$/);
    expect(await mock.calls("DELETE", /\/chat\/conversations\//)).toHaveLength(1);
    await openHistory(page);
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByTestId("history-title")).toHaveText("A question the notes do not cover");
  });
});

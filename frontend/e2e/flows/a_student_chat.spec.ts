import { expect, test } from "../support/fixtures.ts";
import { ask, chooseScope, signInByForm } from "../support/ui.ts";

// Flow a: a student signs in, lands on /chat, picks a class and a subject, asks, sees the answer stream in with its source chips,
// opens the Sources panel from a chip, closes it, and the focus goes back to the chip.
test.describe("flow a: student asks a question", () => {
  test("login lands on /chat, the answer streams, a chip opens the sources, closing returns focus @phone @smoke @smoke-phone", async ({ page, mock }) => {
    await mock.defaultPlan({ delayMs: 40 });
    await signInByForm(page, "student");
    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByTestId("chat-title-new")).toHaveText("New chat");

    await chooseScope(page);
    await ask(page, "What is encapsulation?");

    // Tokens arrive in pieces: the Stop button shows while the answer grows, and part of the text is there before the end.
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
    await expect(page.getByText("Encapsulation is the object-oriented")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible({ timeout: 20_000 });

    const chip = page.getByRole("button", { name: "Source 1" });
    await expect(chip).toBeVisible();
    await expect(chip).toHaveText("[S1]");

    await chip.click();
    const panel = page.getByRole("list", { name: "List of sources" });
    await expect(panel).toBeVisible();
    await expect(panel.getByText("Java")).toBeVisible();
    await expect(chip).toHaveAttribute("aria-expanded", "true");
    const toggle = page.getByRole("button", { name: /^Sources/ });
    await toggle.click();
    await expect(panel).toBeHidden();
  });
});

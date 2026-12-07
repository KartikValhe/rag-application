import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { composer, openChatReady } from "../support/ui.ts";

// Flow i: Stop takes the place of Send, so the second tap of a quick double tap on Send lands on Stop. The answer must keep running.
// A deliberate Stop a moment later must still stop it. The stream is slow (150 ms an event) so there is time to tap.
const STOPPED = "The answer stopped part-way. You can ask again.";
const answerLength = async (page: Page) => (await page.getByTestId("message-assistant").last().innerText()).length;

async function startSlowTurn(page: Page): Promise<void> {
  await composer(page).fill("Explain encapsulation slowly");
}

/** The answer is still being written and keeps growing, and nothing says it stopped. */
async function expectStillRunning(page: Page): Promise<void> {
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  const before = await answerLength(page);
  await expect.poll(() => answerLength(page), { timeout: 5_000 }).toBeGreaterThan(before);
  await expect(page.getByText(STOPPED)).toHaveCount(0);
}

test.describe("flow i: double tap on Send does not stop the answer", () => {
  test.beforeEach(async ({ mock }) => {
    await mock.defaultPlan({ delayMs: 150 });
  });

  test("a double click on Send sends one question and the answer keeps running @phone @smoke", async ({ page, context, mock }) => {
    await openChatReady(page, context);
    await startSlowTurn(page);
    await page.getByRole("button", { name: "Send", exact: true }).dblclick();
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
    await expectStillRunning(page);
    expect(await mock.calls("POST", /\/messages$/)).toHaveLength(1);
  });

  test("two quick single clicks 100 ms apart (each one a first click) do not stop the answer", async ({ page, context, mock }) => {
    await openChatReady(page, context);
    await startSlowTurn(page);
    const send = page.getByRole("button", { name: "Send", exact: true });
    const box = await send.boundingBox();
    if (box === null) throw new Error("no Send button");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.click(x, y);
    await page.waitForTimeout(100);
    await page.mouse.click(x, y);
    await expectStillRunning(page);
    expect(await mock.calls("POST", /\/messages$/)).toHaveLength(1);
  });

  test("a double tap with a finger 120 ms apart does not stop the answer @phone-only", async ({ page, context, mock }) => {
    await openChatReady(page, context);
    await startSlowTurn(page);
    const box = await page.getByRole("button", { name: "Send", exact: true }).boundingBox();
    if (box === null) throw new Error("no Send button");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.touchscreen.tap(x, y);
    await page.waitForTimeout(120);
    await page.touchscreen.tap(x, y);
    await expectStillRunning(page);
    expect(await mock.calls("POST", /\/messages$/)).toHaveLength(1);
  });

  test("a slower double tap, 300 ms apart, does not stop the answer either @phone-only", async ({ page, context, mock }) => {
    await openChatReady(page, context);
    await startSlowTurn(page);
    const box = await page.getByRole("button", { name: "Send", exact: true }).boundingBox();
    if (box === null) throw new Error("no Send button");
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.touchscreen.tap(x, y);
    await page.waitForTimeout(300);
    await page.touchscreen.tap(x, y);
    await expectStillRunning(page);
    expect(await mock.calls("POST", /\/messages$/)).toHaveLength(1);
  });

  test("a deliberate Stop after the first moment still stops it @phone", async ({ page, context, mock }) => {
    await openChatReady(page, context);
    await startSlowTurn(page);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
    await expect(page.getByTestId("message-assistant").last()).toContainText("Encapsulation");
    await page.waitForTimeout(700);
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByText(STOPPED).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
    expect(await mock.calls("POST", /\/messages$/)).toHaveLength(1);
  });
});

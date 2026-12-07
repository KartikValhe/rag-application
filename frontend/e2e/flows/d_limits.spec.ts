import { expect, test } from "../support/fixtures.ts";
import { ask, composer, openChatReady, pageText, TECHNICAL_TEXT } from "../support/ui.ts";

// Flow d: a 429 shows a countdown computed from an end time (the page clock is faked and jumped), Try again and Send come back when it
// ends, and the same question is sent again with the SAME client_request_id. The daily limit shows its own text, no countdown, no
// button, and nothing is sent by itself however long the page stays open.
test.describe("flow d: limits", () => {
  test("429: countdown from the end timestamp, Send and Try again return when it ends @phone @smoke", async ({ page, context, mock, guard }) => {
    guard.allowStatus(429);
    await page.clock.install();
    await mock.plan({ http: { status: 429, code: "chat_rate_limit_exceeded", retry_after_seconds: 45 } });
    await openChatReady(page, context);
    await ask(page, "A question that is refused for now");

    await expect(page.getByText("You are asking questions too quickly. Please slow down a little.").first()).toBeVisible();
    const countdown = page.getByTestId("limit-countdown");
    await expect(countdown).toHaveText(/Try again in (4[3-5]) seconds/);
    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeDisabled();

    // The box stays usable, but Send is off while the countdown runs.
    await composer(page).fill("Another question typed while waiting");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();

    // Ten seconds later: the number is computed from the end time, not counted.
    await page.clock.fastForward(10_000);
    await expect(countdown).toHaveText(/Try again in (3[3-6]) seconds/);

    await page.clock.fastForward(40_000);
    await expect(countdown).toHaveText("You can try again now");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();

    // Nothing was sent by itself.
    expect(await mock.calls("POST", /\/messages$/)).toHaveLength(1);

    // Empty the box: the same question can be tried again (same id). Then the answer comes.
    await composer(page).fill("");
    await expect(retry).toBeEnabled();
    await retry.click();
    await expect(page.getByTestId("message-assistant").last()).toContainText("Encapsulation is the object-oriented");
    const sent = await mock.calls("POST", /\/messages$/);
    expect(sent).toHaveLength(2);
    const ids = sent.map((e) => (e.body as { client_request_id: string }).client_request_id);
    expect(ids[1]).toBe(ids[0]);
  });

  test("the daily limit: its own text, no countdown, no Try again, and nothing is sent by itself @phone", async ({ page, context, mock, guard }) => {
    guard.allowStatus(429);
    await page.clock.install();
    await mock.plan({ http: { status: 429, code: "chat_daily_limit_reached", retry_after_seconds: 7200 } });
    await openChatReady(page, context);
    await ask(page, "One question too many today");

    await expect(page.getByText("You have used today's questions. Please try again later.").first()).toBeVisible();
    await expect(page.getByTestId("limit-countdown")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
    expect(await pageText(page)).not.toMatch(TECHNICAL_TEXT);

    // Hours pass on the page clock: still nothing is sent, and the text stays.
    await page.clock.fastForward(3 * 3600 * 1000);
    await page.clock.fastForward(60_000);
    await expect(page.getByText("You have used today's questions. Please try again later.").first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
    expect(await mock.calls("POST", /\/messages$/)).toHaveLength(1);
  });
});

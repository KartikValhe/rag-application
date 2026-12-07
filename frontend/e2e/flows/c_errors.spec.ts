import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { ask, openChatReady, pageText, TECHNICAL_TEXT } from "../support/ui.ts";

// Flow c: error streams, a stalled stream and an interrupted stream. The page shows our own friendly text, a way to go on, and no
// technical detail anywhere. A partial answer stays on the screen, marked as incomplete.
const lastAnswer = (page: Page) => page.getByTestId("message-assistant").last();
const INTERRUPTED = "The answer stopped part-way. You can ask again.";

test.describe("flow c: errors, stalls and interruptions", () => {
  for (const [stream, friendly] of [
    ["error_answer_unavailable", "The assistant is not available right now. Please try again later."],
    ["error_internal", "Something went wrong. Please try again later."],
  ] as const) {
    test(`${stream}: friendly text, Ask again, no technical detail${stream === "error_answer_unavailable" ? " @smoke" : ""}`, async ({ page, context, mock }) => {
      await mock.plan({ stream });
      await openChatReady(page, context);
      await ask(page, "Please answer");
      await expect(lastAnswer(page)).toContainText(friendly);
      // An error that arrives inside the stream is asked again with a NEW id: the button is Ask again.
      await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
      const text = await pageText(page);
      expect(text).not.toMatch(TECHNICAL_TEXT);
      // No half answer: these streams carry no token.
      await expect(page.locator("[data-answer]")).toHaveCount(0);
    });
  }

  test("an HTTP 500 shows the same kind of friendly text, and the server's message (a stack-trace canary) never reaches the page", async ({ page, context, mock, guard }) => {
    guard.allowStatus(500);
    await mock.plan({ http: { status: 500, code: "internal_error" } });
    await openChatReady(page, context);
    await ask(page, "Please answer");
    await expect(lastAnswer(page)).toContainText("Something went wrong. Please try again later.");
    // An error before the stream is retried with the SAME id after a wait: a countdown and a Try again that is off until it ends.
    await expect(page.getByTestId("limit-countdown")).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeDisabled();
    expect(await pageText(page)).not.toMatch(TECHNICAL_TEXT);
  });

  test("a stalled stream: after 30 seconds without a byte the answer is marked as stopped and the partial text stays", async ({ page, context, mock }) => {
    await page.clock.install();
    // Meta and eleven real tokens, then nothing at all.
    await mock.plan({ stream: "answered_en", stallAfter: 12 });
    await openChatReady(page, context);
    await ask(page, "A long question");
    await expect(lastAnswer(page)).toContainText("Encapsulation is the object-oriented");
    await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
    await page.clock.fastForward(31_000);
    // The connection dies, the app looks for the stored answer (3 s later), finds the stopped row and shows the interrupted state.
    await page.clock.fastForward(5_000);
    await expect(lastAnswer(page).getByText(INTERRUPTED)).toBeVisible();
    await expect(lastAnswer(page)).toContainText("Encapsulation is the object-oriented");
    await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
    expect(await pageText(page)).not.toMatch(TECHNICAL_TEXT);
  });

  test("a stream that ends in the middle of an answer: the same stopped state, the partial text stays", async ({ page, context, mock }) => {
    await page.clock.install();
    await mock.plan({ stream: "answered_en", cutAfter: 12 });
    await openChatReady(page, context);
    await ask(page, "A long question");
    await expect(lastAnswer(page)).toContainText("Encapsulation is the object-oriented");
    await page.clock.fastForward(5_000);
    await expect(lastAnswer(page).getByText(INTERRUPTED)).toBeVisible();
    await expect(lastAnswer(page)).toContainText("Encapsulation is the object-oriented");
    await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
    // Marked as incomplete: no source chips and no thumbs under a half answer.
    await expect(page.getByTestId("feedback")).toHaveCount(0);
    expect(await pageText(page)).not.toMatch(TECHNICAL_TEXT);
  });

  test("a cut with a stored answer that never completes: after 2.5 minutes the stopped line and Ask again appear", async ({ page, context, mock }) => {
    await page.clock.install();
    await mock.plan({ stream: "answered_en", cutAfter: 12, storedAfterCut: "pending" });
    await openChatReady(page, context);
    await ask(page, "A long question");
    await expect(page.getByTestId("poll-working")).toBeVisible();
    await page.clock.fastForward(5_000);
    await expect(page.getByTestId("poll-working")).toBeVisible();
    await page.clock.fastForward(160_000);
    await expect(lastAnswer(page).getByText(INTERRUPTED)).toBeVisible();
    await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
    await expect(page.getByTestId("poll-working")).toHaveCount(0);
  });
});

test.describe("flow c: the browser loses its connection", () => {
  test("offline in the middle of an answer: the partial text stays and the stored answer is found when the network is back", async ({ page, context, mock }) => {
    await page.clock.install();
    await mock.plan({ stream: "answered_en", stallAfter: 12 });
    await openChatReady(page, context);
    await ask(page, "A long question");
    await expect(lastAnswer(page)).toContainText("Encapsulation is the object-oriented");
    // Offline does not break a connection that is already open at once; the app notices after 30 seconds without a byte.
    await context.setOffline(true);
    await page.clock.fastForward(31_000);
    await expect(page.getByTestId("poll-working")).toBeVisible();
    await context.setOffline(false);
    // A small step: it passes the 3-second look for the stored answer but not the 15-second time limit of the requests that start
    // when the network returns (the page clock is fake, so a big jump would time them out).
    await page.clock.fastForward(4_000);
    await expect(lastAnswer(page).getByText(INTERRUPTED)).toBeVisible();
    await expect(lastAnswer(page)).toContainText("Encapsulation is the object-oriented");
    await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
    expect(await pageText(page)).not.toMatch(TECHNICAL_TEXT);
  });
});

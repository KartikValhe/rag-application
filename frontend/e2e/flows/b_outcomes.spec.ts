import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures.ts";
import { ask, openChatReady } from "../support/ui.ts";

// Flow b: the outcomes that are not a plain answer each show their own text and notice, and none shows a sources panel it has no sources for.
const lastAnswer = (page: Page) => page.getByTestId("message-assistant").last();
const sourcesToggle = (page: Page) => page.getByRole("button", { name: /^Sources/ });

test.describe("flow b: refusal, not found, retrieval-only and timetable answers", () => {
  test("refused by the model: the refusal text, the notice, Ask again, no sources @smoke", async ({ page, context, mock }) => {
    await mock.plan({ stream: "refused_by_model_en" });
    await openChatReady(page, context);
    await ask(page, "Something the notes do not cover");
    await expect(lastAnswer(page)).toContainText("I couldn't find this in your class material. Try asking in a different way, or ask your teacher.");
    await expect(lastAnswer(page)).toContainText("This could not be answered from your class material.");
    await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expect(sourcesToggle(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Source \d/ })).toHaveCount(0);
  });

  test("a draft that the server retracts is replaced by the refusal, with none of the draft left", async ({ page, context, mock }) => {
    // Twelve real tokens of an answer, then the real retraction. Slow, so the draft is on the screen first.
    await mock.plan({ stream: "derived_tokens_then_refused", delayMs: 250 });
    await openChatReady(page, context);
    await ask(page, "A question that starts well");
    await expect(lastAnswer(page)).toContainText("Encapsulation");
    await expect(lastAnswer(page)).toContainText("I couldn't find this in your class material", { timeout: 15_000 });
    await expect(lastAnswer(page)).not.toContainText("Encapsulation");
    await expect(lastAnswer(page)).not.toContainText("object-oriented");
    await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
    await expect(sourcesToggle(page)).toHaveCount(0);
  });

  for (const [stream, snippet] of [
    ["not_found_en", "I couldn't find this in your class material"],
    ["not_found_mr", "हे तुमच्या वर्गाच्या साहित्यात सापडले नाही"],
  ] as const) {
    test(`not found (${stream}): its own text and notice, Ask again @smoke`, async ({ page, context, mock }) => {
      await mock.plan({ stream });
      await openChatReady(page, context);
      await ask(page, "What is the capital of Mars?");
      await expect(lastAnswer(page)).toContainText(snippet);
      await expect(lastAnswer(page)).toContainText("This could not be answered from your class material.");
      await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
      await expect(sourcesToggle(page)).toHaveCount(0);
    });
  }

  test("retrieval-only fallback: the passages-only notice and a working sources panel", async ({ page, context, mock }) => {
    await mock.plan({ stream: "fallback_retrieval_only_mr" });
    await openChatReady(page, context);
    await ask(page, "Explain everything in detail");
    await expect(lastAnswer(page)).toContainText("Showing passages from your class material only.");
    await expect(page.getByRole("button", { name: "Ask again" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
    await expect(sourcesToggle(page)).toHaveText(/Sources\s*\(3\)/);
    await expect(page.getByRole("button", { name: /^Source \d/ })).toHaveCount(3);
    await sourcesToggle(page).click();
    await expect(page.getByRole("list", { name: "List of sources" }).getByRole("listitem")).toHaveCount(3);
  });

  test("timetable answer: the timetable notice, no sources, no thumbs", async ({ page, context, mock }) => {
    await mock.plan({ stream: "schedule_answered" });
    await openChatReady(page, context);
    await ask(page, "When is my next lecture?");
    await expect(lastAnswer(page)).toContainText("Next lecture: Tuesday");
    await expect(lastAnswer(page)).toContainText("This answer comes from your timetable.");
    await expect(sourcesToggle(page)).toHaveCount(0);
    await expect(page.getByTestId("feedback")).toHaveCount(0);
  });
});

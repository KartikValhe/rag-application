import type { BrowserContext, Page } from "@playwright/test";
import { BASE_URL } from "./env.ts";
import { MOCK_PASSWORD, USERS, type UserKey } from "../mock-api/data.ts";

/** Start already signed in: the mock's refresh cookie is what the app's boot probe turns into a session. */
export async function signInByCookie(context: BrowserContext, who: UserKey): Promise<void> {
  await context.addCookies([{ name: "mock_refresh", value: who, url: BASE_URL, httpOnly: true }]);
}

/** Sign in through the real login form. */
export async function signInByForm(page: Page, who: UserKey): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email Address").fill(USERS[who].email);
  await page.getByLabel("Password", { exact: true }).fill(MOCK_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
}

export async function chooseScope(page: Page, className = "Class 10-A", subject = "Mathematics"): Promise<void> {
  await page.getByLabel("Class", { exact: true }).selectOption({ label: className });
  await page.getByLabel("Subject", { exact: true }).selectOption({ label: subject });
}

export const composer = (page: Page) => page.getByRole("textbox", { name: "Your question" });

export async function ask(page: Page, question: string): Promise<void> {
  await composer(page).fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

/** Open the student chat page already signed in (cookie) and pick the default class and subject. */
export async function openChatReady(page: Page, context: BrowserContext, who: UserKey = "student"): Promise<void> {
  await signInByCookie(context, who);
  await page.goto("/chat");
  await chooseScope(page);
}

/** The text a technical detail would show up as. None of it may appear on the page. */
export const TECHNICAL_TEXT = /answer_unavailable|internal_error|stream_interrupted|schema_mismatch|rate_limit|CANARY-7f3a|stack trace|traceback|undefined|\[object|NaN|Error:|exception/i;

export async function pageText(page: Page): Promise<string> {
  return page.locator("body").innerText();
}

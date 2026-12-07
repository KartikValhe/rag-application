import type { BrowserContext, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { Guard } from "./fixtures.ts";
import type { Mock } from "./mock.ts";
import { ask, chooseScope, openChatReady, signInByCookie } from "./ui.ts";

// The screens of the accessibility checks (step 6b-12c), each reached the way a person reaches it. The scan, the heading and landmark
// checks and the reflow checks all use this one list, so every check looks at the same states.

export interface Env {
  page: Page;
  context: BrowserContext;
  mock: Mock;
  guard: Guard;
}

export const FORBIDDEN = /Access Required \(403\)/;
const FAKE_USER = (n: number) => ({ id: `00000000-0000-4000-8000-0000000009${String(n).padStart(2, "0")}`, email: `person.${n}@mock.invalid`, full_name: `Fake Person ${n}`, is_admin: false, status: "active", created_at: "2026-01-05T10:00:00Z" });

export const historyButton = (page: Page) => page.getByRole("button", { name: "History", exact: true });

export async function openHistory(page: Page): Promise<void> {
  await historyButton(page).click();
  await expect(page.getByRole("list", { name: "List of chats" })).toBeVisible();
}

async function answered(env: Env, who: "student" | "teacher" | "admin" = "student"): Promise<void> {
  const { page, context } = env;
  await signInByCookie(context, who);
  await page.goto(who === "student" ? "/chat" : "/preview/chat");
  await chooseScope(page);
  await ask(page, "What is encapsulation?");
  await expect(page.getByRole("button", { name: "Source 1" })).toBeVisible({ timeout: 30_000 });
}

export interface State {
  name: string;
  /** The page's own state is reached and ready to be looked at. */
  open: (env: Env) => Promise<void>;
}

export const STATES: readonly State[] = [
  {
    name: "login",
    open: async ({ page }) => {
      await page.goto("/login");
      await expect(page.getByRole("button", { name: "Sign In" })).toBeVisible();
    },
  },
  {
    name: "chat empty",
    open: async ({ page, context }) => {
      await signInByCookie(context, "student");
      await page.goto("/chat");
      await expect(page.getByRole("textbox", { name: "Your question" })).toBeVisible();
      await expect(page.getByLabel("Class", { exact: true })).toBeVisible();
    },
  },
  { name: "chat answered with chips", open: (env) => answered(env) },
  {
    name: "sources panel open",
    open: async (env) => {
      await answered(env);
      await env.page.getByRole("button", { name: "Source 1" }).click();
      await expect(env.page.getByRole("list", { name: "List of sources" })).toBeVisible();
    },
  },
  {
    name: "history list",
    open: async ({ page, context }) => {
      await signInByCookie(context, "student");
      await page.goto("/chat");
      await openHistory(page);
      await expect(page.getByTestId("history-row")).toHaveCount(2);
    },
  },
  {
    name: "delete dialog",
    open: async ({ page, context }) => {
      await signInByCookie(context, "student");
      await page.goto("/chat");
      await openHistory(page);
      await page.getByTestId("history-row").first().getByRole("button", { name: "Delete chat" }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await expect(page.getByRole("alertdialog").getByRole("button", { name: "Cancel" })).toBeFocused();
    },
  },
  {
    name: "chat typed question",
    open: async ({ page, context }) => {
      await openChatReady(page, context);
      await page.getByRole("textbox", { name: "Your question" }).fill("What is encapsulation?");
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    },
  },
  {
    name: "chat thinking",
    open: async ({ page, context, mock }) => {
      await mock.defaultPlan({ delayMs: 1500 });
      await openChatReady(page, context);
      await ask(page, "What is encapsulation?");
      await expect(page.getByTestId("thinking-indicator")).toBeVisible();
    },
  },
  {
    name: "chat streaming",
    open: async ({ page, context, mock }) => {
      await mock.defaultPlan({ delayMs: 400 });
      await openChatReady(page, context);
      await ask(page, "What is encapsulation?");
      await expect(page.locator("[data-answer]")).toBeVisible();
      await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
    },
  },
  {
    name: "chat menu open",
    open: async (env) => {
      await answered(env);
      await env.page.getByRole("button", { name: "More options" }).click();
      await expect(env.page.getByRole("menuitem", { name: "Delete chat" })).toBeVisible();
    },
  },
  {
    name: "chat error",
    open: async ({ page, context, mock }) => {
      await mock.plan({ stream: "error_answer_unavailable" });
      await openChatReady(page, context);
      await ask(page, "Please answer");
      await expect(page.getByRole("button", { name: "Ask again" })).toBeVisible();
    },
  },
  {
    name: "chat 429 countdown",
    open: async ({ page, context, mock, guard }) => {
      guard.allowStatus(429);
      await mock.plan({ http: { status: 429, code: "chat_rate_limit_exceeded", retry_after_seconds: 600 } });
      await openChatReady(page, context);
      await ask(page, "A question that is refused for now");
      await expect(page.getByTestId("limit-countdown")).toBeVisible();
    },
  },
  {
    name: "settings",
    open: async ({ page, context }) => {
      await signInByCookie(context, "student");
      await page.goto("/student/settings");
      await expect(page.getByRole("radio", { name: "English" })).toBeChecked();
    },
  },
  {
    name: "no-access",
    open: async ({ page, context }) => {
      await signInByCookie(context, "roleless");
      await page.goto("/no-access");
      await expect(page.getByRole("heading", { level: 1, name: "No access yet" })).toBeVisible();
    },
  },
  {
    name: "403 page",
    open: async ({ page, context }) => {
      await signInByCookie(context, "student");
      await page.goto("/teacher/dashboard");
      await expect(page.getByRole("heading", { name: FORBIDDEN })).toBeVisible();
    },
  },
  {
    name: "student classes list",
    open: async ({ page, context }) => {
      await signInByCookie(context, "student");
      await page.goto("/student/classes");
      await expect(page.getByRole("heading", { name: "Class 10-A" })).toBeVisible();
    },
  },
  {
    name: "student classes empty",
    open: async ({ page, context }) => {
      await page.route("**/api/v1/me/classes", (route) => route.fulfill({ status: 200, json: [] }));
      await signInByCookie(context, "student");
      await page.goto("/student/classes");
      await expect(page.getByText("No Enrolled Classes")).toBeVisible();
    },
  },
  {
    name: "student classes failed",
    open: async ({ page, context, guard }) => {
      guard.allowStatus(500);
      await page.route("**/api/v1/me/classes", (route) => route.fulfill({ status: 500, json: { detail: "MOCK: failed on purpose" } }));
      await signInByCookie(context, "student");
      await page.goto("/student/classes");
      await expect(page.getByText("We could not load this")).toBeVisible({ timeout: 20_000 });
    },
  },
  { name: "teacher preview chat", open: (env) => answered(env, "teacher") },
  { name: "admin preview chat", open: (env) => answered(env, "admin") },
  {
    name: "admin table page",
    open: async ({ page, context }) => {
      await page.route("**/api/v1/admin/users*", (route) => route.fulfill({ status: 200, json: { items: [FAKE_USER(1), FAKE_USER(2), FAKE_USER(3)], total: 3 } }));
      await signInByCookie(context, "admin");
      await page.goto("/admin/users");
      await expect(page.getByText("person.1@mock.invalid").locator("visible=true").first()).toBeVisible();
    },
  },
];

export const byName = (name: string): State => {
  const found = STATES.find((s) => s.name === name);
  if (!found) throw new Error(`no state called ${name}`);
  return found;
};

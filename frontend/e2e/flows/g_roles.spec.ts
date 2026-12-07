import { expect, test } from "../support/fixtures.ts";
import { ask, chooseScope, pageText, signInByForm } from "../support/ui.ts";

// Flow g: what each kind of user may open. A user with no role has /no-access and nothing else (B195 closed /dashboard too); a student
// who opens a teacher page gets the 403 with a way home; teachers and tenant admins use the chat only as the marked Preview; and a
// second person who signs in on the same browser sees nothing of the first person's chat.
const FORBIDDEN = /Access Required \(403\)/;

test.describe("flow g: roles", () => {
  test("a user with no role lands on /no-access and cannot open any portal URL, /dashboard included (B195) @smoke", async ({ page }) => {
    await signInByForm(page, "roleless");
    await expect(page).toHaveURL(/\/no-access$/);
    await expect(page.getByRole("heading", { level: 1, name: "No access yet" })).toBeVisible();
    await expect(page.getByText("Your account does not have access to a portal yet. Please ask your administrator to assign you a role.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();

    for (const path of ["/dashboard", "/student/dashboard", "/chat", "/student/settings", "/teacher/dashboard", "/teacher/settings", "/preview/chat", "/admin", "/admin/settings"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: FORBIDDEN }), path).toBeVisible();
      const back = page.getByRole("link", { name: "Go to the start page" });
      await expect(back, path).toHaveAttribute("href", "/no-access");
      expect(await pageText(page), path).not.toMatch(/Study assistant|Teaching Workspace|Admin Overview|Student Workspace/);
    }
    // The way back works, and Log out ends the session.
    await page.getByRole("link", { name: "Go to the start page" }).click();
    await expect(page).toHaveURL(/\/no-access$/);
    // An address that does not exist (the catch-all splat route) also ends here, not on a portal page.
    await page.goto("/no/such/page");
    await expect(page).toHaveURL(/\/no-access$/);
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page).toHaveURL(/\/login$/);
  });

  test("a student at a teacher page sees the 403 with the student-portal button, which leads to the chat @smoke", async ({ page, context }) => {
    await signInByForm(page, "student");
    await expect(page).toHaveURL(/\/chat$/);
    for (const path of ["/teacher/dashboard", "/admin"]) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: FORBIDDEN })).toBeVisible();
      await expect(page.getByRole("link", { name: "Go to student portal" })).toHaveAttribute("href", "/chat");
    }
    await page.getByRole("link", { name: "Go to student portal" }).click();
    await expect(page).toHaveURL(/\/chat$/);
    void context;
  });

  for (const [who, portalLink, portalPath] of [
    ["teacher", "Go to teacher portal", "/teacher/dashboard"],
    ["admin", "Go to admin portal", "/admin"],
  ] as const) {
    test(`a ${who} opens /preview/chat with the Preview badge and the Try the assistant entry, and not the student /chat @smoke`, async ({ page }) => {
      await signInByForm(page, who);
      await expect(page).toHaveURL(new RegExp(`${portalPath}$`));
      const entry = page.getByRole("link", { name: "Try the assistant" });
      await expect(entry).toBeVisible();
      await entry.click();
      await expect(page).toHaveURL(/\/preview\/chat$/);
      await expect(page.getByTestId("preview-badge")).toContainText("Preview");
      await expect(page.getByTestId("preview-badge")).toContainText("Your questions work like a student's and count against the same limits.");

      // The student page stays closed to them; the button leads to their own portal.
      await page.goto("/chat");
      await expect(page.getByRole("heading", { name: FORBIDDEN })).toBeVisible();
      await expect(page.getByRole("link", { name: portalLink })).toHaveAttribute("href", portalPath);
    });
  }

  // The catch-all splat route (path="*"): an address no page has goes to the login page, which sends a signed-in person to their own start page.
  // React Router's v7_relativeSplatPath flag (B198) changes how relative paths resolve inside splat routes; the app has none, and this pins it.
  test("an address that does not exist leads a visitor to /login, and a signed-in student to the chat @smoke", async ({ page }) => {
    for (const path of ["/no/such/page", "/student/no-such-page", "/teacher/no/such/deep/page"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/login$/);
      await expect(page.getByRole("heading", { level: 1 }), path).toBeVisible();
    }
    await signInByForm(page, "student");
    await expect(page).toHaveURL(/\/chat$/);
    await page.goto("/no/such/page");
    await expect(page).toHaveURL(/\/chat$/);
    await expect(page.getByTestId("chat-title-new")).toHaveText("New chat");
  });

  test("logout, then another person signs in: none of the first person's chat is there @smoke", async ({ page }) => {
    await signInByForm(page, "student");
    await expect(page).toHaveURL(/\/chat$/);
    await chooseScope(page);
    await ask(page, "First person private question A-4711");
    await expect(page.getByTestId("message-assistant").last()).toContainText("Encapsulation is the object-oriented", { timeout: 15_000 });
    await expect(page.getByTestId("student-bubble")).toHaveText("First person private question A-4711");

    await page.getByRole("button", { name: "Log Out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect(await pageText(page)).not.toMatch(/A-4711|Encapsulation/);

    await signInByForm(page, "student2");
    await expect(page).toHaveURL(/\/chat$/);
    expect(await pageText(page)).not.toMatch(/A-4711|Encapsulation|encapsulation/);
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(page.getByTestId("history-row")).toHaveCount(1);
    await expect(page.getByTestId("history-title")).toHaveText("Private question of the second student");
    const text = await pageText(page);
    expect(text).not.toMatch(/A-4711|What is encapsulation|A question the notes do not cover/);
  });
});

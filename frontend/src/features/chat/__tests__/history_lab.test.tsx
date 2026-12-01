// Step 6b-10: the "History and feedback" section of the development lab (/dev/chat-lab). Fake data only, no backend.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import fs from "node:fs";
import path from "node:path";
import HistoryLab from "../lab/HistoryLab";
import ChatLabPage from "../lab/ChatLabPage";
import { en } from "../i18n/en";
import { resetLanguageStore } from "../i18n/languageStore";
import { CONSOLE_METHODS, ROUTER_FUTURE } from "./pageHarness";

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  window.localStorage.clear();
  resetLanguageStore();
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const mount = () =>
  render(
    <MemoryRouter future={ROUTER_FUTURE}>
      <HistoryLab />
    </MemoryRouter>,
  );

describe("the lab section", () => {
  it("is part of the lab page, under its own heading, and carries a marker for the production-build test", () => {
    render(
      <MemoryRouter future={ROUTER_FUTURE}>
        <ChatLabPage />
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { name: "History and feedback" })).toBeTruthy();
    expect(fs.readFileSync(path.resolve(import.meta.dirname ?? ".", "../lab/HistoryLab.tsx"), "utf-8")).toContain("HISTORY_LAB_MARKER");
  });

  it("shows rows with a long title, a Devanagari title, a hostile title, a null subject and many rows, all as plain text", () => {
    mount();
    const titles = screen.getAllByTestId("history-title");
    expect(titles.length).toBeGreaterThanOrEqual(40);
    for (const node of titles) {
      expect(node.children.length).toBe(0);
      expect(node.childNodes.length).toBe(1);
    }
    const all = titles.map((t) => t.textContent ?? "");
    expect(all.some((t) => /विद्यार्थ्यांसाठी/.test(t))).toBe(true);
    expect(all.some((t) => t.includes("<img") && t.includes("javascript:"))).toBe(true);
    expect(all.some((t) => t.length > 200)).toBe(true);
    expect(screen.getAllByText(en["scope.subject.all"]).length).toBeGreaterThan(0);
    expect(document.querySelectorAll("script, img, iframe, [srcset], [onclick], [onerror]").length).toBe(0);
    for (const el of Array.from(document.querySelectorAll("*"))) for (const attr of Array.from(el.attributes)) expect(attr.value).not.toMatch(/javascript:|onerror|evil\.example/);
  });

  it("shows a feedback control in each state", () => {
    mount();
    const groups = screen.getAllByRole("group", { name: en["feedback.group"] });
    expect(groups.length).toBeGreaterThanOrEqual(5);
    const pressed = groups.map((g) => within(g).getAllByRole("button").filter((b) => b.getAttribute("aria-pressed") === "true").length);
    expect(pressed.some((n) => n === 0)).toBe(true);
    expect(pressed.some((n) => n === 1)).toBe(true);
    expect(screen.getAllByText(en["feedback.sent"]).length).toBeGreaterThan(0);
  });

  it("opens the confirmation dialog as an alert dialog that closes again", async () => {
    mount();
    await userEvent.click(screen.getByRole("button", { name: "Show the confirmation dialog" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(en["delete.confirm.title"])).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

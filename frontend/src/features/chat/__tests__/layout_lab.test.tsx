// Step 6b-13: the "Chat layout" section of the dev-only lab. A fake controller, no backend: every scenario of the owner's list is there,
// can be reviewed at phone width and at full width, and uses the real page parts (top bar, message list, composer).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LayoutLab from "../lab/LayoutLab";
import ChatLabPage from "../lab/ChatLabPage";
import { THINKING_SLOW_MS } from "../page/thinkingRules";
import { en } from "../i18n/en";
import { resetLanguageStore } from "../i18n/languageStore";
import { CONSOLE_METHODS } from "./pageHarness";
import { createManualTime } from "./timeRig";

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetLanguageStore();
  fetchSpy = vi.fn(() => Promise.reject(new Error("the lab must not call the network")));
  vi.stubGlobal("fetch", fetchSpy);
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const SCENARIOS = ["empty", "thinking", "slow", "streaming", "finished", "refusal", "error", "long", "hostile"];
const frame = () => screen.getByTestId("layout-lab-frame");
const choose = async (id: string) => userEvent.click(screen.getByRole("button", { name: new RegExp(`^${id}\\b`, "i") }));

describe("the Chat layout section", () => {
  it("lists every scenario of the brief and shows one of them in a frame", () => {
    render(<LayoutLab />);
    for (const id of SCENARIOS) expect(screen.getByRole("button", { name: new RegExp(`^${id}\\b`, "i") }), id).toBeTruthy();
    expect(frame()).toBeTruthy();
    expect(document.querySelector("[data-marker='LAYOUT_LAB_MARKER']")).toBeTruthy();
  });

  it("is part of the lab page, which still calls no backend and sets no inline style", () => {
    const { container } = render(<ChatLabPage />);
    expect(container.querySelector("[data-marker='LAYOUT_LAB_MARKER']")).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(container.querySelector("[style]")).toBeNull();
  });

  it("every scenario draws without a console message, a network call or an inline style", async () => {
    render(<LayoutLab />);
    for (const id of SCENARIOS) {
      await choose(id);
      expect(frame().getAttribute("data-scenario"), id).toBe(id);
      expect(frame().querySelector("[style]"), id).toBeNull();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("empty: the heading and the two selects, and no pill", async () => {
    render(<LayoutLab />);
    await choose("empty");
    expect(within(frame()).getByRole("heading", { level: 2, name: en["state.empty"] })).toBeTruthy();
    expect(within(frame()).getAllByRole("combobox").length).toBe(2);
    expect(within(frame()).queryByTestId("scope-pill")).toBeNull();
  });

  it("thinking: the dots, and the slow line only after 8 seconds on the injected clock", async () => {
    const time = createManualTime();
    render(<LayoutLab timers={time} />);
    await choose("thinking");
    expect(within(frame()).getByTestId("thinking-indicator")).toBeTruthy();
    expect(within(frame()).queryByText(en["thinking.slow"])).toBeNull();
    await act(async () => time.advance(THINKING_SLOW_MS));
    expect(within(frame()).queryByText(en["thinking.slow"])).not.toBeNull();
  });

  it("slow: the 8-second line is shown already (the scenario starts after the wait)", async () => {
    render(<LayoutLab />);
    await choose("slow");
    expect(within(frame()).getByTestId("thinking-indicator")).toBeTruthy();
    expect(await within(frame()).findByText(en["thinking.slow"])).toBeTruthy();
  });

  it("streaming: some text, a Stop button in the place of Send, and no dots", async () => {
    render(<LayoutLab />);
    await choose("streaming");
    expect(within(frame()).getByRole("button", { name: en["composer.stop"] })).toBeTruthy();
    expect(within(frame()).queryByRole("button", { name: en["composer.send"] })).toBeNull();
    expect(within(frame()).queryByTestId("thinking-indicator")).toBeNull();
    expect(frame().querySelector("[data-answer]")).not.toBeNull();
  });

  it("finished: an answer with source chips, a sources disclosure and the thumbs row", async () => {
    render(<LayoutLab />);
    await choose("finished");
    expect(within(frame()).getAllByRole("button", { name: /Source \d/ }).length).toBeGreaterThan(0);
    expect(within(frame()).getByTestId("feedback")).toBeTruthy();
  });

  it("refusal: the notice and an Ask again button in the same message", async () => {
    render(<LayoutLab />);
    await choose("refusal");
    const notices = within(frame()).getByTestId("message-notices");
    expect(within(notices).getByRole("button", { name: en["error.askAgain"] })).toBeTruthy();
    expect(within(frame()).getByTestId("feedback").closest('[data-testid="message-item"]')).toBe(notices.closest('[data-testid="message-item"]'));
  });

  it("error: the error text, a countdown, and Try again that is off while it counts", async () => {
    render(<LayoutLab />);
    await choose("error");
    expect(within(frame()).getByTestId("limit-countdown")).toBeTruthy();
    expect((within(frame()).getByRole("button", { name: en["error.retry"] }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("long: many messages inside one scrolling list", async () => {
    render(<LayoutLab />);
    await choose("long");
    expect(within(frame()).getAllByTestId("message-item").length).toBeGreaterThanOrEqual(15);
    expect(within(frame()).getByRole("log").className).toMatch(/overflow-y-auto/);
  });

  it("hostile: a hostile title and message are plain text, nothing active is drawn", async () => {
    render(<LayoutLab />);
    await choose("hostile");
    const title = within(frame()).getByTestId("chat-open-title");
    expect(title.children.length).toBe(0);
    expect(title.childNodes.length).toBe(1);
    const bubble = within(frame()).getAllByTestId("student-bubble")[0];
    expect(bubble.children.length).toBe(0);
    expect(frame().querySelector("img, script, iframe, style, math, [onerror], [srcset], [style], a[href^='javascript']")).toBeNull();
  });

  it("the frame can be narrowed to a phone width and widened again", async () => {
    render(<LayoutLab />);
    expect(frame().parentElement?.className).not.toMatch(/max-w-\[/);
    await userEvent.click(screen.getByRole("button", { name: /phone width/i }));
    expect(frame().parentElement?.className).toMatch(/max-w-\[/);
    await userEvent.click(screen.getByRole("button", { name: /full width/i }));
    expect(frame().parentElement?.className).not.toMatch(/max-w-\[/);
  });

  it("Send in the lab runs a fake turn: the dots at once, then text, then done; nothing is sent anywhere", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<LayoutLab />);
      await choose("empty");
      const box = within(frame()).getByLabelText(en["aria.composer"]);
      await userEvent.selectOptions(within(frame()).getAllByRole("combobox")[0], within(frame()).getAllByRole("option")[1]);
      await userEvent.selectOptions(within(frame()).getAllByRole("combobox")[1], within(frame()).getAllByRole("option", { name: /Mathematics/ })[0]);
      await userEvent.type(box, "A lab question?{Enter}");
      expect(within(frame()).getByText("A lab question?")).toBeTruthy();
      expect(within(frame()).getByTestId("thinking-indicator")).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(within(frame()).queryByTestId("thinking-indicator")).toBeNull();
      expect(frame().querySelector("[data-answer]")).not.toBeNull();
      expect(within(frame()).getByRole("button", { name: en["composer.send"] })).toBeTruthy();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

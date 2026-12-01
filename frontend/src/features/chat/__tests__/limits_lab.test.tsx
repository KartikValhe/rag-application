// Step 6b-9: the Limits section of the dev-only lab. Fake data, no backend, nothing logged.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LimitsLab from "../lab/LimitsLab";
import ChatLabPage from "../lab/ChatLabPage";
import { en } from "../i18n/en";
import { resetLanguageStore } from "../i18n/languageStore";
import { CONSOLE_METHODS } from "./pageHarness";

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetLanguageStore();
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("the lab must not call the network"))));
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const row = (seconds: number) => document.querySelector(`[data-lab-limits-countdown="${seconds}"]`) as HTMLElement;

describe("the Limits lab section", () => {
  it("is part of the lab page and makes no network call", () => {
    const { container } = render(<ChatLabPage />);
    expect(container.querySelector('[data-marker="LIMITS_LAB_MARKER"]')).toBeTruthy();
    expect((globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(0);
  });

  it("three fake countdowns: 5 s, 90 s and 300 s ('a few minutes'), and Try again is off until the end", async () => {
    render(<LimitsLab />);
    for (const s of [5, 90, 300]) await userEvent.click(within(row(s)).getByRole("button", { name: "Start" }));
    expect(within(row(5)).getByTestId("lab-countdown-5").textContent).toBe("Try again in 5 seconds");
    expect(within(row(90)).getByTestId("lab-countdown-90").textContent).toBe("Try again in 90 seconds");
    expect(within(row(300)).getByTestId("lab-countdown-300").textContent).toBe(en["limit.retryMinutes"]);
    for (const s of [5, 90, 300]) expect((within(row(s)).getByRole("button", { name: en["error.retry"] }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("'Sleep 30 s' moves the number at once, with no timer having run", async () => {
    render(<LimitsLab />);
    await userEvent.click(within(row(90)).getByRole("button", { name: "Start" }));
    await userEvent.click(within(row(90)).getByRole("button", { name: "Sleep 30 s" }));
    const text = within(row(90)).getByTestId("lab-countdown-90").textContent ?? "";
    const n = Number(/(\d+)/.exec(text)?.[1]);
    expect(n).toBeLessThanOrEqual(60);
    expect(n).toBeGreaterThanOrEqual(59);
  });

  it("the fake poller steps by hand: pending, pending, then found; or it gives up at the cap", async () => {
    render(<LimitsLab />);
    const state = () => screen.getByTestId("lab-poller-state").textContent;
    expect(state()).toBe("Not started");
    await userEvent.click(screen.getByRole("button", { name: "pending" }));
    const start = screen.getAllByRole("button", { name: "Start" }).at(-1) as HTMLElement;
    await userEvent.click(start);
    expect(state()).toBe(en["poll.working"]);
    const step = screen.getByRole("button", { name: "Step" });
    // A check is asynchronous: let it finish inside act, so React sees the state it sets.
    const press = async (el: HTMLElement) => {
      await userEvent.click(el);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    await press(step);
    await press(step);
    expect(state()).toBe(en["poll.working"]);
    await userEvent.click(screen.getByRole("button", { name: "found" }));
    await press(step);
    expect(state()).toBe("The stored answer arrived");

    await userEvent.click(screen.getByRole("button", { name: "pending" }));
    await userEvent.click(start);
    for (let i = 0; i < 30 && (step as HTMLButtonElement).disabled === false; i++) await press(step);
    expect(state()).toBe(en["stream.interrupted"]);
  });
});

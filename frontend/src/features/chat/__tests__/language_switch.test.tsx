import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LanguageSwitch } from "../components/LanguageSwitch";
import { resetLanguageStore } from "../i18n/languageStore";
import { useChatLabels } from "../i18n/useChatLabels";

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];

function Probe() {
  const { language, t } = useChatLabels();
  return <p data-testid="probe">{`${language}:${t("composer.send")}`}</p>;
}

beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.spyOn(window.navigator, "language", "get").mockReturnValue("en-US");
  resetLanguageStore();
  consoleSpies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});

afterEach(() => {
  cleanup();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

describe("LanguageSwitch", () => {
  it("shows a labelled group of two buttons, English selected by default", () => {
    render(<LanguageSwitch />);
    expect(screen.getByRole("group", { name: "Language" })).toBeTruthy();
    const en = screen.getByRole("button", { name: "English" });
    const mr = screen.getByRole("button", { name: "मराठी" });
    expect(en.getAttribute("aria-pressed")).toBe("true");
    expect(mr.getAttribute("aria-pressed")).toBe("false");
    expect(mr.getAttribute("lang")).toBe("mr");
    expect(en.getAttribute("lang")).toBe("en");
  });

  it("has a 44 px touch target on both buttons", () => {
    render(<LanguageSwitch />);
    for (const button of screen.getAllByRole("button")) {
      expect(button.className).toMatch(/min-h-\[44px\]/);
      expect(button.className).toMatch(/min-w-\[44px\]/);
    }
  });

  it("a click persists only the code mr and the labels follow", async () => {
    const user = userEvent.setup();
    render(
      <>
        <LanguageSwitch />
        <Probe />
      </>,
    );
    await user.click(screen.getByRole("button", { name: "मराठी" }));
    expect(window.localStorage.getItem("chat_ui_language")).toBe("mr");
    expect(window.localStorage.length).toBe(1);
    expect(screen.getByTestId("probe").textContent).toMatch(/^mr:/);
    expect(screen.getByRole("button", { name: "मराठी" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("group").getAttribute("aria-label")).toBe("भाषा");
    await user.click(screen.getByRole("button", { name: "English" }));
    expect(window.localStorage.getItem("chat_ui_language")).toBe("en");
    expect(screen.getByTestId("probe").textContent).toBe("en:Send");
  });

  it("works from the keyboard: Tab, Enter and Space", async () => {
    const user = userEvent.setup();
    render(
      <>
        <LanguageSwitch />
        <Probe />
      </>,
    );
    await user.tab();
    expect((document.activeElement as HTMLElement).textContent).toBe("English");
    await user.tab();
    expect((document.activeElement as HTMLElement).textContent).toBe("मराठी");
    await user.keyboard("{Enter}");
    expect(screen.getByTestId("probe").textContent).toMatch(/^mr:/);
    await user.tab({ shift: true });
    await user.keyboard(" ");
    expect(screen.getByTestId("probe").textContent).toMatch(/^en:/);
    expect(window.localStorage.getItem("chat_ui_language")).toBe("en");
  });

  it("is hidden when the flag is off", () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "false");
    const { container } = render(<LanguageSwitch />);
    expect(container.innerHTML).toBe("");
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("flag off: texts stay English even when Marathi is stored", () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "false");
    window.localStorage.setItem("chat_ui_language", "mr");
    resetLanguageStore();
    render(<Probe />);
    expect(screen.getByTestId("probe").textContent).toBe("en:Send");
  });
});

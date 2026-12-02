// Step 6b-14: the chat language radio group (shown on the Settings page; it replaces the two-button switch of 6b-4).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, cleanup, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { LanguageRadioGroup } from "../components/LanguageRadioGroup";
import { resetLanguageStore } from "../i18n/languageStore";
import { useChatLabels } from "../i18n/useChatLabels";
import { LANGUAGE_OPTIONS } from "../i18n/languageOptions";

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];

function Probe() {
  const { language, t } = useChatLabels();
  return <p data-testid="probe">{`${language}:${t("composer.send")}`}</p>;
}

function Rig() {
  return (
    <>
      <h2 id="lang-heading">Chat language</h2>
      <LanguageRadioGroup labelledBy="lang-heading" />
      <Probe />
    </>
  );
}

const radio = (name: string) => screen.getByRole("radio", { name });
const checked = () => screen.getAllByRole("radio").filter((r) => (r as HTMLInputElement).checked).map((r) => r.getAttribute("value"));

beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.spyOn(window.navigator, "language", "get").mockReturnValue("en-US");
  // jsdom has no CSS.escape, and user-event needs it to walk a radio group with the arrow keys (a test-environment gap, not app code).
  if (!(globalThis as { CSS?: { escape?: unknown } }).CSS?.escape) {
    vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/["\\]/g, "\\$&") });
  }
  resetLanguageStore();
  consoleSpies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});

afterEach(() => {
  cleanup();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the radio group", () => {
  it("is a real radiogroup with a visible group label and one radio per language, each name in its own language", () => {
    render(<Rig />);
    const group = screen.getByRole("radiogroup", { name: "Chat language" });
    expect(group.getAttribute("aria-labelledby")).toBe("lang-heading");
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("value"))).toEqual(LANGUAGE_OPTIONS.map((o) => o.code));
    expect(radio("English").closest("label")?.getAttribute("lang")).toBe("en");
    expect(radio("मराठी").closest("label")?.getAttribute("lang")).toBe("mr");
  });

  it("starts with English checked for an English browser and nothing stored (and stores nothing yet)", () => {
    render(<Rig />);
    expect(checked()).toEqual(["en"]);
    // The accessible checked state (a native radio reports it as aria-checked to assistive technology).
    expect(screen.getByRole("radio", { name: "English", checked: true })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "मराठी", checked: false })).toBeTruthy();
    expect(window.localStorage.length).toBe(0);
  });

  it("first-time default follows navigator.language: a Marathi browser starts on Marathi", () => {
    vi.spyOn(window.navigator, "language", "get").mockReturnValue("mr-IN");
    resetLanguageStore();
    render(<Rig />);
    expect(checked()).toEqual(["mr"]);
    expect(screen.getByTestId("probe").textContent).toMatch(/^mr:/);
    expect(window.localStorage.length).toBe(0);
  });

  it("shows a stored choice", () => {
    window.localStorage.setItem("chat_ui_language", "mr");
    resetLanguageStore();
    render(<Rig />);
    expect(checked()).toEqual(["mr"]);
  });

  it.each(["hi", "unknown", "MR", " mr", "mr-IN", "", '<img src=x onerror="alert(1)">', "null", "x".repeat(5000)])("ignores the hostile stored value %j", (value) => {
    window.localStorage.setItem("chat_ui_language", value);
    resetLanguageStore();
    render(<Rig />);
    expect(checked()).toEqual(["en"]);
    expect(screen.getByTestId("probe").textContent).toBe("en:Send");
    expect(document.body.innerHTML).not.toContain("onerror");
    expect(window.localStorage.getItem("chat_ui_language")).toBe(value);
  });

  it("a click applies at once, persists only the code, and the chat labels follow without a reload", async () => {
    const user = userEvent.setup();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    render(<Rig />);
    await user.click(radio("मराठी"));
    expect(checked()).toEqual(["mr"]);
    expect(window.localStorage.getItem("chat_ui_language")).toBe("mr");
    expect(window.localStorage.length).toBe(1);
    expect(setItem.mock.calls).toEqual([["chat_ui_language", "mr"]]);
    expect(screen.getByTestId("probe").textContent).toMatch(/^mr:/);
    await user.click(radio("English"));
    expect(window.localStorage.getItem("chat_ui_language")).toBe("en");
    expect(screen.getByTestId("probe").textContent).toBe("en:Send");
    expect(setItem.mock.calls.every(([key]) => key === "chat_ui_language")).toBe(true);
  });

  it("works from the keyboard: Tab enters the group once, the arrow keys move and select, focus stays on the selected radio", async () => {
    const user = userEvent.setup();
    render(<Rig />);
    await user.tab();
    expect(document.activeElement).toBe(radio("English"));
    await user.keyboard("{ArrowDown}");
    expect(checked()).toEqual(["mr"]);
    expect(document.activeElement).toBe(radio("मराठी"));
    expect(window.localStorage.getItem("chat_ui_language")).toBe("mr");
    expect(screen.getByTestId("probe").textContent).toMatch(/^mr:/);
    await user.keyboard("{ArrowUp}");
    expect(checked()).toEqual(["en"]);
    expect(document.activeElement).toBe(radio("English"));
    expect(window.localStorage.getItem("chat_ui_language")).toBe("en");
    // One tab stop for the whole group: the next Tab leaves it.
    await user.tab();
    expect(screen.getAllByRole("radio")).not.toContain(document.activeElement);
  });

  it("does not steal focus when the language changes", async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">before</button>
        <Rig />
      </>,
    );
    await user.click(radio("मराठी"));
    expect(document.activeElement).toBe(radio("मराठी"));
    // A focus move can also come later (a timer, an effect): wait past one tick of each and look again.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(document.activeElement).toBe(radio("मराठी"));
    expect(document.activeElement?.closest('[role="status"]')).toBeNull();
    await user.keyboard("{ArrowUp}");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(document.activeElement).toBe(radio("English"));
  });

  it("has a 44 px target and a visible focus ring on every option", () => {
    render(<Rig />);
    for (const r of screen.getAllByRole("radio")) {
      const label = r.closest("label") as HTMLElement;
      expect(label.className).toMatch(/min-h-\[44px\]/);
      expect(label.className).toMatch(/focus-within:ring-2/);
    }
  });

  it("announces the change in a polite live region that exists from the start and is empty until a choice is made", async () => {
    const user = userEvent.setup();
    render(<Rig />);
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toBe("");
    await user.click(radio("मराठी"));
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toContain("मराठी");
    await user.click(radio("English"));
    expect(status.textContent).toContain("English");
    expect(status.textContent).not.toContain("मराठी");
  });

  it("with the Marathi flag off only English is offered and selected, with no claim about other languages", () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "false");
    window.localStorage.setItem("chat_ui_language", "mr");
    resetLanguageStore();
    render(<Rig />);
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    expect(checked()).toEqual(["en"]);
    expect(screen.queryByRole("radio", { name: "मराठी" })).toBeNull();
    expect(document.body.textContent).not.toMatch(/मराठी|Marathi|soon|more languages|coming/i);
    expect(screen.getByTestId("probe").textContent).toBe("en:Send");
  });

  it("with the flag off nothing is written, not even by a click on English", async () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "false");
    const user = userEvent.setup();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    render(<Rig />);
    await user.click(radio("English"));
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
  });
});

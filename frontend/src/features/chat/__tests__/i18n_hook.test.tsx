// Tests of useChatLabels and the language store (step 6b-4). .tsx only because vitest.config.ts includes src/**/*.test.tsx.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useChatLabels } from "../i18n/useChatLabels";
import { setUiLanguage, resetLanguageStore } from "../i18n/languageStore";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";

function setNavigatorLanguage(value: string) {
  vi.spyOn(window.navigator, "language", "get").mockReturnValue(value);
}

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  setNavigatorLanguage("en-US");
  resetLanguageStore();
  consoleSpies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});

afterEach(() => {
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

describe("useChatLabels", () => {
  it("defaults to English and substitutes {n}", () => {
    const { result } = renderHook(() => useChatLabels());
    expect(result.current.language).toBe("en");
    expect(result.current.t("composer.send")).toBe(en["composer.send"]);
    expect(result.current.t("sources.page", { n: 3 })).toBe("Page 3");
  });

  it("a missing slot value is a visible fallback, not a crash", () => {
    const { result } = renderHook(() => useChatLabels());
    expect(() => result.current.t("sources.page")).not.toThrow();
    expect(result.current.t("sources.page")).not.toContain("{n}");
    expect(result.current.t("sources.page")).toMatch(/…/);
  });

  it("takes Marathi from the browser language when the flag is on", () => {
    setNavigatorLanguage("mr-IN");
    resetLanguageStore();
    const { result } = renderHook(() => useChatLabels());
    expect(result.current.language).toBe("mr");
    expect(result.current.t("composer.send")).toBe(mr["composer.send"]);
  });

  it("a switch persists only the language code and updates every hook", () => {
    const a = renderHook(() => useChatLabels());
    const b = renderHook(() => useChatLabels());
    act(() => setUiLanguage("mr"));
    expect(a.result.current.language).toBe("mr");
    expect(b.result.current.language).toBe("mr");
    expect(window.localStorage.length).toBe(1);
    expect(window.localStorage.getItem("chat_ui_language")).toBe("mr");
    act(() => setUiLanguage("en"));
    expect(window.localStorage.getItem("chat_ui_language")).toBe("en");
    expect(window.localStorage.length).toBe(1);
  });

  it("ignores anything but en and mr, also from a hostile stored value", () => {
    act(() => setUiLanguage("hi" as never));
    act(() => setUiLanguage("<b>" as never));
    expect(window.localStorage.length).toBe(0);
    window.localStorage.setItem("chat_ui_language", "hi");
    resetLanguageStore();
    const { result } = renderHook(() => useChatLabels());
    expect(result.current.language).toBe("en");
  });

  it("flag off: always English, a stored mr is ignored, a switch writes nothing", () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "false");
    setNavigatorLanguage("mr-IN");
    window.localStorage.setItem("chat_ui_language", "mr");
    resetLanguageStore();
    const { result } = renderHook(() => useChatLabels());
    expect(result.current.marathiEnabled).toBe(false);
    expect(result.current.language).toBe("en");
    expect(result.current.t("composer.send")).toBe(en["composer.send"]);
    window.localStorage.setItem("chat_ui_language", "en");
    act(() => setUiLanguage("mr"));
    expect(result.current.language).toBe("en");
    expect(window.localStorage.getItem("chat_ui_language")).toBe("en"); // the switch wrote nothing
  });

  it("pickLanguage follows the turn language, then the UI language", () => {
    const { result } = renderHook(() => useChatLabels());
    expect(result.current.pickLanguage("mr")).toBe("mr");
    expect(result.current.pickLanguage("hi")).toBe("en");
    act(() => setUiLanguage("mr"));
    expect(result.current.pickLanguage("hi")).toBe("mr");
    expect(result.current.pickLanguage("en")).toBe("en");
  });

  it("pickLanguage with the flag off is always English", () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "false");
    resetLanguageStore();
    const { result } = renderHook(() => useChatLabels());
    expect(result.current.pickLanguage("mr")).toBe("en");
  });

  it("errorText picks the error text in the right language and fills the seconds", () => {
    const { result } = renderHook(() => useChatLabels());
    const text = { en: "Wait {n} seconds", mr: "{n} सेकंद थांबा" };
    expect(result.current.errorText(text, 4)).toBe("Wait 4 seconds");
    act(() => setUiLanguage("mr"));
    expect(result.current.errorText(text, 4)).toBe("4 सेकंद थांबा");
    expect(result.current.errorText(text)).toBe("… सेकंद थांबा");
  });
});

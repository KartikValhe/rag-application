import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";
import ChatLabPage from "../lab/ChatLabPage";
import { LABEL_KEYS } from "../i18n/labelKeys";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { resetLanguageStore } from "../i18n/languageStore";

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetLanguageStore();
  fetchSpy = vi.fn(() => Promise.reject(new Error("the lab must not call the network")));
  vi.stubGlobal("fetch", fetchSpy);
  consoleSpies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});

afterEach(() => {
  cleanup();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("render lab page (development only)", () => {
  it("shows the switch, every label in both languages and the typography sample", () => {
    const { container } = render(<ChatLabPage />);
    expect(container.querySelector('[role="group"]')).toBeTruthy();
    const text = container.textContent ?? "";
    for (const key of LABEL_KEYS) {
      expect(text, key).toContain(key);
      expect(text, `en ${key}`).toContain(en[key]);
      expect(text, `mr ${key}`).toContain(mr[key]);
    }
    for (const word of ["विद्यार्थ्यांसाठी", "प्रश्नोत्तरे", "समीकरणाच्या"]) expect(text).toContain(word);
    expect(container.querySelector('ol[lang="mr"]')).toBeTruthy();
    expect(container.querySelectorAll('[lang="mr"]').length).toBeGreaterThan(10);
    expect(container.querySelector("[data-marker]")).toBeTruthy();
  });

  it("groups the labels by area", () => {
    const { container } = render(<ChatLabPage />);
    const headings = [...container.querySelectorAll("h3")].map((h) => h.textContent);
    for (const area of ["scope", "composer", "history", "feedback", "sources", "notice", "aria"]) expect(headings).toContain(area);
  });

  it("calls no backend and sets no inline style", () => {
    const { container } = render(<ChatLabPage />);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(container.querySelector("[style]")).toBeNull();
  });
});

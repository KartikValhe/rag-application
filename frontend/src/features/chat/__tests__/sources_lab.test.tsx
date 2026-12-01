// Step 6b-8: the Sources section of the dev-only lab. Made-up answers, no backend.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import SourcesLab from "../lab/SourcesLab";
import ChatLabPage from "../lab/ChatLabPage";
import { SOURCE_SAMPLES } from "../lab/sourceSamples";
import { resetLanguageStore } from "../i18n/languageStore";
import { CONSOLE_METHODS } from "./pageHarness";
import { auditPanel } from "./sourcesFixtures";

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetLanguageStore();
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("the lab must not call the network"))));
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, writable: true, value: vi.fn() });
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const sample = (id: string) => document.querySelector(`[data-lab-sources-sample="${id}"]`) as HTMLElement;

describe("the Sources lab section", () => {
  it("has every sample the brief asks for: 1, 3 and 8 sources, a long title, Devanagari, hostile, missing fields", () => {
    const ids = SOURCE_SAMPLES.map((s) => s.id);
    for (const id of ["one-source", "three-sources", "eight-sources", "twelve-sources", "fallback", "streaming", "long-title", "devanagari", "hostile", "missing-fields"]) expect(ids).toContain(id);
    expect(SOURCE_SAMPLES.find((s) => s.id === "one-source")?.citations).toHaveLength(1);
    expect(SOURCE_SAMPLES.find((s) => s.id === "three-sources")?.citations).toHaveLength(3);
    expect(SOURCE_SAMPLES.find((s) => s.id === "eight-sources")?.citations).toHaveLength(8);
    render(<SourcesLab />);
    for (const id of ids) expect(sample(id), id).toBeTruthy();
  });

  it("is part of the lab page, and the page still sets no inline style and calls no network", () => {
    const { container } = render(<ChatLabPage />);
    expect(container.querySelector("[data-marker='SOURCES_LAB_MARKER']")).toBeTruthy();
    expect(container.querySelector("[style]")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("the hostile sample shows plain text and passes the allowlist over its panel", async () => {
    render(<SourcesLab />);
    const root = sample("hostile");
    await userEvent.click(within(root).getByRole("button", { name: "Source 1" }));
    const toggle = within(root).getByRole("button", { name: /^Sources \(\d+\)$/ });
    expect(auditPanel(toggle.parentElement as HTMLElement, ["javascript", "evil.example", "onerror", "onclick", "alert(", "<img", "<script", "pixel"])).toEqual([]);
    expect(within(root).getByRole("listitem", { name: "Source 1" }).textContent).toContain("<script>alert(1)</script>");
  });

  it("the streaming sample starts with text only; its button delivers the citations and the text does not change", async () => {
    render(<SourcesLab />);
    const root = sample("streaming");
    const before = root.querySelector("[data-answer]")?.textContent;
    expect(within(root).queryByRole("button", { name: "Source 1" })).toBeNull();
    await userEvent.click(within(root).getByRole("button", { name: "Deliver the citations event" }));
    expect(within(root).getByRole("button", { name: "Source 1" })).toBeTruthy();
    expect(root.querySelector("[data-answer]")?.textContent).toBe(before);
  });

  it("the twelve-source sample shows ten, the missing-fields sample shows what exists, the long title sample is cut", async () => {
    render(<SourcesLab />);
    const twelve = sample("twelve-sources");
    expect(within(twelve).getByRole("button", { name: "Sources (10)" })).toBeTruthy();
    const missing = sample("missing-fields");
    expect(within(missing).getByRole("button", { name: "Sources (4)" })).toBeTruthy();
    const long = sample("long-title");
    await userEvent.click(within(long).getByRole("button", { name: /^Sources/ }));
    expect(long.textContent).not.toContain("A".repeat(250));
  });
});

// Tests of the "Answer rendering" section of the dev-only render lab (step 6b-5b). No backend, no storage, no console.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import ChatLabPage from "../lab/ChatLabPage";
import { ANSWER_LAB_SAMPLES, SPEED_MS } from "../lab/answerSamples";
import { resetLanguageStore } from "../i18n/languageStore";

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
let fetchSpy: ReturnType<typeof vi.fn>;

const HOSTILE_SELECTOR = "a, img, script, iframe, style, svg, form, input, button, link, object, embed, [href], [src], [style], [srcset], [onclick]";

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
  vi.useRealTimers();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

function section() {
  render(<ChatLabPage />);
  const heading = screen.getByRole("heading", { name: "Answer rendering" });
  return within(heading.closest("section") as HTMLElement);
}

function previewRoot(container: HTMLElement): HTMLElement {
  const wrapper = container.querySelector('[data-lab="answer-preview"]') as HTMLElement;
  return wrapper.firstElementChild as HTMLElement;
}

describe("lab: Answer rendering", () => {
  it("has the section, the sample picker, the text area, the stream button, the speed and the language toggle", () => {
    const s = section();
    expect(s.getByLabelText("Sample answer")).toBeTruthy();
    expect(s.getByLabelText("Answer text").tagName).toBe("TEXTAREA");
    expect(s.getByRole("button", { name: "Stream it" })).toBeTruthy();
    expect(s.getByLabelText("Stream speed")).toBeTruthy();
    for (const code of ["en", "mr", "unknown"]) expect(s.getByRole("button", { name: code })).toBeTruthy();
  });

  it("lists every required sample, ordinary and hostile", () => {
    const ids = ANSWER_LAB_SAMPLES.map((x) => x.id);
    for (const id of [
      "english",
      "marathi-numbered",
      "list",
      "code",
      "bold-italic-devanagari",
      "headings",
      "quote",
      "math-all-delimiters",
      "cites",
      "hostile-html",
      "hostile-javascript-link",
      "hostile-image-tracking",
      "hostile-bidi",
      "hostile-deep-list",
    ]) {
      expect(ids, id).toContain(id);
    }
    const select = section().getByLabelText("Sample answer") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(ids);
  });

  it("the maths sample uses all four delimiter styles", () => {
    const text = ANSWER_LAB_SAMPLES.find((x) => x.id === "math-all-delimiters")?.text ?? "";
    expect(text).toContain("\\(");
    expect(text).toContain("\\[");
    expect(text).toContain("$$");
    expect(/(^|[^$])\$[^$\s]/.test(text)).toBe(true);
  });

  it("every sample renders in the preview with nothing active, and no console output", () => {
    const s = section();
    const select = s.getByLabelText("Sample answer");
    for (const sample of ANSWER_LAB_SAMPLES) {
      fireEvent.change(select, { target: { value: sample.id } });
      const preview = document.querySelector('[data-lab="answer-preview"]') as HTMLElement;
      expect(preview.querySelectorAll(HOSTILE_SELECTOR).length, sample.id).toBe(0);
      expect(preview.textContent?.length ?? 0, sample.id).toBeGreaterThan(0);
    }
  });

  it("a text area edit changes the preview", () => {
    const s = section();
    fireEvent.change(s.getByLabelText("Answer text"), { target: { value: "hello **world**" } });
    const root = previewRoot(document.body);
    expect(root.querySelector("strong")?.textContent).toBe("world");
  });

  it("the language toggle sets lang on the answer: en, mr, and none for unknown", () => {
    const s = section();
    fireEvent.click(s.getByRole("button", { name: "mr" }));
    expect(previewRoot(document.body).getAttribute("lang")).toBe("mr");
    fireEvent.click(s.getByRole("button", { name: "en" }));
    expect(previewRoot(document.body).getAttribute("lang")).toBe("en");
    fireEvent.click(s.getByRole("button", { name: "unknown" }));
    expect(previewRoot(document.body).hasAttribute("lang")).toBe(false);
  });

  it("stream it reveals the text character by character at the chosen speed, and ends with the full answer", () => {
    vi.useFakeTimers();
    const s = section();
    const text = "Streamed **answer** with a list:\n\n- one\n- two [S1]";
    fireEvent.change(s.getByLabelText("Answer text"), { target: { value: text } });
    fireEvent.change(s.getByLabelText("Stream speed"), { target: { value: "fast" } });
    fireEvent.click(s.getByRole("button", { name: "Stream it" }));
    expect(previewRoot(document.body).textContent).toBe("");
    act(() => {
      vi.advanceTimersByTime(SPEED_MS.fast * 5);
    });
    expect(previewRoot(document.body).textContent).toBe(text.slice(0, 5));
    act(() => {
      vi.advanceTimersByTime(SPEED_MS.fast * text.length);
    });
    const finalHtml = previewRoot(document.body).innerHTML;
    expect(previewRoot(document.body).querySelector("strong")?.textContent).toBe("answer");
    expect(previewRoot(document.body).querySelectorAll("li").length).toBe(2);
    // the timer is stopped: nothing changes any more
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(previewRoot(document.body).innerHTML).toBe(finalHtml);
  });

  it("the three speeds are ordered slow > normal > fast and stream at those intervals", () => {
    expect(SPEED_MS.slow).toBeGreaterThan(SPEED_MS.normal);
    expect(SPEED_MS.normal).toBeGreaterThan(SPEED_MS.fast);
    vi.useFakeTimers();
    const s = section();
    fireEvent.change(s.getByLabelText("Answer text"), { target: { value: "abcdefghij" } });
    fireEvent.change(s.getByLabelText("Stream speed"), { target: { value: "slow" } });
    fireEvent.click(s.getByRole("button", { name: "Stream it" }));
    act(() => {
      vi.advanceTimersByTime(SPEED_MS.slow * 3);
    });
    expect(previewRoot(document.body).textContent).toBe("abc");
  });

  it("show all stops the stream and shows the whole text; a new stream restarts from the start", () => {
    vi.useFakeTimers();
    const s = section();
    fireEvent.change(s.getByLabelText("Answer text"), { target: { value: "0123456789" } });
    fireEvent.click(s.getByRole("button", { name: "Stream it" }));
    act(() => {
      vi.advanceTimersByTime(SPEED_MS.normal * 4);
    });
    fireEvent.click(s.getByRole("button", { name: "Show all" }));
    expect(previewRoot(document.body).textContent).toBe("0123456789");
    act(() => {
      vi.advanceTimersByTime(SPEED_MS.normal * 50);
    });
    expect(previewRoot(document.body).textContent).toBe("0123456789");
    fireEvent.click(s.getByRole("button", { name: "Stream it" }));
    expect(previewRoot(document.body).textContent).toBe("");
  });

  it("the timer is cleared when the page goes away", () => {
    vi.useFakeTimers();
    const s = section();
    fireEvent.click(s.getByRole("button", { name: "Stream it" }));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    cleanup();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("calls no backend, stores nothing and sets no inline style", () => {
    const s = section();
    fireEvent.change(s.getByLabelText("Sample answer"), { target: { value: "hostile-image-tracking" } });
    fireEvent.click(s.getByRole("button", { name: "mr" }));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(document.body.querySelector("[style]")).toBeNull();
  });
});

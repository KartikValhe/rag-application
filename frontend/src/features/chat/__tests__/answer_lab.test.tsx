// Tests of the "Answer rendering" section of the dev-only render lab (step 6b-5b). No backend, no storage, no console.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ChatLabPage from "../lab/ChatLabPage";
import { ANSWER_LAB_SAMPLES, SPEED_MS } from "../lab/answerSamples";
import { resetLanguageStore } from "../i18n/languageStore";
import { hostile, ordinary } from "./fixtures/mathCorpus.ts";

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

// ---- the "Maths" section (step 6b-5c) ----------------------------------------------------------------------------------------

function mathSection() {
  render(<ChatLabPage />);
  const heading = screen.getByRole("heading", { name: "Maths" });
  return heading.closest("section") as HTMLElement;
}

describe("lab: Maths", () => {
  it("has the heading, the support line, the text-size note, the fallback toggle, the hostile toggle and the TeX text area", () => {
    const s = mathSection();
    const w = within(s);
    expect(w.getByRole("button", { name: "Show the fallback (raw TeX only)" })).toBeTruthy();
    expect(w.getByRole("button", { name: "Show the hostile samples" })).toBeTruthy();
    expect(w.getByLabelText("Your own TeX").tagName).toBe("TEXTAREA");
    expect(s.querySelector('[data-lab="math-size-note"]')?.textContent).toMatch(/text size/i);
    expect(s.querySelector('[data-lab="math-size-note"]')?.textContent).toMatch(/phone/i);
    // jsdom has no MathML: the support line says so
    expect(s.querySelector('[data-lab="math-support"]')?.textContent).toMatch(/does not draw MathML/);
  });

  it("shows every ordinary sample inline and as display maths, side by side, with the raw TeX beneath each", () => {
    const s = mathSection();
    const rows = Array.from(s.querySelectorAll('[data-lab="math-ordinary"] > li'));
    expect(rows.length).toBe(ordinary.length);
    for (const [i, sample] of ordinary.entries()) {
      const row = rows[i] as HTMLElement;
      expect(row.getAttribute("data-lab-math-sample")).toBe(sample.id);
      const inline = row.querySelector('[data-lab-math-cell="inline"]') as HTMLElement;
      const display = row.querySelector('[data-lab-math-cell="display"]') as HTMLElement;
      expect(inline, sample.id).not.toBeNull();
      expect(display, sample.id).not.toBeNull();
      expect(inline.querySelector(":scope > code")?.textContent, sample.id).toBe(sample.tex);
      expect(display.querySelector(":scope > code")?.textContent, sample.id).toBe(sample.tex);
      // the answer sits above the raw TeX, in the same cell
      expect(inline.querySelector(":scope > div")).not.toBeNull();
      expect(display.querySelector(":scope > div")).not.toBeNull();
    }
  });

  it("the text area renders the typed TeX inline and as display, and a long one falls back to its source", () => {
    const s = mathSection();
    const mine = s.querySelector('[data-lab="math-mine"]') as HTMLElement;
    fireEvent.change(within(s).getByLabelText("Your own TeX"), { target: { value: "a^2 + b^2" } });
    expect(mine.querySelectorAll("code").length).toBe(2 + 2);
    expect(Array.from(mine.querySelectorAll(':scope li [data-lab-math-cell] > code')).map((c) => c.textContent)).toEqual(["a^2 + b^2", "a^2 + b^2"]);
    fireEvent.change(within(s).getByLabelText("Your own TeX"), { target: { value: "x+".repeat(600) } });
    expect(mine.querySelector('[data-math="fallback"] code')?.textContent).toBe("x+".repeat(600));
  });

  it("the hostile samples appear only after the toggle, and carry nothing active", () => {
    const s = mathSection();
    expect(s.querySelector('[data-lab="math-hostile"]')).toBeNull();
    fireEvent.click(within(s).getByRole("button", { name: "Show the hostile samples" }));
    const list = s.querySelector('[data-lab="math-hostile"]') as HTMLElement;
    expect(list.querySelectorAll(":scope > li").length).toBe(hostile.length);
    expect(list.querySelectorAll(HOSTILE_SELECTOR).length).toBe(0);
  });

  it("with MathML (stubbed) the formulas are drawn as maths and the fallback toggle turns them back into raw TeX", async () => {
    vi.stubGlobal("MathMLElement", class {});
    const s = mathSection();
    expect(s.querySelector('[data-lab="math-support"]')?.textContent).toMatch(/This browser draws MathML/);
    await waitFor(() => expect(s.querySelectorAll("math").length).toBeGreaterThan(ordinary.length), { timeout: 20_000 });
    for (const [i, sample] of ordinary.entries()) {
      const row = s.querySelectorAll('[data-lab="math-ordinary"] > li')[i] as HTMLElement;
      expect(row.querySelectorAll("math").length, sample.id).toBe(2);
    }
    // the two toggle buttons and the text area are the section's own controls; the formulas sit in the lists
    for (const list of Array.from(s.querySelectorAll("ul[data-lab]"))) expect(list.querySelectorAll(HOSTILE_SELECTOR).length).toBe(0);
    fireEvent.click(within(s).getByRole("button", { name: "Show the fallback (raw TeX only)" }));
    const left = Array.from(s.querySelectorAll("math")).map((m) => m.closest("li")?.getAttribute("data-lab-math-sample") + "/" + m.closest("[data-lab-math-cell]")?.getAttribute("data-lab-math-cell"));
    expect(left).toEqual([]);
    expect(s.querySelectorAll('[data-math="fallback"]').length).toBeGreaterThan(ordinary.length);
    expect(within(s).getByRole("button", { name: "Show the fallback (raw TeX only)" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("calls no backend, stores nothing and sets no inline style", () => {
    const s = mathSection();
    fireEvent.click(within(s).getByRole("button", { name: "Show the hostile samples" }));
    fireEvent.click(within(s).getByRole("button", { name: "Show the fallback (raw TeX only)" }));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(s.querySelector("[style]")).toBeNull();
  });

  it("the Answer rendering section uses the real maths renderer: with MathML (stubbed) a formula in an answer is drawn", async () => {
    vi.stubGlobal("MathMLElement", class {});
    const answers = section();
    fireEvent.change(answers.getByLabelText("Sample answer"), { target: { value: "math-all-delimiters" } });
    const preview = document.querySelector('[data-lab="answer-preview"]') as HTMLElement;
    await waitFor(() => expect(preview.querySelector("math")).not.toBeNull(), { timeout: 20_000 });
    expect(preview.querySelector(HOSTILE_SELECTOR)).toBeNull();
  });
});

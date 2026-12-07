// Step 6b-8: the number chips and the sources panel, from plain data (a text and a citations array). No network, no controller.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AnswerWithSources } from "../sources/AnswerWithSources";
import { SourcesPanel } from "../sources/SourcesPanel";
import { SourceItem } from "../sources/SourceItem";
import { buildSources, ELLIPSIS, HEADING_SEPARATOR, MAX_SOURCES, SNIPPET_MAX_CHARS, TITLE_MAX_CHARS } from "../sources/sourceModel";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { resetLanguageStore, setUiLanguage } from "../i18n/languageStore";
import { CONSOLE_METHODS } from "./pageHarness";
import { auditPanel, ch, citation, citations, HOSTILE_HEADING, HOSTILE_SNIPPET, HOSTILE_TITLE } from "./sourcesFixtures";

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
let scrollSpy: ReturnType<typeof vi.fn>;
let focusSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetLanguageStore();
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
  // jsdom has no scrollIntoView: a spy stands in, so the test can see what was asked.
  scrollSpy = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, writable: true, value: scrollSpy });
  focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

const TEXT = "A prop is an input [S1] and state is local [S2]. See also [S3].";

const chipNames = (): string[] => screen.queryAllByRole("button", { name: /^Source \d+$/ }).map((b) => b.getAttribute("aria-label") ?? "");
const chip = (n: number) => screen.getByRole("button", { name: `Source ${n}` });
const toggle = () => screen.getByRole("button", { name: /^Sources \(\d+\)$/ });
const item = (n: number) => screen.getByRole("listitem", { name: `Source ${n}`, hidden: true });
const panelOf = () => toggle().parentElement as HTMLElement;
const answerRoot = () => document.querySelector("[data-answer]") as HTMLElement;

function show(text: string, cites: unknown[], language: string | null = "en") {
  return render(<AnswerWithSources text={text} language={language} citations={cites as never} />);
}

describe("chips", () => {
  it("a token becomes a chip only when the citations contain that label; the others stay plain text", () => {
    show(TEXT, [citation(1), citation(3)]);
    expect(chipNames()).toEqual(["Source 1", "Source 3"]);
    const root = answerRoot();
    expect(root.textContent).toBe(TEXT);
    expect(within(root).queryByRole("button", { name: "Source 2" })).toBeNull();
    // The [S2] token is a plain text node of the paragraph.
    expect(root.querySelector("p")?.textContent).toContain("state is local [S2].");
    expect(Array.from(root.querySelectorAll("button")).map((b) => b.textContent)).toEqual(["[S1]", "[S3]"]);
  });

  it("without citations nothing is a chip and there is no sources toggle", () => {
    show(TEXT, []);
    expect(chipNames()).toEqual([]);
    expect(screen.queryByRole("button", { name: /Sources/ })).toBeNull();
    expect(answerRoot().textContent).toBe(TEXT);
  });

  it("a label that is not S1 to S99 in exact shape gives no chip", () => {
    show("x [S1] y [S2] z [S3] w [S4]", [citation(1, { label: "s1" }), citation(2, { label: "S02" }), citation(3, { label: "S0" }), citation(4, { label: " S4" })]);
    expect(chipNames()).toEqual([]);
    expect(screen.queryByRole("button", { name: /Sources/ })).toBeNull();
  });

  it("the accessible name is the label and the number only, never any document text", () => {
    show(TEXT, [citation(1, { document_title: "SECRET-TITLE", snippet: "SECRET-SNIPPET", heading_path: "SECRET-HEADING" }), citation(2), citation(3)]);
    for (const b of screen.getAllByRole("button", { name: /^Source \d+$/ })) {
      expect(b.getAttribute("aria-label")).toMatch(/^Source \d$/);
      expect(b.getAttribute("title")).toBeNull();
      for (const attr of Array.from(b.attributes)) expect(attr.value).not.toMatch(/SECRET/);
    }
    for (const el of Array.from(document.querySelectorAll("*"))) for (const attr of Array.from(el.attributes)) expect(attr.value, `${el.tagName}.${attr.name}`).not.toMatch(/SECRET/);
  });

  it("is a button with a 44 px touch target (the box around the chip) and a focus ring", () => {
    show(TEXT, citations(3));
    const b = chip(1);
    expect(b.tagName).toBe("BUTTON");
    expect(b.getAttribute("type")).toBe("button");
    expect(b.className).toMatch(/after:h-11/);
    // 6b-9 (B146): the touch box is the chip plus a reach on both sides (a fixed 44 px width made neighbouring boxes overlap).
    // 6b-12c (B200): the reach is 7 px on both sides, so the box is 44 px wide for the narrowest chip (a 42 px box was measured).
    expect(b.className).toMatch(/after:-inset-x-\[7px\]/);
    expect(b.className).not.toMatch(/after:w-11/);
    expect(b.className).toMatch(/focus-visible:ring-2/);
  });

  it("aria-expanded and aria-controls follow the panel", async () => {
    show(TEXT, citations(3));
    const panelId = chip(1).getAttribute("aria-controls") as string;
    expect(panelId).toBeTruthy();
    const panel = document.getElementById(panelId) as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.hidden).toBe(true);
    for (const b of screen.getAllByRole("button", { name: /^Source \d+$/ })) {
      expect(b.getAttribute("aria-expanded")).toBe("false");
      expect(b.getAttribute("aria-controls")).toBe(panelId);
    }
    expect(toggle().getAttribute("aria-controls")).toBe(panelId);
    await userEvent.click(chip(2));
    expect(panel.hidden).toBe(false);
    for (const b of screen.getAllByRole("button", { name: /^Source \d+$/ })) expect(b.getAttribute("aria-expanded")).toBe("true");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    await userEvent.click(toggle());
    expect(panel.hidden).toBe(true);
    for (const b of screen.getAllByRole("button", { name: /^Source \d+$/ })) expect(b.getAttribute("aria-expanded")).toBe("false");
  });

  it("two answers on one page have different panel ids", () => {
    render(
      <>
        <AnswerWithSources text="One [S1]." citations={citations(1)} />
        <AnswerWithSources text="Two [S1]." citations={citations(1)} />
      </>,
    );
    const ids = screen.getAllByRole("button", { name: "Source 1" }).map((b) => b.getAttribute("aria-controls"));
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe("pressing a chip", () => {
  it("opens the panel, moves the focus to that source, highlights it and scrolls it into view once", async () => {
    show(TEXT, citations(3));
    expect(panelOf().querySelector("[hidden]")).toBeTruthy();
    await userEvent.click(chip(2));
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    const target = item(2);
    expect(document.activeElement).toBe(target);
    expect(target.getAttribute("tabindex")).toBe("-1");
    expect(target.getAttribute("aria-current")).toBe("true");
    expect(target.className).toMatch(/border-l-8/);
    expect(target.className).toMatch(/ring-2/);
    for (const n of [1, 3]) {
      expect(item(n).getAttribute("aria-current")).toBeNull();
      expect(item(n).className).not.toMatch(/border-l-8/);
    }
    // One focus move without the browser's own scrolling, then one scroll by the smallest amount.
    const focusOnItem = focusSpy.mock.calls.filter((_, i) => focusSpy.mock.contexts[i] === target);
    expect(focusOnItem).toEqual([[{ preventScroll: true }]]);
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(scrollSpy.mock.contexts[0]).toBe(target);
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });

  it("another chip moves the highlight and the focus; the same chip again moves the focus back", async () => {
    show(TEXT, citations(3));
    await userEvent.click(chip(1));
    expect(document.activeElement).toBe(item(1));
    await userEvent.click(chip(3));
    expect(document.activeElement).toBe(item(3));
    expect(item(3).getAttribute("aria-current")).toBe("true");
    expect(item(1).getAttribute("aria-current")).toBeNull();
    (document.activeElement as HTMLElement).blur();
    scrollSpy.mockClear();
    await userEvent.click(chip(3));
    expect(document.activeElement).toBe(item(3));
    expect(scrollSpy).toHaveBeenCalledTimes(1);
  });

  it("works from the keyboard (Enter and Space)", async () => {
    show(TEXT, citations(3));
    chip(2).focus();
    await userEvent.keyboard("{Enter}");
    expect(document.activeElement).toBe(item(2));
    chip(1).focus();
    await userEvent.keyboard(" ");
    expect(document.activeElement).toBe(item(1));
  });

  it("the focus does not move on its own when the panel is only opened with the toggle", async () => {
    show(TEXT, citations(3));
    await userEvent.click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toggle());
    expect(scrollSpy).not.toHaveBeenCalled();
    for (const n of [1, 2, 3]) expect(item(n).getAttribute("aria-current")).toBeNull();
  });

  it("closing with the toggle clears the highlight", async () => {
    show(TEXT, citations(3));
    await userEvent.click(chip(2));
    await userEvent.click(toggle());
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(item(2).getAttribute("aria-current")).toBeNull();
  });

  it("the highlight does not rely on colour alone: a thicker bar, a ring and a tinted background, and aria-current", async () => {
    show(TEXT, citations(3));
    await userEvent.click(chip(1));
    const active = item(1).className.split(/\s+/);
    const idle = item(2).className.split(/\s+/);
    for (const token of ["border-l-8", "ring-2", "bg-surface-muted"]) {
      expect(active).toContain(token);
      expect(idle).not.toContain(token);
    }
  });
});

describe("the disclosure", () => {
  it("is a real button named Sources with the count, 44 px high, closed at first", () => {
    show(TEXT, citations(3));
    const t = toggle();
    expect(t.tagName).toBe("BUTTON");
    expect(t.getAttribute("type")).toBe("button");
    expect(t.textContent).toBe("Sources (3)");
    expect(t.getAttribute("aria-label")).toBeNull();
    expect(t.className).toMatch(/min-h-\[44px\]/);
    expect(t.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens and closes with a press and with the keyboard", async () => {
    show(TEXT, citations(3));
    toggle().focus();
    await userEvent.keyboard("{Enter}");
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    await userEvent.keyboard(" ");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("the list has its own name from the labels and is in label order", async () => {
    show(TEXT, [citation(3), citation(1), citation(2)]);
    await userEvent.click(toggle());
    const list = screen.getByRole("list", { name: en["aria.sources.panel"] });
    expect(within(list).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"))).toEqual(["Source 1", "Source 2", "Source 3"]);
  });

  it("is part of the message flow: no overlay, no portal, no dialog, no fixed or absolute box", async () => {
    const { container } = show(TEXT, citations(3));
    await userEvent.click(chip(1));
    expect(panelOf().closest("[data-answer], div")).toBeTruthy();
    expect(container.contains(toggle())).toBe(true);
    expect(container.contains(item(1))).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector('[aria-modal], [role="dialog"]')).toBeNull();
    for (const el of Array.from(container.querySelectorAll("div, ol, li"))) expect(el.className, el.tagName).not.toMatch(/\b(fixed|absolute|sticky)\b/);
  });
});

describe("what a source shows", () => {
  it("the number, the title, the location line and the snippet, as plain text", async () => {
    show(TEXT, [citation(1, { document_title: "Intro to React", location_kind: "page", page_start: 3, page_end: 5, snippet: "A prop is an input." })]);
    await userEvent.click(toggle());
    const li = item(1);
    expect(within(li).getByText("[S1]")).toBeTruthy();
    expect(within(li).getByText("Intro to React")).toBeTruthy();
    expect(within(li).getByText("Pages 3 to 5")).toBeTruthy();
    expect(within(li).getByText("A prop is an input.")).toBeTruthy();
  });

  it("every location kind: a page, a slide, a section, an unknown kind", async () => {
    show("[S1] [S2] [S3] [S4] [S5]", [
      citation(1, { location_kind: "page", page_start: 7, page_end: 7 }),
      citation(2, { location_kind: "slide", page_start: 2, page_end: 4 }),
      citation(3, { location_kind: "section", page_start: null, page_end: null, heading_path: "Components > Props > Types" }),
      citation(4, { location_kind: "chapter", page_start: 1, page_end: 1, heading_path: "A > B" }),
      citation(5, { location_kind: "page", page_start: null, page_end: null }),
    ]);
    await userEvent.click(toggle());
    const paragraphs = (n: number) => Array.from(item(n).querySelectorAll("p")).map((p) => p.textContent);
    expect(paragraphs(1)).toContain("Page 7");
    expect(paragraphs(2)).toContain("Slides 2 to 4");
    expect(paragraphs(3)).toContain(["Components", "Props", "Types"].join(HEADING_SEPARATOR));
    // An unknown kind shows no location line at all (nothing is guessed from the page or heading fields).
    expect(paragraphs(4)).not.toContain("Page 1");
    expect(paragraphs(4).some((p) => p?.includes("A") && p.includes("B") && p !== "Document title 4" && !p.startsWith("Snippet"))).toBe(false);
    expect(paragraphs(4)).toEqual(["Document title 4", "Snippet text number 4."]);
    expect(paragraphs(5)).toEqual(["Document title 5", "Snippet text number 5."]);
  });

  it("missing fields: only what exists is shown, with no empty lines", async () => {
    show("[S1] [S2]", [citation(1, { document_title: "", snippet: "", location_kind: "unknown" }), citation(2, { document_title: undefined, snippet: undefined, location_kind: undefined, page_start: undefined })]);
    await userEvent.click(toggle());
    for (const n of [1, 2]) {
      expect(item(n).querySelectorAll("p").length, `source ${n}`).toBe(0);
      expect(item(n).textContent).toBe(`[S${n}]`);
    }
  });

  it("digits stay Western in both languages", async () => {
    setUiLanguage("mr");
    show("[S1]", [citation(1, { page_start: 12, page_end: 34 })]);
    await userEvent.click(screen.getByRole("button", { name: `${mr["sources.title"]} (1)` }));
    const text = screen.getAllByRole("listitem")[0].textContent ?? "";
    expect(text).toContain(`${mr["sources.pages"].replace("{n}", `12 ${mr["sources.rangeTo"]} 34`)}`);
    expect(text).not.toMatch(/[०-९]/);
  });

  it("the snippet is capped at a fixed number of characters, with an ellipsis added by the code, and clamped by CSS", async () => {
    const long = "word ".repeat(300);
    show("[S1] [S2]", [citation(1, { snippet: long }), citation(2, { snippet: "x".repeat(SNIPPET_MAX_CHARS) })]);
    await userEvent.click(toggle());
    const shown = item(1).querySelectorAll("p")[2].textContent as string;
    expect(shown.endsWith(ELLIPSIS)).toBe(true);
    // 400 characters end on a space, which is dropped before the ellipsis.
    expect(shown.length).toBeGreaterThanOrEqual(SNIPPET_MAX_CHARS);
    expect(shown.length).toBeLessThanOrEqual(SNIPPET_MAX_CHARS + 1);
    expect(item(1).querySelectorAll("p")[2].className).toMatch(/line-clamp-4/);
    // Exactly at the cap: shown whole, no ellipsis.
    expect(item(2).querySelectorAll("p")[2].textContent).toBe("x".repeat(SNIPPET_MAX_CHARS));
  });

  it("a long title and a long heading path are cut, wrap anywhere and never widen the page", async () => {
    const unbroken = "W".repeat(TITLE_MAX_CHARS + 100);
    show("[S1] [S2]", [citation(1, { document_title: unbroken }), citation(2, { location_kind: "section", heading_path: "H".repeat(500) })]);
    await userEvent.click(toggle());
    const title = item(1).querySelectorAll("p")[0];
    expect(title.textContent).toBe("W".repeat(TITLE_MAX_CHARS) + ELLIPSIS);
    for (const p of Array.from(document.querySelectorAll("li p"))) {
      expect(p.className, p.textContent ?? "").toMatch(/\[overflow-wrap:anywhere\]/);
      expect(p.className).toMatch(/break-words/);
    }
    for (const li of Array.from(document.querySelectorAll("li"))) expect(li.className).toMatch(/min-w-0/);
    expect(((item(2).querySelectorAll("p")[1].textContent as string).length)).toBeLessThanOrEqual(201);
  });
});

describe("untrusted text", () => {
  const hostileCites = () => [citation(1, { document_title: HOSTILE_TITLE, snippet: HOSTILE_SNIPPET, location_kind: "section", heading_path: HOSTILE_HEADING }), citation(2), citation(3)];

  it("a hostile title, heading and snippet stay plain text: the 6b-5b allowlist assertions hold over the panel", async () => {
    show(TEXT, hostileCites());
    await userEvent.click(chip(1));
    expect(auditPanel(panelOf())).toEqual([]);
    const li = item(1);
    const [title, location, snippet] = Array.from(li.querySelectorAll("p"));
    // Shown as text (control and direction characters taken out, the rest as it came).
    expect(title.textContent).toContain("<img src=x onerror=");
    expect(title.textContent).toContain("**bold title**");
    expect(title.textContent).not.toContain(ch(0x202e));
    expect(title.textContent).not.toContain(ch(0));
    expect(location.textContent).toContain("<b onclick=1");
    expect(snippet.textContent).toContain("<script>alert(1)</script>");
    expect(snippet.textContent).toContain("![pixel](https://evil.example/p.png)");
    expect(snippet.textContent).toContain("$$\\frac{1}{2}$$");
    for (const c of snippet.textContent as string) expect(c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127, "no control character is left").toBe(false);
    // Nothing of it became an element: no link, image, emphasis, code, heading, maths.
    expect(li.querySelector("a, img, strong, em, code, h1, h2, h3, h4, h5, math, svg, script, button")).toBeNull();
    // Nor an attribute anywhere on the page.
    for (const el of Array.from(document.querySelectorAll("*"))) for (const attr of Array.from(el.attributes)) expect(attr.value).not.toMatch(/javascript|evil\.example|onerror|alert\(|bold title/);
  });

  it("a snippet never goes through the answer renderer: a [S2] token inside a snippet is not a chip, and no markdown or maths is built", async () => {
    show(TEXT, [citation(1, { snippet: "see [S2] and **bold** and $x^2$ and `c`" }), citation(2), citation(3)]);
    await userEvent.click(toggle());
    expect(item(1).querySelector("button, strong, code, math")).toBeNull();
    expect(item(1).textContent).toContain("see [S2] and **bold** and $x^2$ and `c`");
    // Only the three chips of the answer text exist (no extra chip from the snippet).
    expect(chipNames()).toEqual(["Source 1", "Source 2", "Source 3"]);
  });

  it("no source element has a lang attribute (the contract gives no language per source)", async () => {
    show(TEXT, citations(3), "mr");
    await userEvent.click(toggle());
    expect(panelOf().querySelector("[lang]")).toBeNull();
    // The answer's own language still applies to the answer text.
    expect(answerRoot().querySelector("[lang]")?.getAttribute("lang")).toBe("mr");
  });

  it("Devanagari titles and snippets are shown whole", async () => {
    const title = "विद्यार्थ्यांसाठी मार्गदर्शक";
    const snippet = "समीकरणाच्या दोन्ही बाजूंना समान संख्येने गुणा.";
    show("[S1]", [citation(1, { document_title: title, snippet })]);
    await userEvent.click(toggle());
    expect(within(item(1)).getByText(title)).toBeTruthy();
    expect(within(item(1)).getByText(snippet)).toBeTruthy();
  });

  it("sets no inline style anywhere and no title attribute", async () => {
    const { container } = show(TEXT, hostileCites());
    await userEvent.click(chip(2));
    expect(container.querySelector("[style]")).toBeNull();
    expect(container.querySelector("[title]")).toBeNull();
  });
});

describe("duplicates and limits", () => {
  it("a duplicate label shows the first source only", async () => {
    show("[S1]", [citation(1, { document_title: "FIRST" }), citation(1, { document_title: "SECOND-MUST-NOT-SHOW" })]);
    await userEvent.click(toggle());
    expect(toggle().textContent).toBe("Sources (1)");
    expect(screen.getAllByRole("listitem", { hidden: true })).toHaveLength(1);
    expect(document.body.textContent).toContain("FIRST");
    expect(document.body.textContent).not.toContain("SECOND-MUST-NOT-SHOW");
  });

  it("at most the fixed number of sources is shown, and a token beyond the cap stays plain text", async () => {
    const text = Array.from({ length: 12 }, (_, i) => `[S${i + 1}]`).join(" ");
    show(text, citations(12));
    expect(MAX_SOURCES).toBe(10);
    expect(toggle().textContent).toBe(`Sources (${MAX_SOURCES})`);
    await userEvent.click(toggle());
    expect(screen.getAllByRole("listitem", { hidden: true })).toHaveLength(MAX_SOURCES);
    expect(chipNames()).toHaveLength(MAX_SOURCES);
    expect(screen.queryByRole("button", { name: "Source 11" })).toBeNull();
    expect(answerRoot().textContent).toBe(text);
  });

  it("an out-of-range or non-matching label is ignored; a token with no citation is plain text", () => {
    show("[S1] [S5]", [citation(1), citation(100), { ...citation(5), label: "X5" }]);
    expect(chipNames()).toEqual(["Source 1"]);
    expect(answerRoot().textContent).toBe("[S1] [S5]");
  });
});

describe("fallback answers", () => {
  it("[S1] [S2] [S3] in a retrieval-only answer become chips like any other, and the panel works", async () => {
    const text = "I may not be able to answer this, but these passages from your class material might help. [S1] [S2] [S3]";
    show(text, citations(3));
    expect(chipNames()).toEqual(["Source 1", "Source 2", "Source 3"]);
    await userEvent.click(chip(3));
    expect(document.activeElement).toBe(item(3));
    expect(answerRoot().textContent).toBe(text);
  });
});

describe("streaming: the same text before and after the citations arrive", () => {
  it("tokens are plain text until the citations are known, then chips, and the answer text does not change", () => {
    const { rerender } = render(<AnswerWithSources text={TEXT} language="en" citations={[]} />);
    const before = answerRoot().textContent;
    expect(chipNames()).toEqual([]);
    expect(screen.queryByRole("button", { name: /Sources/ })).toBeNull();
    rerender(<AnswerWithSources text={TEXT} language="en" citations={citations(3)} />);
    expect(chipNames()).toEqual(["Source 1", "Source 2", "Source 3"]);
    expect(answerRoot().textContent).toBe(before);
    expect(answerRoot().textContent).toBe(TEXT);
  });

  it("a replace that drops the citations takes the chips and the panel away", () => {
    const { rerender } = render(<AnswerWithSources text={TEXT} language="en" citations={citations(3)} />);
    expect(chipNames()).toHaveLength(3);
    rerender(<AnswerWithSources text="I could not find this." language="en" citations={[]} />);
    expect(chipNames()).toEqual([]);
    expect(screen.queryByRole("button", { name: /Sources/ })).toBeNull();
  });

  it("growing text keeps the same chips working", async () => {
    const { rerender } = render(<AnswerWithSources text="A prop [S1]" language="en" citations={citations(2)} />);
    rerender(<AnswerWithSources text="A prop [S1] and state [S2]" language="en" citations={citations(2)} />);
    await userEvent.click(chip(2));
    expect(document.activeElement).toBe(item(2));
  });
});

describe("language flag", () => {
  it("with Marathi on and the UI in Marathi, the labels are Marathi", async () => {
    setUiLanguage("mr");
    show(TEXT, citations(3));
    expect(screen.getByRole("button", { name: mr["sources.chip"].replace("{n}", "2") })).toBeTruthy();
    const t = screen.getByRole("button", { name: `${mr["sources.title"]} (3)` });
    expect(t.textContent).toBe(`${mr["sources.title"]} (3)`);
    await userEvent.click(t);
    expect(screen.getByRole("list", { name: mr["aria.sources.panel"] })).toBeTruthy();
    expect(within(screen.getAllByRole("listitem", { hidden: true })[0]).getByText(mr["sources.page"].replace("{n}", "1"))).toBeTruthy();
  });

  it("with the flag off, every label stays English even if Marathi was chosen before", async () => {
    setUiLanguage("mr");
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "false");
    resetLanguageStore();
    show(TEXT, citations(3));
    expect(chip(2).getAttribute("aria-label")).toBe("Source 2");
    expect(toggle().textContent).toBe("Sources (3)");
    await userEvent.click(toggle());
    expect(screen.getByRole("list", { name: en["aria.sources.panel"] })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/[ऀ-ॿ]/);
  });

  it("the new labels exist in both languages for the screen reader names", () => {
    expect(en["sources.chip"].replace("{n}", "2")).toBe("Source 2");
    expect(mr["sources.chip"]).toMatch(/\{n\}/);
  });
});

describe("the pieces work from plain data", () => {
  it("SourcesPanel draws entries it is given; with none it draws nothing", () => {
    const entries = buildSources(citations(2));
    const { container, rerender } = render(<SourcesPanel sources={entries} open activeN={2} panelId="p-1" onToggle={() => undefined} registerItem={() => undefined} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("listitem", { name: "Source 2" }).getAttribute("aria-current")).toBe("true");
    expect(container.querySelector("#p-1")?.hasAttribute("hidden")).toBe(false);
    rerender(<SourcesPanel sources={[]} open activeN={null} panelId="p-1" onToggle={() => undefined} registerItem={() => undefined} />);
    expect(container.textContent).toBe("");
  });

  it("SourceItem takes one entry and no network", () => {
    const [entry] = buildSources([citation(4, { document_title: "Only title", snippet: "" })]);
    render(
      <ol>
        <SourceItem entry={entry} active={false} />
      </ol>,
    );
    expect(screen.getByRole("listitem", { name: "Source 4" })).toBeTruthy();
    expect(screen.getByText("Only title")).toBeTruthy();
  });

  it("a chip outside any answer is just its text", async () => {
    const { CiteChip } = await import("../sources/CiteChip");
    render(<CiteChip n={2} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.body.textContent).toBe("[S2]");
  });

  it("opening the panel does not rebuild the answer: a press that changes nothing for the text does not touch its elements", async () => {
    show(TEXT, citations(3));
    const paragraph = answerRoot().querySelector("p");
    await act(async () => {
      await userEvent.click(chip(1));
    });
    expect(answerRoot().querySelector("p")).toBe(paragraph);
  });
});

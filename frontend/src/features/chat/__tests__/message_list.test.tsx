// Tests of the message list (step 6b-6): plain-text questions, answers through AnswerView, empty and loading states.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MessageList } from "../page/MessageList";
import { en } from "../i18n/en";
import { resetLanguageStore } from "../i18n/languageStore";
import { turnState, CONSOLE_METHODS } from "./pageHarness";
import type { ChatTurnView } from "../controller/ChatTurnController";

const defaultMath = vi.hoisted(() => vi.fn());
vi.mock("../math/defaultMathRenderer", () => ({ defaultRenderMath: defaultMath }));

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  defaultMath.mockReset();
  defaultMath.mockReturnValue(null);
  resetLanguageStore();
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const view = (id: string, question: string, text: string, over = {}): ChatTurnView => ({ id, question, turn: turnState({ phase: "done", text, language: "en", ...over }) });

// What an answer may contain: the tags and attributes of the 6b-5b allowlist.
const ALLOWED_TAGS = new Set(["DIV", "P", "H3", "H4", "H5", "STRONG", "EM", "CODE", "PRE", "UL", "OL", "LI", "BLOCKQUOTE", "BR", "HR", "SPAN"]);
const ALLOWED_ATTRS = new Set(["class", "lang", "start", "tabindex", "aria-label", "data-math"]);

function auditAnswer(root: Element) {
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    expect(ALLOWED_TAGS.has(el.tagName), el.tagName).toBe(true);
    for (const attr of Array.from(el.attributes)) expect(ALLOWED_ATTRS.has(attr.name), `${el.tagName}.${attr.name}`).toBe(true);
  }
}

describe("states", () => {
  it("empty: the invitation to ask a first question, inside the log", () => {
    render(<MessageList turns={[]} />);
    const log = screen.getByRole("log", { name: en["aria.messages"] });
    expect(within(log).getByText(en["state.empty"])).toBeTruthy();
  });

  it("loading: a skeleton marked busy, with a text for screen readers", () => {
    const { container } = render(<MessageList turns={[]} loading />);
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(screen.getByText(en["state.loading"])).toBeTruthy();
    expect(screen.queryByText(en["state.empty"])).toBeNull();
  });

  it("the log is a log that does not announce by itself (status changes go to a separate region)", () => {
    render(<MessageList turns={[view("1", "Q?", "A.")]} />);
    const log = screen.getByRole("log");
    expect(log.getAttribute("aria-live")).toBe("off");
    expect(log.className).toMatch(/overflow-y-auto/);
    expect(log.className).toMatch(/overflow-x-hidden/);
    expect(log.className).toMatch(/min-h-0/);
  });
});

describe("questions are plain text", () => {
  it("shows the question as text, with a speaker label that does not depend on colour", () => {
    render(<MessageList turns={[view("1", "What is 2 < 3 & 4 > 1?", "Yes.")]} />);
    expect(screen.getByText("What is 2 < 3 & 4 > 1?")).toBeTruthy();
    expect(screen.getByText(en["message.you"])).toBeTruthy();
    expect(screen.getByText(en["chat.title"], { selector: "p,span,strong,h2,h3" })).toBeTruthy();
  });

  it("a hostile question makes no element and no attribute", () => {
    const hostile = '<img src=x onerror="alert(1)"> <script>alert(1)</script> [x](javascript:alert(1)) ![](https://evil.example/t.png) **bold**';
    const { container } = render(<MessageList turns={[view("1", hostile, "ok")]} />);
    // Step 6b-13 (changed): the assistant now has its own small round icon (an svg inside [data-testid=assistant-icon]); that one svg is
    // ours and is allowed. The question itself must still make no element at all: the bubble holds one text node and nothing else.
    expect(container.querySelector("img, script, a, iframe, strong")).toBeNull();
    expect(Array.from(container.querySelectorAll("svg")).filter((svg) => svg.closest('[data-testid="assistant-icon"]') === null)).toEqual([]);
    expect(screen.getByTestId("student-bubble").children.length).toBe(0);
    expect(container.textContent).toContain(hostile);
    for (const el of Array.from(container.querySelectorAll("*"))) for (const attr of Array.from(el.attributes)) expect(attr.value).not.toContain("onerror");
  });

  it("keeps line breaks and wraps long words (no sideways scroll)", () => {
    render(<MessageList turns={[view("1", "line1\nline2 " + "x".repeat(300), "A.")]} />);
    const q = screen.getByText(/line1/);
    expect(q.className).toMatch(/whitespace-pre-wrap/);
    expect(q.className).toMatch(/break-words|\[overflow-wrap:anywhere\]/);
  });
});

describe("answers go through AnswerView", () => {
  it("renders markdown as elements of the allowlist", () => {
    const { container } = render(<MessageList turns={[view("1", "Q?", "A **bold** word.\n\n- one\n- two")]} />);
    const answer = container.querySelector("[data-answer]") as HTMLElement;
    expect(answer).toBeTruthy();
    expect(within(answer).getByText("bold").tagName).toBe("STRONG");
    expect(answer.querySelectorAll("li").length).toBe(2);
    auditAnswer(answer.firstElementChild as Element);
  });

  it("hostile answer text: no script, image, link, svg, iframe, style, form or event attribute", () => {
    const hostile = [
      "<script>alert(1)</script>",
      '<img src=x onerror="alert(1)">',
      "[click](javascript:alert(1)) [data](data:text/html,<b>x</b>)",
      "![tracker](https://evil.example/t.png?q=secret)",
      "<svg onload=alert(1)></svg><iframe src=//evil.example></iframe>",
      '<a href="https://evil.example">x</a> <style>*{display:none}</style> <form><input></form>',
      "\\( <img src=x onerror=alert(1)> \\)",
      "\\href{javascript:alert(1)}{x}",
    ].join("\n\n");
    const { container } = render(<MessageList turns={[view("1", "Q?", hostile)]} />);
    const answer = container.querySelector("[data-answer]") as HTMLElement;
    for (const selector of ["script", "img", "a", "svg", "iframe", "style", "form", "input", "link", "object", "embed", "button"]) {
      expect(answer.querySelector(selector), selector).toBeNull();
    }
    auditAnswer(answer.firstElementChild as Element);
    expect(answer.textContent).toContain("<script>alert(1)</script>");
    expect(answer.textContent).toContain("tracker");
    expect(answer.textContent).not.toContain("javascript:alert(1)) [data]");
  });

  it("the answer's language is set on its root (Marathi answer, lang=mr), and unknown leaves it out", () => {
    const { container } = render(<MessageList turns={[view("1", "Q?", "उत्तर", { language: "mr" }), view("2", "Q2?", "answer", { language: "unknown" })]} />);
    const roots = Array.from(container.querySelectorAll("[data-answer] > div"));
    expect(roots[0].getAttribute("lang")).toBe("mr");
    expect(roots[1].hasAttribute("lang")).toBe(false);
  });

  it("maths goes through the shared maths plug-in (the existing lazy path), with the TeX and the display flag", () => {
    defaultMath.mockImplementation((tex: string, display: boolean) => <i data-testid="m">{`${display ? "D" : "I"}:${tex}`}</i>);
    render(<MessageList turns={[view("1", "Q?", "Inline \\(x^2\\) and\n\n\\[y^3\\]")]} />);
    const rendered = screen.getAllByTestId("m").map((n) => n.textContent);
    expect(rendered).toEqual(["I:x^2", "D:y^3"]);
  });

  it("an injected maths plug-in wins over the default", () => {
    const own = vi.fn(() => <b data-testid="own">own</b>);
    render(<MessageList turns={[view("1", "Q?", "\\(a\\)")]} renderMath={own} />);
    expect(own).toHaveBeenCalled();
    expect(defaultMath).not.toHaveBeenCalled();
  });

  it("the maths plug-in keeps its identity between renders (blocks are not rebuilt)", () => {
    const { rerender } = render(<MessageList turns={[view("1", "Q?", "\\(a\\)")]} />);
    const calls1 = defaultMath.mock.calls.length;
    rerender(<MessageList turns={[view("1", "Q?", "\\(a\\)")]} />);
    expect(defaultMath.mock.calls.length).toBe(calls1);
  });

  it("an answer still being written shows its text so far; no answer yet shows only the question", () => {
    const connecting: ChatTurnView = { id: "1", question: "Q?", turn: turnState({ phase: "connecting" }) };
    const { container, rerender } = render(<MessageList turns={[connecting]} />);
    expect(screen.getByText("Q?")).toBeTruthy();
    expect(container.querySelector("[data-answer]")).toBeNull();
    const streaming: ChatTurnView = { id: "1", question: "Q?", turn: turnState({ phase: "streaming", text: "Partial ans", language: "en" }) };
    rerender(<MessageList turns={[streaming]} />);
    expect(container.querySelector("[data-answer]")?.textContent).toBe("Partial ans");
  });

  it("the order is oldest first, one question then its answer", () => {
    const { container } = render(<MessageList turns={[view("1", "First?", "One."), view("2", "Second?", "Two.")]} />);
    const text = container.textContent ?? "";
    expect(text.indexOf("First?")).toBeLessThan(text.indexOf("One."));
    expect(text.indexOf("One.")).toBeLessThan(text.indexOf("Second?"));
    expect(text.indexOf("Second?")).toBeLessThan(text.indexOf("Two."));
  });
});

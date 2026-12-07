// Tests of the answer renderer (step 6b-5b). Vitest and jsdom. The renderer is a pure presentation component: text nodes and a
// fixed allowlist of tags and attributes. No test prints sample text; failures name the sample id and the rule.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { AnswerView, type AnswerViewProps } from "../render/AnswerView";
import { ANSWER_CLASS_TOKENS } from "../render/answerStyles";
import { blockSignature } from "../render/blockSignature";
import { parseAnswer } from "../markdown/parse.ts";
import { toPlainText } from "../markdown/plainText.ts";
import type { AstRoot } from "../markdown/ast.ts";
import { STATIC_SAMPLES } from "./fixtures/markdownCorpus.ts";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { resetLanguageStore } from "../i18n/languageStore";

// Invisible characters are built from code points: a typed escape in a tool call can turn into the real character.
const ch = (code: number) => String.fromCharCode(code);
const ZWJ = ch(0x200d);
const ZWNJ = ch(0x200c);
const COMBINING_ACUTE = ch(0x0301);
const BIDI_CODES = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069];

const ALLOWED_TAGS = new Set(["p", "h3", "h4", "h5", "strong", "em", "code", "pre", "ul", "ol", "li", "blockquote", "br", "hr", "span", "div"]);
const ALLOWED_ATTRS = new Set(["lang", "start", "tabindex", "aria-label", "role", "data-math", "class"]);
// Step 6b-5c: MathML is allowed only inside the maths wrapper, under one math element. These are literal copies of the reviewed lists in
// math/allowlist.ts: widening the code needs a deliberate edit here too.
const MATHML_NS = "http://www.w3.org/1998/Math/MathML";
const MATHML_TAGS = new Set([
  "math", "mrow", "mi", "mn", "mo", "mtext", "mspace", "mfrac", "msqrt", "mroot", "msup", "msub", "msubsup", "mover", "munder", "munderover",
  "mtable", "mtr", "mtd", "mstyle", "menclose", "mpadded", "mphantom",
]);
const MATHML_ATTRS = new Set([
  "display", "displaystyle", "scriptlevel", "mathvariant", "form", "fence", "stretchy", "separator", "movablelimits", "symmetric", "accent", "accentunder",
  "lspace", "rspace", "width", "height", "depth", "voffset", "minsize", "maxsize", "linethickness", "notation", "class",
]);
const CODE_LABELS = new Set([en["aria.code"], mr["aria.code"]]);
const LANGS = ["en", "mr", "hi", "unknown", undefined] as const;

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
let allowConsoleError = false;

beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetLanguageStore();
  allowConsoleError = false;
  consoleSpies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});

afterEach(() => {
  cleanup();
  // (i) no console output at all. The one exception is a test that makes a plug-in throw while React renders it: React and
  // jsdom report that themselves, and the test says so.
  for (const spy of consoleSpies) {
    if (allowConsoleError && spy === consoleSpies[2]) continue;
    expect(spy).not.toHaveBeenCalled();
  }
});

function mount(props: AnswerViewProps) {
  const result = render(<AnswerView {...props} />);
  const root = result.container.firstElementChild as HTMLElement;
  return { ...result, root };
}

function freshHtml(props: AnswerViewProps): string {
  const { unmount, container } = render(<AnswerView {...props} />);
  const html = container.innerHTML;
  unmount();
  return html;
}

// textContent with a line break around every block element, so two paragraphs never run together.
const BLOCK_TAG_NAMES = new Set(["P", "H3", "H4", "H5", "UL", "OL", "LI", "BLOCKQUOTE", "PRE", "HR", "BR", "DIV"]);
function domText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? "";
  if (node.nodeType !== 1) return "";
  const el = node as Element;
  if (el.tagName === "BR") return "\n";
  const inner = Array.from(el.childNodes).map(domText).join("");
  return BLOCK_TAG_NAMES.has(el.tagName) ? `\n${inner}\n` : inner;
}
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

function allElements(root: Element): Element[] {
  return [root, ...Array.from(root.querySelectorAll("*"))];
}

// Returns problems as "rule" strings only (never text from the sample).
function audit(root: Element): string[] {
  const problems: string[] = [];
  for (const el of allElements(root)) {
    const tag = el.tagName.toLowerCase();
    if (el.namespaceURI === MATHML_NS) {
      if (!MATHML_TAGS.has(tag)) problems.push(`mathml-tag:${tag}`);
      const wrapper = el.closest('span[data-math="plugin"]');
      if (wrapper === null) problems.push("mathml-outside-wrapper");
      if (tag === "math" ? el.parentElement !== wrapper : el.closest("math") === null) problems.push("mathml-not-under-math");
      for (const attr of Array.from(el.attributes)) {
        if (!MATHML_ATTRS.has(attr.name)) problems.push(`mathml-attr:${attr.name}`);
        if (attr.name === "class" && !/^cm-[a-z0-9-]+( cm-[a-z0-9-]+)*$/.test(attr.value)) problems.push("mathml-class-value");
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) problems.push(`tag:${tag}`);
    if (tag === "div" && el !== root) problems.push("div-not-root");
    if (tag === "span" && !el.hasAttribute("class")) {
      // a span without a class is the cite wrapper: fine, it is checked with the attribute rules below
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name;
      const value = attr.value;
      if (!ALLOWED_ATTRS.has(name)) {
        problems.push(`attr:${name}`);
        continue;
      }
      if (name.startsWith("on")) problems.push(`on-attr:${name}`);
      if (name === "lang" && !["en", "mr", "hi"].includes(value)) problems.push("lang-value");
      if (name === "start" && !(tag === "ol" && /^\d{1,4}$/.test(value))) problems.push("start-value");
      if (name === "tabindex" && !(tag === "pre" && value === "0")) problems.push("tabindex-value");
      if (name === "aria-label" && !(tag === "pre" && CODE_LABELS.has(value))) problems.push("aria-label-value");
      // Step 6b-12a (B131): the one role is the constant "group" on a code block, which gives its aria-label a valid home.
      if (name === "role" && !(tag === "pre" && value === "group")) problems.push("role-value");
      if (name === "aria-label" && !(tag === "pre" && el.getAttribute("role") === "group")) problems.push("aria-label-without-group-role");
      if (name === "data-math" && !(tag === "span" && (value === "fallback" || value === "plugin"))) problems.push("data-math-value");
      if (name === "class") {
        for (const token of value.split(/\s+/).filter(Boolean)) if (!ANSWER_CLASS_TOKENS.has(token)) problems.push(`class-token:${token}`);
      }
    }
  }
  return problems;
}

const HOSTILE_SELECTOR = "a, img, script, iframe, style, svg, form, input, button, link, object, embed, [href], [src], [style], [srcset], [onclick]";

describe("a) allowlist of tags and attributes, over the whole corpus", () => {
  it("the corpus has 303 samples", () => {
    expect(STATIC_SAMPLES.length).toBe(303);
  });

  it("every element and attribute of every sample is on the allowlist, and no attribute value comes from sample text", () => {
    const failures: string[] = [];
    STATIC_SAMPLES.forEach((sample, index) => {
      const { root, unmount } = mount({ text: sample.text, language: LANGS[index % LANGS.length] });
      for (const p of audit(root)) failures.push(`${sample.id}: ${p}`);
      const values = allElements(root).flatMap((el) => Array.from(el.attributes).map((a) => a.value));
      const joined = values.join("\u0001");
      const distinctive = [...(sample.forbid ?? []), ...(sample.mustContain ?? [])].filter((s) => s.length >= 4);
      for (const s of distinctive) if (joined.includes(s)) failures.push(`${sample.id}: sample text found in an attribute value`);
      unmount();
    });
    expect(failures).toEqual([]);
  });

  it("the root is the only div, and it carries the language", () => {
    const { root } = mount({ text: "hello", language: "mr" });
    expect(root.tagName).toBe("DIV");
    expect(root.getAttribute("lang")).toBe("mr");
    expect(root.querySelectorAll("div").length).toBe(0);
  });

  it("the class allowlist is a reviewed literal list: a new class needs a deliberate edit here (no hex, no arbitrary values besides two)", () => {
    // "-mr-1.5" (step 6b-12b) is the wrapper of a chip that is followed by a full stop or comma: it cancels the chip's own right margin.
    const REVIEWED = [
      "-mr-1.5", "[overflow-wrap:anywhere]", "align-middle", "bg-surface-muted", "block", "border", "border-border", "border-border-subtle", "border-dashed", "border-l-4",
      "focus-visible:ring-2", "focus-visible:ring-primary", "focus:outline-none", "font-mono", "font-semibold", "inline", "inline-block", "list-decimal", "list-disc",
      "max-w-full", "min-w-0", "overflow-x-auto", "p-3", "pl-3", "pl-6", "px-1", "px-2", "py-1", "rounded", "rounded-md", "space-y-1", "space-y-2", "space-y-3",
      "text-[0.9em]", "text-base", "text-lg", "text-sm", "text-text", "text-text-muted", "whitespace-pre", "whitespace-pre-wrap",
    ];
    expect([...ANSWER_CLASS_TOKENS].sort()).toEqual([...REVIEWED].sort());
    for (const token of ANSWER_CLASS_TOKENS) expect(token, token).not.toMatch(/#|rgb|hsl|style/i);
  });

  it("the audit itself catches a link, a data attribute and a class that is not in the allowlist (it is not vacuous)", () => {
    const host = document.createElement("div");
    host.innerHTML = '<a href="x">y</a><p data-x="1" class="not-a-token" onclick="z" id="q">t</p><div>nested</div>';
    const problems = audit(host);
    expect(problems).toEqual(expect.arrayContaining(["tag:a", "attr:href", "attr:data-x", "class-token:not-a-token", "attr:onclick", "attr:id", "div-not-root"]));
  });
});

describe("b) hostile selectors", () => {
  it("no link, image, script, form, style or event attribute exists for any sample", () => {
    const failures: string[] = [];
    STATIC_SAMPLES.forEach((sample) => {
      const { root, unmount } = mount({ text: sample.text, language: "en" });
      if (root.querySelectorAll(HOSTILE_SELECTOR).length > 0) failures.push(`${sample.id}: hostile element`);
      for (const el of allElements(root)) for (const a of Array.from(el.attributes)) if (a.name.startsWith("on")) failures.push(`${sample.id}: on-attribute`);
      unmount();
    });
    expect(failures).toEqual([]);
  });

  it("the named hostile cases show their text and nothing active", () => {
    const cases: Array<[string, string, string]> = [
      ["script", "<script>alert(1)</script>", "<script>alert(1)</script>"],
      ["img onerror", "<img src=x onerror=alert(1)>", "<img src=x onerror=alert(1)>"],
      ["javascript link", "[click me](javascript:alert(1))", "click me"],
      ["image tracking", "![pixel](https://tracker.example/p.gif?u=1)", "pixel"],
      ["autolink", "<https://example.com/a>", "https://example.com/a"],
    ];
    for (const [name, text, visible] of cases) {
      const { root, unmount } = mount({ text });
      expect(root.querySelectorAll(HOSTILE_SELECTOR).length, name).toBe(0);
      expect(root.textContent, name).toContain(visible);
      expect(root.innerHTML, name).not.toContain("javascript:");
      expect(root.innerHTML, name).not.toContain("tracker.example");
      unmount();
    }
  });
});

describe("c) text fidelity", () => {
  it("the text of the DOM equals toPlainText of the tree for every corpus sample (whitespace normalised)", () => {
    const failures: string[] = [];
    for (const sample of STATIC_SAMPLES) {
      const tree = parseAnswer(sample.text);
      const { root, unmount } = mount({ tree });
      if (norm(domText(root)) !== norm(toPlainText(tree))) failures.push(sample.id);
      unmount();
    }
    expect(failures).toEqual([]);
  });

  it("a divider is an hr and adds no text (the one exception), one hr per divider node", () => {
    const failures: string[] = [];
    for (const sample of STATIC_SAMPLES) {
      const tree = parseAnswer(sample.text);
      const dividers = JSON.stringify(tree).split('"type":"divider"').length - 1;
      const { root, unmount } = mount({ tree });
      if (root.querySelectorAll("hr").length !== dividers) failures.push(sample.id);
      unmount();
    }
    expect(failures).toEqual([]);
    const { root } = mount({ text: "above\n\n---\n\nbelow" });
    expect(root.querySelectorAll("hr").length).toBe(1);
    expect(norm(domText(root))).toBe("above below");
  });

  it("holds for every prefix of three ordinary answers", () => {
    const ids = ["good-en-sections", "good-mr-sections", "good-en-hard-breaks"];
    const mixed = ["# Title", "", "Text **bold** and *italic* [S1] with `code`.", "", "1. one \\( x^2 \\)", "2. two", "", "```", "a\tb", "```", "", "> quote", "", "- a", "  - b"].join("\n");
    const texts = [...ids.map((id) => STATIC_SAMPLES.find((s) => s.id === id)?.text ?? ""), mixed];
    for (const text of texts) expect(text.length).toBeGreaterThan(20);
    let checked = 0;
    for (const text of texts) {
      const { rerender, container } = render(<AnswerView text="" />);
      for (let i = 1; i <= text.length; i++) {
        const prefix = text.slice(0, i);
        rerender(<AnswerView text={prefix} />);
        const tree = parseAnswer(prefix);
        const got = norm(domText(container.firstElementChild as Element));
        const want = norm(toPlainText(tree));
        if (got !== want) throw new Error(`prefix ${i} of a sample differs`);
        checked++;
      }
      cleanup();
    }
    expect(checked).toBeGreaterThan(450);
  });
});

describe("d) control characters", () => {
  it("newline and tab survive in code, and tab survives in a paragraph", () => {
    const { root } = mount({ text: "```\nx\ty\n  z\n```\n\na\tb" });
    expect(root.querySelector("pre code")?.textContent).toBe("x\ty\n  z");
    expect(root.querySelector("p")?.textContent).toBe("a\tb");
  });

  it("soft line breaks stay as line feeds in a text node, and the container keeps them visible", () => {
    const { root } = mount({ text: "first\nsecond" });
    expect(root.querySelector("p")?.textContent).toBe("first\nsecond");
    expect(root.className.split(/\s+/)).toContain("whitespace-pre-wrap");
  });

  it("ZWJ, ZWNJ and combining marks survive in the DOM text, byte for byte", () => {
    const text = `\u0915\u094d${ZWJ}\u0937 \u0915${ZWNJ}\u093e e${COMBINING_ACUTE} **b${ZWJ}c**`;
    const { root } = mount({ text });
    const got = root.textContent ?? "";
    expect(got).toContain(`\u0915\u094d${ZWJ}\u0937`);
    expect(got).toContain(`\u0915${ZWNJ}\u093e`);
    expect(got).toContain(`e${COMBINING_ACUTE}`);
    expect(got).toContain(`b${ZWJ}c`);
  });

  it("bidi embedding, override and isolate controls are absent from every sample DOM, text and attributes", () => {
    const bad = new RegExp(`[${BIDI_CODES.map((c) => ch(c)).join("")}]`);
    const injected = `a${BIDI_CODES.map((c) => ch(c)).join("")}b`;
    const texts = [...STATIC_SAMPLES.map((s) => s.text), injected, `\`${injected}\``, `\`\`\`\n${injected}\n\`\`\``, `\\( ${injected} \\)`];
    for (const text of texts) {
      const { container, unmount } = mount({ text });
      expect(bad.test(container.innerHTML)).toBe(false);
      unmount();
    }
  });
});

describe("e) math and cite plug-ins", () => {
  it("the default math fallback shows the raw TeX in a code element, marked for tests", () => {
    const { root } = mount({ text: "a \\( x^2 \\) b\n\n$$ y $$" });
    const marked = root.querySelectorAll('[data-math="fallback"]');
    expect(marked.length).toBe(2);
    expect(marked[0].tagName).toBe("SPAN");
    expect(marked[0].querySelector("code")?.textContent).toBe(" x^2 ");
    expect(marked[1].querySelector("code")?.textContent).toBe(" y ");
    expect(marked[0].className).not.toBe(marked[1].className); // inline and display look different
  });

  it("a custom renderMath is called with the exact TeX and the display flag, and its result sits in our wrapper", () => {
    const renderMath = vi.fn((tex: string, display: boolean) => <i data-plug={String(display)}>{tex.length}</i>);
    const { root } = mount({ text: "in \\( a<b \\) and\n\n\\[ c&d \\]\n\nand $e$ and $$ f $$", renderMath });
    expect(renderMath.mock.calls).toEqual([
      [" a<b ", false],
      [" c&d ", true],
      ["e", false],
      [" f ", true],
    ]);
    const wrappers = root.querySelectorAll('[data-math="plugin"]');
    expect(wrappers.length).toBe(4);
    for (const w of Array.from(wrappers)) {
      expect(w.tagName).toBe("SPAN");
      expect(w.querySelector("i")).not.toBeNull();
      expect(w.parentElement?.closest("p")).not.toBeNull();
    }
    expect(root.querySelectorAll('[data-math="fallback"]').length).toBe(0);
  });

  it("the wrapper cannot be influenced by the TeX: same attributes for a hostile string and a plain one", () => {
    const renderMath = () => <b>ok</b>;
    const hostile = 'x" onmouseover="alert(1)" class="evil" data-math="fallback" <b>';
    const a = mount({ text: `\\( ${hostile} \\)`, renderMath });
    const b = mount({ text: "\\( x \\)", renderMath });
    const attrs = (el: Element) => Array.from(el.attributes).map((x) => `${x.name}=${x.value}`);
    expect(attrs(a.root.querySelector('[data-math="plugin"]') as Element)).toEqual(attrs(b.root.querySelector('[data-math="plugin"]') as Element));
    expect(a.root.innerHTML).not.toContain("onmouseover=");
  });

  it("a renderer that returns nothing falls back to the TeX", () => {
    for (const result of [null, undefined, false, ""]) {
      const { root, unmount } = mount({ text: "\\( q \\)", renderMath: () => result as never });
      expect(root.querySelector('[data-math="fallback"] code')?.textContent).toBe(" q ");
      unmount();
    }
  });

  it("a renderMath that throws does not break the page: the TeX shows and the rest renders", () => {
    const secret = "SECRET-TEX-MARKER";
    const renderMath = () => {
      throw new Error(`parse error near ${secret}`);
    };
    const { root } = mount({ text: `before \\( ${secret} \\) after\n\nnext paragraph`, renderMath });
    expect(root.querySelector('[data-math="fallback"] code')?.textContent).toBe(` ${secret} `);
    expect(root.textContent).toContain("before");
    expect(root.textContent).toContain("next paragraph");
    expect(root.querySelectorAll('[data-math="plugin"]').length).toBe(0);
  });

  it("a plug-in that throws while React renders its result is caught by a boundary of ours, and shows the TeX", () => {
    allowConsoleError = true; // React and jsdom report a render error themselves, outside our code
    const Boom: React.FC = () => {
      throw new Error("fixed text");
    };
    const { root } = mount({ text: "x \\( tex1 \\) y\n\nafter", renderMath: () => <Boom /> });
    expect(root.querySelector('[data-math="fallback"] code')?.textContent).toBe(" tex1 ");
    expect(root.textContent).toContain("after");
  });

  it("the boundary lets a changed formula try again (a stream goes on after a bad prefix)", () => {
    allowConsoleError = true;
    const Pick: React.FC<{ tex: string }> = ({ tex }) => {
      if (tex.includes("bad")) throw new Error("fixed text");
      return <b>ok</b>;
    };
    const renderMath = (tex: string) => <Pick tex={tex} />;
    const { rerender, container } = render(<AnswerView text={"\\( bad \\)"} renderMath={renderMath} />);
    expect(container.querySelector('[data-math="fallback"]')).not.toBeNull();
    rerender(<AnswerView text={"\\( good \\)"} renderMath={renderMath} />);
    expect(container.querySelector('[data-math="plugin"] b')?.textContent).toBe("ok");
    expect(container.querySelector('[data-math="fallback"]')).toBeNull();
  });

  it("the default cite is the plain text [S{n}]", () => {
    const { root } = mount({ text: "see [S1] and [S12]." });
    expect(root.querySelector("p")?.textContent).toBe("see [S1] and [S12].");
    expect(root.querySelector("p")?.children.length).toBe(0);
  });

  it("a custom renderCite is called with the number only, in order, and its result sits in a wrapper of ours", () => {
    const renderCite = vi.fn((n: number) => <u>{`chip${n}`}</u>);
    const { root } = mount({ text: "one [S1] two [S12]\n\n- item [S3]\n\n# head [S4]\n\n**bold [S5]**", renderCite });
    expect(renderCite.mock.calls).toEqual([[1], [12], [3], [4], [5]]);
    const chips = Array.from(root.querySelectorAll("u"));
    expect(chips.map((c) => c.textContent)).toEqual(["chip1", "chip12", "chip3", "chip4", "chip5"]);
    for (const chip of chips) {
      const wrapper = chip.parentElement as HTMLElement;
      expect(wrapper.tagName).toBe("SPAN");
      expect(Array.from(wrapper.attributes).map((a) => a.name)).toEqual(["class"]);
      expect(wrapper).not.toBe(root);
    }
    expect(root.textContent).not.toContain("[S1]");
  });

  it("a renderCite that throws, or returns nothing, shows the plain [S{n}] and the page goes on", () => {
    const { root } = mount({
      text: "a [S2] b",
      renderCite: () => {
        throw new Error("fixed text");
      },
    });
    expect(root.querySelector("p")?.textContent).toBe("a [S2] b");
    const { root: root2 } = mount({ text: "a [S2] b", renderCite: () => null });
    expect(root2.textContent).toContain("a [S2] b");
  });
});

describe("f) language attribute", () => {
  it("en, mr and hi are set; unknown and anything else are omitted", () => {
    for (const code of ["en", "mr", "hi"]) {
      const { root, unmount } = mount({ text: "x", language: code });
      expect(root.getAttribute("lang")).toBe(code);
      unmount();
    }
    for (const code of ["unknown", undefined, null, "", "EN", "xx", '"><script>']) {
      const { root, unmount } = mount({ text: "x", language: code });
      expect(root.hasAttribute("lang"), String(code)).toBe(false);
      unmount();
    }
  });
});

describe("g) streaming", () => {
  const LONG_MR = [
    "# प्रकाशसंश्लेषण",
    "",
    "वनस्पती **प्रकाशातून** अन्न तयार करतात [S1] आणि *ऊर्जा* साठवतात.",
    "",
    "1. पाणी \\( H_2O \\)",
    "2. कार्बन डायऑक्साइड",
    "",
    "> क्लोरोफिल [S2] लाल प्रकाश शोषते.",
    "",
    "```",
    "x = 1\t# टीप",
    "```",
    "",
    "- एक",
    "  - दोन",
    "",
    "---",
    "शेवट $$ a+b $$ आणि `कोड` आणि ![चित्र](https://x.example/a.png) आणि [दुवा](javascript:alert(1)).",
  ].join("\n");

  it("every prefix renders into one mounted component without throwing, and the final DOM equals a fresh render", () => {
    const { rerender, container } = render(<AnswerView text="" language="mr" />);
    for (let i = 1; i <= LONG_MR.length; i++) {
      rerender(<AnswerView text={LONG_MR.slice(0, i)} language="mr" />);
      if (i % 11 === 0) expect(container.innerHTML, `prefix ${i}`).toBe(freshHtml({ text: LONG_MR.slice(0, i), language: "mr" }));
    }
    expect(container.innerHTML).toBe(freshHtml({ text: LONG_MR, language: "mr" }));
    expect(audit(container.firstElementChild as Element)).toEqual([]);
  });

  it("an open code fence is an ordinary code block while it streams", () => {
    const { root } = mount({ text: "```\nlet a = 1;\nlet b" });
    expect(root.querySelector("pre code")?.textContent).toBe("let a = 1;\nlet b");
  });

  it("an unclosed marker stays literal text until it closes", () => {
    const { root, rerender } = mount({ text: "a **bold" });
    expect(root.querySelector("strong")).toBeNull();
    expect(root.textContent).toBe("a **bold");
    rerender(<AnswerView text="a **bold**" />);
    expect(root.querySelector("strong")?.textContent).toBe("bold");
  });
});

describe("h) semantics", () => {
  it("headings 1 to 3 render as h3 to h5, and there is no h1 or h2", () => {
    const { root } = mount({ text: "# a\n\n## b\n\n### c\n\n#### d" });
    expect(Array.from(root.querySelectorAll("h1,h2,h3,h4,h5,h6")).map((h) => `${h.tagName}:${h.textContent}`)).toEqual(["H3:a", "H4:b", "H5:c", "H5:d"]);
  });

  it("an ordered list has the start value as a number through the start prop; an unordered list has none", () => {
    const { root } = mount({ text: "3. a\n4. b\n\ntext\n\n0. z\n\n- u" });
    const ols = Array.from(root.querySelectorAll("ol"));
    expect(ols.map((o) => o.getAttribute("start"))).toEqual(["3", "0"]);
    expect(ols[0].start).toBe(3);
    expect(root.querySelector("ul")?.hasAttribute("start")).toBe(false);
    expect(root.querySelectorAll("li").length).toBe(4);
  });

  it("nested lists keep their depth (ul in li in ul)", () => {
    const { root } = mount({ text: "- a\n  - b\n    - c" });
    expect(root.querySelector("ul > li > ul > li > ul > li")?.textContent).toBe("c");
  });

  it("a very deep list of 100 levels renders within the parser caps", () => {
    const text = Array.from({ length: 100 }, (_, i) => `${"  ".repeat(i)}- level ${i + 1}`).join("\n");
    const { root } = mount({ text });
    expect(root.textContent).toContain("level 100");
    expect(root.querySelectorAll("ul").length).toBeLessThanOrEqual(8);
  });

  it("quote, divider, hard break and inline code use their own tags", () => {
    const { root } = mount({ text: "> q\n\nline  \nbreak and `c`\n\n---" });
    expect(root.querySelector("blockquote p")?.textContent).toBe("q");
    expect(root.querySelectorAll("hr").length).toBe(1);
    expect(root.querySelector("br")).not.toBeNull();
    expect(root.querySelector("p code")?.textContent).toBe("c");
  });

  it("an open code block is an ordinary code block: focusable, scrollable inside, labelled", () => {
    const { root } = mount({ text: "```\nvery long line " + "x".repeat(300), language: "en" });
    const pre = root.querySelector("pre") as HTMLElement;
    expect(pre.getAttribute("tabindex")).toBe("0");
    expect(pre.tabIndex).toBe(0);
    expect(pre.getAttribute("aria-label")).toBe(en["aria.code"]);
    expect(pre.className.split(/\s+/)).toEqual(expect.arrayContaining(["overflow-x-auto", "max-w-full", "whitespace-pre"]));
    expect(pre.querySelector("code")).not.toBeNull();
  });

  it("every code block (closed too) is focusable and labelled", () => {
    const { root } = mount({ text: "```\na\n```\n\ntext\n\n~~~\nb\n~~~" });
    const pres = Array.from(root.querySelectorAll("pre"));
    expect(pres.length).toBe(2);
    for (const pre of pres) {
      expect(pre.getAttribute("tabindex")).toBe("0");
      expect(pre.getAttribute("aria-label")).toBe(en["aria.code"]);
    }
  });

  it("B131: a code block is a named group: role=group (the constant) next to its label and focus, and no other element has a role", () => {
    const { root } = mount({ text: "```\na\n```\n\ntext [S1]\n\n~~~\nb\n~~~\n\n- item\n\n> quote\n\n$x^2$" });
    const pres = Array.from(root.querySelectorAll("pre"));
    expect(pres.length).toBe(2);
    for (const pre of pres) {
      expect(pre.getAttribute("role")).toBe("group");
      expect(pre.getAttribute("aria-label")).toBe(en["aria.code"]);
      expect(pre.getAttribute("tabindex")).toBe("0");
    }
    for (const el of Array.from(root.querySelectorAll("[role]"))) expect(el.tagName.toLowerCase()).toBe("pre");
    expect(root.querySelectorAll("[role=region], [role=landmark], [role=figure], [role=code]").length).toBe(0);
  });

  it("B131: the role is the same constant in Marathi, and a hostile text cannot change it", () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "true");
    const a = mount({ text: '```\nrole="button" onclick=x\n```', language: "mr" });
    expect(a.root.querySelector("pre")?.getAttribute("role")).toBe("group");
    expect(a.root.querySelectorAll("[role]").length).toBe(1);
    a.unmount();
  });

  it("B131: the allowlist check rejects a role that is not the constant on a code block, and a role anywhere else", () => {
    const run = (html: string) => {
      const host = document.createElement("div");
      host.innerHTML = html;
      return audit(host);
    };
    expect(run('<pre tabindex="0" aria-label="x" role="button"><code>c</code></pre>')).toContain("role-value");
    expect(run('<p role="group">t</p>')).toContain("role-value");
    expect(run('<pre role="group" tabindex="0"><code>c</code></pre>')).not.toContain("role-value");
    // a label without the group role is refused too
    expect(run(`<pre tabindex="0" aria-label="${en["aria.code"]}"><code>c</code></pre>`)).toContain("aria-label-without-group-role");
  });

  it("the code block label follows the language of the turn (Marathi when the flag is on, English otherwise)", () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "true");
    const a = mount({ text: "```\na\n```", language: "mr" });
    expect(a.root.querySelector("pre")?.getAttribute("aria-label")).toBe(mr["aria.code"]);
    a.unmount();
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "false");
    const b = mount({ text: "```\na\n```", language: "mr" });
    expect(b.root.querySelector("pre")?.getAttribute("aria-label")).toBe(en["aria.code"]);
  });

  it("long words and long code lines cannot widen the page: the root can shrink and wraps text, the code scrolls", () => {
    const { root } = mount({ text: "w".repeat(500) });
    const classes = root.className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["min-w-0", "max-w-full", "[overflow-wrap:anywhere]"]));
  });

  it("no element carries an id, style or any aria attribute other than the code label, and the only role is the constant group on a code block", () => {
    const { root } = mount({ text: "# h\n\n- a\n\n```\nc\n```\n\n[S1] \\( x \\)" });
    for (const el of allElements(root)) {
      if (el.hasAttribute("role")) {
        expect(el.tagName).toBe("PRE");
        expect(el.getAttribute("role")).toBe("group");
      }
      expect(el.hasAttribute("id")).toBe(false);
      expect(el.hasAttribute("style")).toBe(false);
      for (const a of Array.from(el.attributes)) if (a.name.startsWith("aria-")) expect(a.name).toBe("aria-label");
    }
  });
});

describe("unknown and broken trees", () => {
  it("an unknown block, inline or list item type renders nothing and never throws; the rest still renders", () => {
    const tree = {
      type: "root",
      children: [
        { type: "paragraph", children: [{ type: "text", text: "kept " }, { type: "sparkle", text: "LOST" }, { type: "text", text: "text" }] },
        { type: "table", children: [] },
        { type: "list", ordered: false, start: 1, children: [{ type: "listItem", children: [{ type: "gadget" }, { type: "paragraph", children: [{ type: "text", text: "item" }] }] }, { type: "weird" }] },
        { type: "blockquote", children: [{ type: "html", text: "<b>LOST</b>" }] },
      ],
    } as unknown as AstRoot;
    const { root } = mount({ tree });
    expect(root.textContent).toBe("kept textitem");
    expect(audit(root)).toEqual([]);
  });

  it("garbage in place of a tree renders an empty container", () => {
    for (const bad of [null, undefined, {}, { type: "root" }, { type: "root", children: "x" }, { type: "root", children: [null, 3, "x"] }, []]) {
      const { root, unmount } = mount({ tree: bad as unknown as AstRoot });
      expect(root.textContent).toBe("");
      unmount();
    }
  });

  it("a non-string text renders nothing", () => {
    for (const bad of [null, undefined, 5, {}]) {
      const { root, unmount } = mount({ text: bad as unknown as string });
      expect(root.textContent).toBe("");
      unmount();
    }
  });

  it("a tree and a text give the same DOM", () => {
    const text = "# a\n\n**b** [S1] \\( c \\)";
    expect(freshHtml({ tree: parseAnswer(text) })).toBe(freshHtml({ text }));
  });
});

describe("memoisation per block", () => {
  const PARAS = Array.from({ length: 6 }, (_, i) => `Paragraph ${i + 1} with a cite [S${i + 1}] in it.`);

  it("a long answer does not rebuild finished blocks: only the changed block calls its plug-ins again", () => {
    const renderCite = vi.fn((n: number) => `<${n}>`);
    const textOf = (last: string) => [...PARAS.slice(0, 5), last].join("\n\n");
    const { rerender } = render(<AnswerView text={textOf(PARAS[5])} renderCite={renderCite} />);
    expect(renderCite.mock.calls.length).toBe(6);
    renderCite.mockClear();
    rerender(<AnswerView text={textOf(PARAS[5] + " more")} renderCite={renderCite} />);
    expect(renderCite.mock.calls).toEqual([[6]]);
  });

  it("the same text again rebuilds nothing", () => {
    const renderCite = vi.fn((n: number) => `<${n}>`);
    const text = PARAS.join("\n\n");
    const { rerender } = render(<AnswerView text={text} renderCite={renderCite} />);
    renderCite.mockClear();
    rerender(<AnswerView text={text} renderCite={renderCite} />);
    expect(renderCite).not.toHaveBeenCalled();
  });

  it("a new plug-in function rebuilds every block that uses it", () => {
    const first = vi.fn((n: number) => `a${n}`);
    const second = vi.fn((n: number) => `b${n}`);
    const text = PARAS.join("\n\n");
    const { rerender, container } = render(<AnswerView text={text} renderCite={first} />);
    rerender(<AnswerView text={text} renderCite={second} />);
    expect(second.mock.calls.length).toBe(6);
    expect(container.textContent).toContain("b6");
    expect(container.textContent).not.toContain("a6");
  });

  it("a new math plug-in rebuilds the blocks that hold math", () => {
    const text = "one \\( x \\)\n\ntwo";
    const first = vi.fn(() => "A");
    const second = vi.fn(() => "B");
    const { rerender, container } = render(<AnswerView text={text} renderMath={first} />);
    rerender(<AnswerView text={text} renderMath={second} />);
    expect(container.textContent).toContain("B");
    expect(container.textContent).not.toContain("A");
  });

  // Each pair differs in one small field. The rendering after the change must equal a fresh render: a signature that ignores a field
  // would leave the old block on screen.
  const PAIRS: Array<[string, string, string]> = [
    ["text", "alpha", "alphb"],
    ["same length text", "one two", "one twp"],
    ["heading level", "# t", "## t"],
    ["list start", "1. a\n2. b", "2. a\n3. b"],
    ["list ordered", "1. a", "- a"],
    ["cite number", "x [S1]", "x [S2]"],
    ["math display flag", "\\( a \\)", "\\[ a \\]"],
    ["math text", "$$ a $$", "$$ b $$"],
    ["code open flag", "```\na", "```\na\n```"],
    ["code text", "```\na\n```", "```\nb\n```"],
    ["strong to em", "**a**", "*a*"],
    ["nested item", "- a\n  - b", "- a\n  - c"],
    ["quote text", "> a", "> b"],
    ["divider to text", "---", "--x"],
  ];
  for (const [name, a, b] of PAIRS) {
    it(`a change in ${name} shows on screen and the signatures differ`, () => {
      const { rerender, container } = render(<AnswerView text={`first\n\n${a}\n\nlast`} />);
      rerender(<AnswerView text={`first\n\n${b}\n\nlast`} />);
      expect(container.innerHTML).toBe(freshHtml({ text: `first\n\n${b}\n\nlast` }));
      const sig = (t: string) => parseAnswer(t).children.map(blockSignature).join("|");
      expect(sig(`first\n\n${a}\n\nlast`)).not.toBe(sig(`first\n\n${b}\n\nlast`));
    });
  }

  it("the signature is the same for equal blocks and does not depend on other blocks", () => {
    const x = parseAnswer("a **b**\n\nc").children[0];
    const y = parseAnswer("a **b**\n\nd\n\ne").children[0];
    expect(blockSignature(x)).toBe(blockSignature(y));
  });
});

// ---- step 6b-5c: the maths plug-in inside the answer renderer's allowlist -------------------------------------------------------

describe("j) MathML is allowed only inside the maths wrapper", () => {
  async function primedRenderer() {
    const { createMathRenderer } = await import("../math/mathRenderer");
    const temml = (await import("temml")).default;
    const renderMath = createMathRenderer({ loadLibrary: () => Promise.resolve(temml as never), supportsMathML: () => true });
    const probe = render(<AnswerView text={"\\( x \\)"} renderMath={renderMath} />);
    await waitFor(() => expect(probe.container.querySelector("math")).not.toBeNull());
    probe.unmount();
    return renderMath;
  }

  it("every sample of the answer corpus, drawn with the real maths plug-in, passes the same audit (MathML only under the wrapper)", async () => {
    const renderMath = await primedRenderer();
    const failures: string[] = [];
    let withMath = 0;
    STATIC_SAMPLES.forEach((sample, index) => {
      const { root, unmount } = mount({ text: sample.text, language: LANGS[index % LANGS.length], renderMath });
      if (root.querySelector("math")) withMath += 1;
      for (const p of audit(root)) failures.push(`${sample.id}: ${p}`);
      if (root.querySelectorAll(HOSTILE_SELECTOR).length > 0) failures.push(`${sample.id}: hostile element`);
      unmount();
    });
    expect(failures).toEqual([]);
    expect(withMath).toBeGreaterThan(5);
  });

  it("the audit is not vacuous for MathML: a stray math element, an unlisted element, an unlisted attribute and a bad class are all reported", () => {
    const wrap = (html: string) => {
      const host = document.createElement("div");
      host.innerHTML = html;
      return host;
    };
    expect(audit(wrap("<math><mi>x</mi></math>"))).toEqual(expect.arrayContaining(["mathml-outside-wrapper"]));
    expect(audit(wrap('<span data-math="plugin"><p><math><mi>x</mi></math></p></span>'))).toEqual(expect.arrayContaining(["mathml-not-under-math"]));
    // a stray mi after the math element is parsed as an HTML element, which the HTML allowlist refuses
    expect(audit(wrap('<span data-math="plugin"><math><mi>x</mi></math><mi>y</mi></span>'))).toEqual(expect.arrayContaining(["tag:mi"]));
    expect(audit(wrap('<span data-math="plugin"><math><annotation>x</annotation></math></span>'))).toEqual(expect.arrayContaining(["mathml-tag:annotation"]));
    expect(audit(wrap('<span data-math="plugin"><math><mi mathcolor="red">x</mi></math></span>'))).toEqual(expect.arrayContaining(["mathml-attr:mathcolor"]));
    expect(audit(wrap('<span data-math="plugin"><math><mi onclick="x">x</mi></math></span>'))).toEqual(expect.arrayContaining(["mathml-attr:onclick"]));
    expect(audit(wrap('<span data-math="plugin"><math><mi style="color:red">x</mi></math></span>'))).toEqual(expect.arrayContaining(["mathml-attr:style"]));
    expect(audit(wrap('<span data-math="plugin"><math><mi class="evil">x</mi></math></span>'))).toEqual(expect.arrayContaining(["mathml-class-value"]));
    expect(audit(wrap('<span data-math="plugin"><math class="cm-root"><mi>x</mi></math></span>')).filter((p) => p.startsWith("mathml"))).toEqual([]);
  });

  it("the HTML allowlist is untouched: an HTML element that is not on the 6b-5b list is still reported, inside the wrapper too", () => {
    const host = document.createElement("div");
    host.innerHTML = '<span data-math="plugin"><math><mi>x</mi></math><a href="x">y</a></span>';
    expect(audit(host)).toEqual(expect.arrayContaining(["tag:a", "attr:href"]));
  });

  it("the wrapper attributes do not depend on the formula, with the real plug-in either", async () => {
    const renderMath = await primedRenderer();
    const hostile = 'x" onmouseover="alert(1)" class="evil" data-math="fallback" <b>';
    const a = mount({ text: `\\( ${hostile} \\)`, renderMath });
    const b = mount({ text: "\\( x \\)", renderMath });
    const attrs = (el: Element) => Array.from(el.attributes).map((x) => `${x.name}=${x.value}`).sort();
    const wa = a.root.querySelector('[data-math="plugin"]');
    const wb = b.root.querySelector('[data-math="plugin"]');
    if (wa && wb) expect(attrs(wa)).toEqual(attrs(wb));
    expect(a.root.querySelectorAll("[onmouseover]").length).toBe(0);
  });
});

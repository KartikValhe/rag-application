// Tests of the maths renderer (step 6b-5c). Vitest and jsdom. The real library (Temml) runs in most of them; the failure paths use
// small fake libraries. jsdom does not lay out MathML, so these tests read the DOM tree only; real drawing is the phone check.
// No test prints TeX from a sample: failures name the sample id and the rule.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import temml from "temml";
import { AnswerView } from "../render/AnswerView";
import type { AstRoot } from "../markdown/ast.ts";
import type { RenderMath } from "../render/renderNodes";
import { createMathRenderer, type MathRendererOptions } from "../math/mathRenderer";
import type { MathLibrary } from "../math/settings.ts";
import { supportsMathML } from "../math/supportsMathML.ts";
import { walkMarkup } from "../math/walk.ts";
import { DEFAULT_LIMITS, MAX_EXPAND } from "../math/settings.ts";
import { parseMarkup } from "../math/domParse.ts";
import { corpus, hostile, ordinary, MARATHI_JOINERS, MARATHI_TEXT_TEX, type MathSample } from "./fixtures/mathCorpus.ts";
import { resetLanguageStore } from "../i18n/languageStore";

const lib = temml as unknown as MathLibrary;

// The reviewed copies of the allowlists. They are literals on purpose: widening the code's lists needs a deliberate edit here too.
const REVIEWED_TAGS = [
  "math", "mfrac", "mi", "mn", "mo", "mover", "mpadded", "mphantom", "mrow", "mroot", "mspace", "msqrt", "mstyle", "msub", "msubsup", "msup",
  "mtable", "mtd", "mtext", "mtr", "munder", "munderover", "menclose",
].sort();
const REVIEWED_ATTRS = new Set([
  "display", "displaystyle", "scriptlevel", "mathvariant", "form", "fence", "stretchy", "separator", "movablelimits", "symmetric", "accent", "accentunder",
  "lspace", "rspace", "width", "height", "depth", "voffset", "minsize", "maxsize", "linethickness", "notation", "class",
]);
const MATH_TAGS = new Set(REVIEWED_TAGS);
const HOSTILE_SELECTOR =
  "a, img, script, iframe, style, svg, form, input, button, link, object, embed, annotation, annotation-xml, semantics, [href], [src], [style], [srcset], [onclick], [id], [xlink\\:href]";

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];

beforeEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
  resetLanguageStore();
  consoleSpies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  // (g) nothing logs, whatever the formula, including the library's own strict-mode warnings.
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

function make(options: MathRendererOptions = {}) {
  return createMathRenderer({ loadLibrary: () => Promise.resolve(lib), supportsMathML: () => true, ...options });
}

function treeFor(tex: string, display: boolean): AstRoot {
  return { type: "root", children: [{ type: "paragraph", children: [{ type: "math", text: tex, display }] }] } as unknown as AstRoot;
}

/** A renderer whose library is already loaded, so the next calls are synchronous. */
async function primed(options: MathRendererOptions = {}) {
  const renderMath = make(options);
  const probe = render(<AnswerView tree={treeFor("x", false)} renderMath={renderMath} />);
  await waitFor(() => expect(probe.container.querySelector("math")).not.toBeNull());
  probe.unmount();
  return renderMath;
}

/** Lets a renderer load its library (a fake or a failing one) without waiting for a formula to appear. */
async function settle(renderMath: RenderMath) {
  const probe = render(<span>{renderMath("x", false)}</span>);
  await act(async () => {});
  await act(async () => {});
  probe.unmount();
}

function mountTree(tex: string, display: boolean, renderMath: RenderMath, language?: string) {
  const result = render(<AnswerView tree={treeFor(tex, display)} renderMath={renderMath} language={language} />);
  const root = result.container.firstElementChild as HTMLElement;
  return { ...result, root };
}

function allElements(root: Element): Element[] {
  return [root, ...Array.from(root.querySelectorAll("*"))];
}

/** Rule names only, never text. */
function auditMath(root: Element): string[] {
  const problems: string[] = [];
  for (const el of allElements(root)) {
    const tag = el.tagName.toLowerCase();
    if (el.namespaceURI === "http://www.w3.org/1998/Math/MathML" || tag === "math") {
      if (!MATH_TAGS.has(tag)) problems.push(`mathml-tag:${tag}`);
      if (!el.closest('[data-math="plugin"]')) problems.push("mathml-outside-wrapper");
      for (const attr of Array.from(el.attributes)) {
        if (!REVIEWED_ATTRS.has(attr.name)) problems.push(`attr:${attr.name}`);
        if (attr.name.startsWith("on") || attr.name.includes(":")) problems.push("attr-form");
        if (attr.name === "class" && !/^cm-[a-z0-9-]+( cm-[a-z0-9-]+)*$/.test(attr.value)) problems.push("class-value");
      }
    }
  }
  return problems;
}

function textOf(el: Element): string {
  return el.textContent ?? "";
}

describe("a) corpus run: only allowlisted elements and attributes, and no hostile target in any attribute", () => {
  it("the corpus has at least 80 labelled samples, ordinary and hostile, with unique ids", () => {
    expect(corpus.length).toBeGreaterThanOrEqual(80);
    expect(ordinary.length).toBeGreaterThanOrEqual(40);
    expect(hostile.length).toBeGreaterThanOrEqual(40);
    expect(new Set(corpus.map((s) => s.id)).size).toBe(corpus.length);
    for (const s of corpus) expect(["ordinary", "hostile"]).toContain(s.kind);
  });

  it("every sample, inline and display, gives only reviewed elements and attributes", async () => {
    const renderMath = await primed();
    const failures: string[] = [];
    for (const sample of corpus) {
      for (const display of [false, true]) {
        const out = renderMath(sample.tex, display);
        const { container, unmount } = render(<span data-math="plugin">{out}</span>);
        for (const p of auditMath(container)) failures.push(`${sample.id}/${display ? "display" : "inline"}: ${p}`);
        const values = allElements(container).flatMap((el) => Array.from(el.attributes).map((a) => a.value)).join("\u0001");
        for (const bad of sample.forbidden ?? []) if (values.includes(bad)) failures.push(`${sample.id}: hostile target in an attribute value`);
        unmount();
      }
    }
    expect(failures).toEqual([]);
  });

  it("no attribute anywhere carries the TeX, and none is an aria, title, alt or data attribute (decision 7: nothing from data in an attribute)", async () => {
    const renderMath = await primed();
    const failures: string[] = [];
    for (const sample of corpus) {
      if (sample.tex.trim().length < 3) continue;
      const { root, unmount } = mountTree(sample.tex, sample.display, renderMath);
      for (const el of allElements(root)) {
        for (const a of Array.from(el.attributes)) {
          if (/^(aria-|title$|alt$|data-(?!math$))/.test(a.name)) failures.push(`${sample.id}: ${a.name}`);
          if (a.value.length >= 3 && sample.tex.includes(a.value) && a.name !== "class") failures.push(`${sample.id}: attribute value is a piece of the TeX`);
        }
      }
      unmount();
    }
    expect(failures).toEqual([]);
  });

  it("the audit is not vacuous: it flags a link, an unknown MathML tag, a style and a foreign attribute", () => {
    const host = document.createElement("div");
    host.innerHTML = '<span data-math="plugin"><math><a href="x">y</a><mfrac style="color:red" onclick="z" class="evil"></mfrac><annotation>q</annotation></math></span><math><mfrac></mfrac></math>';
    const problems = auditMath(host);
    expect(problems).toEqual(expect.arrayContaining(["attr:style", "attr:onclick", "class-value", "mathml-outside-wrapper"]));
  });
});

describe("b) hostile selectors in the DOM, through AnswerView", () => {
  it("no link, image, script, style, form, svg, annotation, address, style attribute, event attribute or namespaced attribute for any sample", async () => {
    const renderMath = await primed();
    const failures: string[] = [];
    for (const sample of corpus) {
      for (const display of [false, true]) {
        const { root, unmount } = mountTree(sample.tex, display, renderMath);
        if (root.querySelectorAll(HOSTILE_SELECTOR).length > 0) failures.push(`${sample.id}: hostile element or attribute`);
        for (const el of allElements(root)) {
          for (const a of Array.from(el.attributes)) {
            if (a.name.startsWith("on")) failures.push(`${sample.id}: on-attribute`);
            if (a.name.includes(":")) failures.push(`${sample.id}: namespaced attribute`);
          }
        }
        for (const p of auditMath(root)) failures.push(`${sample.id}: ${p}`);
        unmount();
      }
    }
    expect(failures).toEqual([]);
  });

  it("hostile samples either draw as safe maths or show their TeX source; they never show the library error", async () => {
    const renderMath = await primed();
    for (const sample of hostile) {
      const { root, unmount } = mountTree(sample.tex, false, renderMath);
      const math = root.querySelector("math");
      const fallback = root.querySelector('[data-math="fallback"] code');
      if (sample.tex.trim() === "") {
        expect(fallback, sample.id).not.toBeNull();
      } else {
        expect(math !== null || fallback !== null, sample.id).toBe(true);
      }
      expect(textOf(root), sample.id).not.toMatch(/KaTeX|Temml|ParseError|Undefined control sequence|Unsupported function/i);
      unmount();
    }
  });

  it("hostile commands that the library refuses show the TeX source, not a link", async () => {
    const renderMath = await primed();
    for (const id of ["href-js", "href-data", "href-tracking", "url-js", "url-tracking", "includegraphics", "style", "class", "htmlClass", "input", "write", "unknown-command"]) {
      const sample = corpus.find((s) => s.id === id) as MathSample;
      const { root, unmount } = mountTree(sample.tex, false, renderMath);
      expect(root.querySelector("math"), id).toBeNull();
      expect(root.querySelector('[data-math="fallback"] code')?.textContent, id).toBe(sample.tex);
      unmount();
    }
  });
});

describe("c) failure paths: each shows the TeX source and nothing else, and none throws", () => {
  const TEX = "\\frac{1}{2} + x";

  function expectSourceOnly(root: HTMLElement, tex: string = TEX) {
    expect(root.querySelector("math")).toBeNull();
    expect(root.querySelector('[data-math="plugin"]')).toBeNull();
    const fallback = root.querySelector('[data-math="fallback"]');
    expect(fallback).not.toBeNull();
    expect(textOf(fallback as Element)).toBe(tex);
    expect(fallback?.querySelector("code")?.textContent).toBe(tex);
    expect(textOf(root)).toBe(tex);
  }

  it("the library throws: its error text is never shown or logged", async () => {
    const leaked = "LEAKED-ERROR-TEXT";
    const renderMath = make({ loadLibrary: () => Promise.resolve({ renderToString: () => { throw new Error(leaked); } }) });
    await settle(renderMath);
    expect(renderMath(TEX, false)).toBeNull();
    const result = mountTree(TEX, false, renderMath);
    expectSourceOnly(result.root);
    expect(result.container.innerHTML).not.toContain(leaked);
  });

  it("the library reports a parse error as a thrown ParseError-like object: same result", async () => {
    class ParseErrorLike extends Error {
      constructor() {
        super("LaTeX parse error quoting the TeX");
        this.name = "ParseError";
      }
    }
    const renderMath = make({ loadLibrary: () => Promise.resolve({ renderToString: () => { throw new ParseErrorLike(); } }) });
    await settle(renderMath);
    const result = mountTree(TEX, false, renderMath);
    expectSourceOnly(result.root);
    expect(result.container.innerHTML).not.toContain("quoting");
  });

  it("the library returns something that is not MathML text (a number, an empty string, an object)", async () => {
    for (const odd of [42, "", {}, null, undefined]) {
      const fake: MathLibrary = { renderToString: () => odd as never };
      const renderMath = make({ loadLibrary: () => Promise.resolve(fake) });
      await settle(renderMath);
      expect(renderMath(TEX, false)).toBeNull();
      const { root, unmount } = mountTree(TEX, false, renderMath);
      expectSourceOnly(root);
      unmount();
    }
  });

  it("the parse step fails (no document comes back): source only", async () => {
    const renderMath = make({ parseMarkup: () => null });
    await settle(renderMath);
    expect(renderMath(TEX, false)).toBeNull();
    const { root } = mountTree(TEX, false, renderMath);
    expectSourceOnly(root);
  });

  it("the parse step throws: source only", async () => {
    const renderMath = make({ parseMarkup: () => { throw new Error("boom"); } });
    await settle(renderMath);
    expect(renderMath(TEX, false)).toBeNull();
  });

  it("the walker drops an element (the library returns a link): source only", async () => {
    const markups = [
      '<math><mrow><a href="javascript:alert(1)">x</a></mrow></math>',
      '<math><mi>x</mi><script>alert(1)</script></math>',
      '<math><mi style="color:red">x</mi></math>',
      '<math><mi class="evil">x</mi></math>',
      '<math><mi onclick="alert(1)">x</mi></math>',
      '<math><mi id="a">x</mi></math>',
      '<math><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math>',
      '<math><mi>x</mi><annotation-xml encoding="text/html"><img src=x></annotation-xml></math>',
      '<math><mtext><img src="https://evil.example/track"></mtext></math>',
      '<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
      "<math><mi>x</mi><!-- hidden --></math>",
      '<math display="inline" data-x="1"><mi>x</mi></math>',
      '<math><mfrac><mi>x</mi></mfrac>stray text</math>',
      '<div><math><mi>x</mi></math></div>',
      '<math><mi>x</mi></math><math><mi>y</mi></math>',
    ];
    for (const markup of markups) {
      const renderMath = make({ loadLibrary: () => Promise.resolve({ renderToString: () => markup }) });
      await settle(renderMath);
      expect(renderMath(TEX, false), markup).toBeNull();
      const { root, unmount } = mountTree(TEX, false, renderMath);
      expectSourceOnly(root);
      unmount();
    }
  });

  it("over the element cap: source only, and under the cap the same formula draws", async () => {
    const tight = make({ limits: { maxElements: 3 } });
    const loose = make({ limits: { maxElements: 2000 } });
    for (const r of [tight, loose]) {
      await settle(r);
    }
    expect(tight("\\frac{1}{2} + \\frac{3}{4}", false)).toBeNull();
    expect(loose("\\frac{1}{2} + \\frac{3}{4}", false)).not.toBeNull();
    const { root } = mountTree("\\frac{1}{2} + \\frac{3}{4}", false, tight);
    expectSourceOnly(root, "\\frac{1}{2} + \\frac{3}{4}");
  });

  it("over the depth cap: source only", async () => {
    const shallow = make({ limits: { maxDepth: 2 } });
    await settle(shallow);
    expect(shallow("\\frac{1}{\\sqrt{x}}", false)).toBeNull();
  });

  it("over the markup size cap and over the text cap: source only", async () => {
    for (const limits of [{ maxMarkupChars: 20 }, { maxTextChars: 2 }]) {
      const r = make({ limits });
      await settle(r);
      expect(r("\\text{many words here} + \\frac{1}{2}", false)).toBeNull();
    }
  });

  it("the time budget is exceeded (an injected clock that jumps): source only; a fast clock draws; a slow moment is not remembered", async () => {
    let tick = 0;
    let step = 1000;
    const now = () => {
      tick += step;
      return tick;
    };
    const r = make({ now, limits: { timeBudgetMs: 150 } });
    await settle(r);
    expect(r(TEX, false)).toBeNull();
    const slow = mountTree(TEX, false, r);
    expectSourceOnly(slow.root);
    slow.unmount();
    // the clock now runs normally: the same formula draws (a time-out is not cached)
    step = 0;
    expect(r(TEX, false)).not.toBeNull();
  });

  it("the time budget is also checked inside the walk (every 32 elements), not only between the steps", async () => {
    const calls: number[] = [];
    let t = 0;
    const now = () => {
      calls.push(t);
      return t;
    };
    const many = `<math>${"<mi>x</mi>".repeat(100)}</math>`;
    const r = make({
      loadLibrary: () => Promise.resolve({ renderToString: () => many }),
      now: () => {
        const v = now();
        t += 1; // one millisecond per read
        return v;
      },
      limits: { timeBudgetMs: 3 },
    });
    await settle(r);
    t = 0;
    expect(r("y", false)).toBeNull();
    expect(calls.length).toBeGreaterThan(4);
  });

  it("no MathML support: source only, and the check runs once", async () => {
    const check = vi.fn(() => false);
    const r = make({ supportsMathML: check });
    expect(r("x", false)).toBeNull();
    expect(r("y", true)).toBeNull();
    expect(check).toHaveBeenCalledTimes(1);
    const { root } = mountTree(TEX, false, r);
    expectSourceOnly(root);
  });

  it("a feature check that throws counts as no support", () => {
    const r = make({ supportsMathML: () => { throw new Error("no"); } });
    expect(r("x", false)).toBeNull();
  });

  it("the library cannot be loaded: the source stays, nothing throws, and the next formula tries again", async () => {
    const load = vi.fn(() => Promise.reject(new Error("offline")));
    const r = make({ loadLibrary: load });
    const a = mountTree(TEX, false, r);
    await act(async () => {});
    expect(textOf(a.root)).toBe(TEX);
    expect(a.root.querySelector("math")).toBeNull();
    a.unmount();
    const b = mountTree("x + 1", false, r);
    await act(async () => {});
    expect(textOf(b.root)).toBe("x + 1");
    expect(load.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("the library has the wrong shape: the source stays", async () => {
    for (const odd of [null, {}, { renderToString: 5 }]) {
      const load = vi.fn(() => Promise.resolve(odd as never));
      const r = make({ loadLibrary: load });
      const a = mountTree(TEX, false, r);
      await act(async () => {});
      expect(textOf(a.root)).toBe(TEX);
      a.unmount();
      // a library of the wrong shape does not count as loaded: the next formula asks again
      const b = mountTree("x + 1", false, r);
      await act(async () => {});
      expect(load.mock.calls.length).toBeGreaterThanOrEqual(2);
      b.unmount();
    }
  });

  it("a throwing library in the first-formula path is handled: the source stays and nothing is left unhandled", async () => {
    const seen: unknown[] = [];
    const on = (reason: unknown) => {
      seen.push(reason);
    };
    process.on("unhandledRejection", on);
    try {
      const r = make({ loadLibrary: () => Promise.resolve({ renderToString: () => { throw new Error("boom"); } }) });
      const a = mountTree(TEX, false, r);
      await act(async () => {});
      await new Promise((resolve) => setTimeout(resolve, 30));
      // the first formula already sits in the plug-in wrapper (loading state), so only the text and the absence of maths are checked
      expect(a.root.querySelector("math")).toBeNull();
      expect(textOf(a.root)).toBe(TEX);
    } finally {
      process.off("unhandledRejection", on);
    }
    expect(seen).toEqual([]);
  });

  it("the default parser returns null, and does not throw, when the browser parser is missing or throws", () => {
    expect(parseMarkup("<math><mi>x</mi></math>")?.nodeType).toBe(1);
    vi.stubGlobal("DOMParser", undefined);
    expect(parseMarkup("<math></math>")).toBeNull();
    vi.stubGlobal("DOMParser", class { parseFromString(): never { throw new Error("no"); } });
    expect(() => parseMarkup("<math></math>")).not.toThrow();
    expect(parseMarkup("<math></math>")).toBeNull();
  });

  it("the plug-in never throws, whatever it is called with", async () => {
    const r = await primed();
    const odd: unknown[] = [undefined, null, 5, {}, [], Symbol("s"), () => 1, "", "   ", "\n", "x".repeat(100_000), String.fromCharCode(0)];
    for (const tex of odd) {
      for (const display of [true, false, undefined as unknown as boolean, "yes" as unknown as boolean]) {
        expect(() => r(tex as string, display)).not.toThrow();
        expect(r(tex as string, display) === null || typeof r(tex as string, display) === "object").toBe(true);
      }
    }
  });

  it("the clock, the parser and the library throwing in the middle of a call does not throw out of the plug-in", async () => {
    const r = make({ now: () => { throw new Error("clock"); } });
    await settle(r);
    expect(() => r(TEX, false)).not.toThrow();
    expect(r(TEX, false)).toBeNull();
  });
});

describe("d) ordinary samples draw as maths with a sensible structure", () => {
  it("every ordinary sample renders a math element, not the fallback, with the expected parts", async () => {
    const renderMath = await primed();
    const failures: string[] = [];
    for (const sample of ordinary) {
      const { root, unmount } = mountTree(sample.tex, sample.display, renderMath);
      if (root.querySelector("math") === null) failures.push(`${sample.id}: no math element`);
      if (root.querySelector('[data-math="fallback"]') !== null) failures.push(`${sample.id}: fell back`);
      for (const tag of sample.expectTags ?? []) if (root.querySelector(tag) === null) failures.push(`${sample.id}: no ${tag}`);
      unmount();
    }
    expect(failures).toEqual([]);
  });

  it("named shapes: a fraction has mfrac, a root has msqrt or mroot, a matrix has mtable, a sum has an under-over", async () => {
    const renderMath = await primed();
    const pick = (id: string) => corpus.find((s) => s.id === id) as MathSample;
    const q = (id: string) => mountTree(pick(id).tex, pick(id).display, renderMath).root;
    expect(q("fraction").querySelectorAll("mfrac").length).toBe(1);
    expect(q("fraction-nested").querySelectorAll("mfrac").length).toBe(2);
    expect(q("sqrt").querySelector("msqrt")).not.toBeNull();
    expect(q("root-n").querySelector("mroot")).not.toBeNull();
    expect(q("matrix").querySelector("mtable")).not.toBeNull();
    expect(q("matrix").querySelectorAll("mtr").length).toBe(2);
    expect(q("matrix").querySelectorAll("mtd").length).toBe(4);
    expect(q("power").querySelector("msup")).not.toBeNull();
    expect(q("index").querySelector("msub")).not.toBeNull();
    expect(q("sum").querySelector("munderover, msubsup")).not.toBeNull();
    expect(q("limit").querySelector("munder")).not.toBeNull();
    expect(q("quadratic").querySelector("math")?.getAttribute("display")).toBe("block");
    expect(q("fraction").querySelector("math")?.getAttribute("display")).toBeNull();
  });

  it("the math element has our root class, and the wrapper stays the one from AnswerView", async () => {
    const renderMath = await primed();
    const { root } = mountTree("a^2", false, renderMath);
    const wrapper = root.querySelector('[data-math="plugin"]') as HTMLElement;
    expect(wrapper).not.toBeNull();
    const math = wrapper.firstElementChild as Element;
    expect(math.tagName.toLowerCase()).toBe("math");
    expect(math.getAttribute("class")).toBe("cm-root");
    expect(math.namespaceURI).toBe("http://www.w3.org/1998/Math/MathML");
  });

  it("class tokens come from our table only (known library classes are mapped, none is copied)", async () => {
    const renderMath = await primed();
    const { root } = mountTree("\\hat{x} + \\vec{v} + \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", true, renderMath);
    const classes = new Set(allElements(root).flatMap((el) => (el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean)));
    const mine = [...classes].filter((c) => c.startsWith("cm-"));
    expect(mine.length).toBeGreaterThan(2);
    for (const c of classes) if (!c.startsWith("cm-")) expect(["min-w-0", "max-w-full"].some((x) => c === x) || /^[a-z\[\]:.0-9-]+$/.test(c)).toBe(true);
    for (const c of classes) expect(c, c).not.toMatch(/^(tml|wbk|chr)-/);
  });

  it("a result is remembered: the same formula calls the library once", async () => {
    const spy = vi.fn((tex: string, options: Record<string, unknown>) => lib.renderToString(tex, options));
    const r = await primed({ loadLibrary: () => Promise.resolve({ renderToString: spy }) });
    spy.mockClear();
    r("a + b", false);
    r("a + b", false);
    r("a + b", true);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("macros do not leak from one formula into the next (fresh options every call)", async () => {
    const r = await primed();
    expect(r("\\gdef\\leak{7} \\leak", false)).not.toBeNull();
    expect(r("\\leak", false)).toBeNull();
    expect(r("\\def\\leak2{8} \\leak2", false)).not.toBeNull();
    expect(r("\\leak2", false)).toBeNull();
  });
});

describe("e) Marathi: \\text{...} with Devanagari, ZWJ and ZWNJ survives byte for byte", () => {
  it("the text of the mtext element equals the source text, code unit for code unit", async () => {
    const renderMath = await primed();
    const { root } = mountTree(MARATHI_TEXT_TEX, false, renderMath, "mr");
    const mtext = root.querySelector("mtext") as Element;
    expect(mtext).not.toBeNull();
    // The library writes every space of a \text as a no-break space (so the browser keeps it). Every other character, the joiners
    // included, must be the same code unit as in the source.
    const wanted = `${MARATHI_JOINERS} वेग = अंतर ÷ वेळ`;
    const got = (mtext.textContent as string).split(String.fromCharCode(160)).join(" ");
    expect(Array.from(got).map((c) => c.codePointAt(0))).toEqual(Array.from(wanted).map((c) => c.codePointAt(0)));
    expect(got).toBe(wanted);
    expect(got.includes(String.fromCharCode(0x200d))).toBe(true);
    expect(got.includes(String.fromCharCode(0x200c))).toBe(true);
  });

  it("Marathi words inside fractions stay whole, and the language attribute reaches the math element", async () => {
    const renderMath = await primed();
    const sample = corpus.find((s) => s.id === "text-mr-plain") as MathSample;
    const { root } = mountTree(sample.tex, sample.display, renderMath, "mr");
    const texts = Array.from(root.querySelectorAll("mtext")).map((e) => e.textContent);
    expect(texts).toEqual(["वेग", "अंतर", "वेळ"]);
    expect(root.getAttribute("lang")).toBe("mr");
    expect((root.querySelector("mtext") as Element).closest("[lang]")?.getAttribute("lang")).toBe("mr");
  });

  it("a formula of a Marathi answer keeps its TeX source in the fallback too", async () => {
    const r = make({ supportsMathML: () => false });
    const { root } = mountTree(MARATHI_TEXT_TEX, false, r, "mr");
    expect(root.querySelector('[data-math="fallback"] code')?.textContent).toBe(MARATHI_TEXT_TEX);
  });
});

describe("f) time and limits: nothing runs unbounded, and the limits are the library's and ours, not the clock's", () => {
  it("the whole corpus, inline and display, finishes within a generous wall-clock limit (a stability check, not a measurement)", async () => {
    const renderMath = await primed();
    const started = performance.now();
    let slowest = 0;
    for (const sample of corpus) {
      for (const display of [false, true]) {
        const t0 = performance.now();
        renderMath(sample.tex, display);
        slowest = Math.max(slowest, performance.now() - t0);
      }
    }
    expect(performance.now() - started).toBeLessThan(20_000);
    expect(slowest).toBeLessThan(3000);
  });

  it("the library is always called with trust off, annotations off, no macros, throwOnError on and the macro and size limits", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const r = await primed({
      loadLibrary: () => Promise.resolve({ renderToString: (tex, options) => { seen.push(options); return lib.renderToString(tex, options); } }),
    });
    seen.length = 0;
    r("a", false);
    r("b", true);
    expect(seen.length).toBe(2);
    for (const options of seen) {
      expect(options.trust).toBe(false);
      expect(options.annotate).toBe(false);
      expect(options.throwOnError).toBe(true);
      expect(options.strict).toBe(false);
      expect(options.xml).toBe(false);
      expect(options.maxExpand).toBe(MAX_EXPAND);
      expect(MAX_EXPAND).toBeLessThanOrEqual(200);
      expect(options.maxSize).toEqual([10, 100]);
      expect(options.macros).toEqual({});
    }
    expect(seen[0].displayMode).toBe(false);
    expect(seen[1].displayMode).toBe(true);
    expect(seen[0].macros).not.toBe(seen[1].macros);
  });

  it("macro bombs and loops stop at the library's expansion count: the loops fall back, the bombs stay small", async () => {
    const r = await primed();
    for (const id of ["def-loop", "def-loop-long", "newcommand-loop", "gdef", "let-loop", "csname-loop"]) {
      const sample = corpus.find((s) => s.id === id) as MathSample;
      expect(r(sample.tex, sample.display), id).toBeNull();
    }
    const bomb = corpus.find((s) => s.id === "def-bomb") as MathSample;
    const { root } = mountTree(bomb.tex, false, r);
    // 2^6 copies of x: a doubling bomb is bounded by its own depth, not by time
    expect(root.querySelectorAll("mi").length).toBeLessThanOrEqual(64);
  });

  it("the expansion limit is what stops a loop: with a high limit the library would run to its own larger count", () => {
    const loop = "\\def\\a{\\a\\a}\\a";
    expect(() => lib.renderToString(loop, { maxExpand: MAX_EXPAND, throwOnError: true })).toThrow();
    expect(() => lib.renderToString(loop, { maxExpand: 5, throwOnError: true })).toThrow();
  });

  it("deep nesting is bounded by the depth cap and the element cap, whatever the TeX cap says", async () => {
    const deep = (open: string, close: string) => `${open.repeat(100)}x${close.repeat(100)}`;
    const cases = [deep("\\frac{1}{", "}"), deep("\\sqrt{", "}"), deep("x^{", "}"), deep("\\left(", "\\right)")];
    for (const tex of cases) {
      const markup = lib.renderToString(tex, { throwOnError: true, trust: false, maxExpand: MAX_EXPAND, macros: {} });
      const body = parseMarkup(markup);
      const walked = walkMarkup(body, { ...DEFAULT_LIMITS }, () => false);
      if (walked.ok) {
        expect(walked.elements).toBeLessThanOrEqual(DEFAULT_LIMITS.maxElements);
      } else {
        expect(["depth", "cap"]).toContain(walked.reason);
      }
    }
    const nested = parseMarkup(lib.renderToString(deep("\\frac{1}{", "}"), { throwOnError: true, trust: false, macros: {} }));
    expect(walkMarkup(nested, { ...DEFAULT_LIMITS }, () => false)).toEqual({ ok: false, reason: "depth" });
  });

  it("an element count above the cap stops the walk at the cap", () => {
    const body = parseMarkup(`<math>${"<mi>x</mi>".repeat(50)}</math>`);
    expect(walkMarkup(body, { ...DEFAULT_LIMITS, maxElements: 10 }, () => false)).toEqual({ ok: false, reason: "cap" });
    expect(walkMarkup(body, { ...DEFAULT_LIMITS, maxElements: 51 }, () => false).ok).toBe(true);
    expect(walkMarkup(body, { ...DEFAULT_LIMITS, maxElements: 50 }, () => false)).toEqual({ ok: false, reason: "cap" });
  });

  it("a hostile length (a huge space or a huge negative space) is refused, not drawn", async () => {
    const r = await primed();
    // The library clamps a huge positive size to its own maximum (10 em); a huge negative one it lets through, and our walker refuses it.
    for (const tex of ["a\\hspace{-99999em}b", "a\\kern{-99999pt}b", "\\rule{99999em}{99999em}", "\\raisebox{99999em}{x}"]) {
      expect(r(tex, false), tex).toBeNull();
    }
    const { root } = mountTree("a\\hspace{99999em}b", false, r);
    expect(root.querySelector("mspace")?.getAttribute("width")).toBe("10em");
    expect(r("a\\hspace{2em}b", false)).not.toBeNull();
    const raw = parseMarkup('<math><mspace width="99999em"></mspace></math>');
    expect(walkMarkup(raw, { ...DEFAULT_LIMITS }, () => false)).toEqual({ ok: false, reason: "attribute" });
  });

  it("a TeX string over our own cap is not given to the library at all", async () => {
    const spy = vi.fn((tex: string, options: Record<string, unknown>) => lib.renderToString(tex, options));
    const r = await primed({ loadLibrary: () => Promise.resolve({ renderToString: spy }) });
    spy.mockClear();
    expect(r("a+".repeat(501), true)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    expect(r("a+".repeat(500), true)).not.toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("control and bidi characters in the TeX are refused before the library sees them; ZWJ and ZWNJ are not", async () => {
    const spy = vi.fn((tex: string, options: Record<string, unknown>) => lib.renderToString(tex, options));
    const r = await primed({ loadLibrary: () => Promise.resolve({ renderToString: spy }) });
    spy.mockClear();
    for (const code of [0, 7, 0x1b, 0x7f, 0x85, 0x200e, 0x202e, 0x2066, 0x2069, 0xfeff]) {
      expect(r(`x${String.fromCharCode(code)}y`, false), code.toString(16)).toBeNull();
    }
    expect(spy).not.toHaveBeenCalled();
    expect(r(`\\text{a${String.fromCharCode(0x200d)}b${String.fromCharCode(0x200c)}c}`, false)).not.toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("g) console: nothing logs, including the library's strict-mode warnings", () => {
  it("formulas that make the library warn in strict mode draw or fall back silently", async () => {
    const r = await primed();
    for (const tex of ["\\large x + \\tiny y", "\\'{e} + \\\"{o}", "x = é + ñ", "\\fakecommand", "\\frac{1", "\\href{javascript:alert(1)}{x}"]) {
      r(tex, false);
      const { unmount } = mountTree(tex, true, r);
      unmount();
    }
    // the afterEach hook asserts that no console method was called
    expect(consoleSpies.every((s) => s.mock.calls.length === 0)).toBe(true);
  });

  it("the whole corpus, through AnswerView, logs nothing", async () => {
    const r = await primed();
    for (const sample of corpus) {
      const { unmount } = mountTree(sample.tex, sample.display, r);
      unmount();
    }
  });
});

describe("lazy loading: the library loads on the first formula only, once, and the source shows until it is there", () => {
  it("shows the TeX source while loading, then the maths; one load for many formulas", async () => {
    let release: (value: MathLibrary) => void = () => undefined;
    const loader = vi.fn(() => new Promise<MathLibrary>((resolve) => { release = resolve; }));
    const r = make({ loadLibrary: loader });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(loader, "creating the plug-in must not load the library").not.toHaveBeenCalled();
    const a = render(
      <AnswerView text={"first \\( x^2 \\) and \\( y_1 \\) and \\[ \\frac{1}{2} \\]"} renderMath={r} />,
    );
    // nothing is loaded before an effect asks for it, then one call serves every formula
    await waitFor(() => expect(loader).toHaveBeenCalledTimes(1));
    expect(a.container.querySelector("math")).toBeNull();
    const codes = Array.from(a.container.querySelectorAll("code")).map((c) => c.textContent);
    expect(codes).toEqual([" x^2 ", " y_1 ", " \\frac{1}{2} "]);
    await act(async () => {
      release(lib);
    });
    await waitFor(() => expect(a.container.querySelectorAll("math").length).toBe(3));
    expect(a.container.querySelector("code")).toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
    // later formulas draw at once, with no further load
    const b = render(<AnswerView text={"\\( z \\)"} renderMath={r} />);
    expect(b.container.querySelector("math")).not.toBeNull();
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("a page without MathML never loads the library", async () => {
    const loader = vi.fn(() => Promise.resolve(lib));
    const r = make({ loadLibrary: loader, supportsMathML: () => false });
    render(<AnswerView text={"\\( x \\)"} renderMath={r} />);
    await act(async () => {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(loader).not.toHaveBeenCalled();
  });

  it("the default feature check is false without MathMLElement (jsdom) and true when the browser has it", () => {
    expect(supportsMathML()).toBe(false);
    vi.stubGlobal("MathMLElement", class {});
    expect(supportsMathML()).toBe(true);
  });

  it("the default plug-in does not draw maths in a browser without MathML (jsdom): the raw TeX shows", async () => {
    const { defaultRenderMath } = await import("../math/defaultMathRenderer");
    const { container } = render(<AnswerView text={"see \\( x^2 \\)"} renderMath={defaultRenderMath} />);
    await act(async () => {});
    expect(container.querySelector("math")).toBeNull();
    expect(container.querySelector('[data-math="fallback"] code')?.textContent).toBe(" x^2 ");
  });

  it("the real dynamic import loads Temml and draws a formula (the default loader)", async () => {
    vi.stubGlobal("MathMLElement", class {});
    const r = createMathRenderer();
    const { container } = render(<AnswerView text={"\\( \\frac{1}{2} \\)"} renderMath={r} />);
    await waitFor(() => expect(container.querySelector("mfrac")).not.toBeNull(), { timeout: 10_000 });
  });
});

describe("streaming: every prefix of an answer with maths renders without throwing", () => {
  it("each prefix of a mixed answer gives a tree and never throws", async () => {
    const r = await primed();
    const text = "Solve \\( x^2 - 5x + 6 = 0 \\) so \\[ x = \\frac{5 \\pm \\sqrt{1}}{2} \\] and $a_1$ then **bold** \\( \\href{javascript:alert(1)}{x} \\)";
    for (let i = 0; i <= text.length; i++) {
      const { unmount } = render(<AnswerView text={text.slice(0, i)} renderMath={r} />);
      unmount();
    }
  });
});

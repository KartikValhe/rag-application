// Shared data and checks for the 6b-8 tests (sources panel and chips). Not a test file (the name has no ".test").
// Special characters are built from code points, never typed.
import type { Citation } from "../api/chatSchemas";

export const ch = (code: number): string => String.fromCharCode(code);

export const citation = (n: number, over: Record<string, unknown> = {}): Citation =>
  ({
    label: `S${n}`,
    document_title: `Document title ${n}`,
    location_kind: "page",
    page_start: n,
    page_end: n,
    heading_path: `Heading ${n} > Part ${n}`,
    snippet: `Snippet text number ${n}.`,
    ...over,
  }) as Citation;

export const citations = (count: number): Citation[] => Array.from({ length: count }, (_, i) => citation(i + 1));

// A hostile document: every field tries to become markup, a link, an image, maths, an attribute or an unseen character.
export const HOSTILE_TITLE = `<img src=x onerror="alert(1)"> **bold title** [t](javascript:alert(1)) ${ch(0x202e)}rtl${ch(0)}`;
export const HOSTILE_SNIPPET = [
  "<script>alert(1)</script>",
  '<a href="https://evil.example/x">click</a>',
  "[link](javascript:alert(2))",
  "![pixel](https://evil.example/p.png)",
  "$$\\frac{1}{2}$$ and \\(x^2\\)",
  "**bold** _em_ `code` # heading",
  "[S1] [S2] [S3]",
  `ctrl${ch(1)}${ch(7)}${ch(0x1b)}${ch(0x7f)}end`,
].join(" ");
export const HOSTILE_HEADING = "<b onclick=1 > [h](javascript:alert(3)) > $x$";

/** The pieces of hostile text that must never appear in any attribute value. */
export const HOSTILE_PIECES = ["javascript", "evil.example", "onerror", "onclick", "alert(", "<img", "<script", "bold title", "pixel", "Heading", "Snippet text", "Document title"];

export const PANEL_ALLOWED_TAGS = new Set(["DIV", "P", "SPAN", "OL", "LI", "BUTTON"]);
export const PANEL_ALLOWED_ATTRS = new Set(["class", "aria-label", "aria-expanded", "aria-controls", "aria-current", "id", "hidden", "tabindex", "type"]);

/**
 * The 6b-5b allowlist assertion, run over a sources panel: only plain tags, no link, image, script, svg or style, no address,
 * style or event attribute, and no attribute value (any attribute, anywhere) that holds one of the pieces of text given.
 * Returns a list of problems (empty when clean), so a test can print them.
 */
export function auditPanel(root: Element, sampleText: readonly string[] = HOSTILE_PIECES): string[] {
  const problems: string[] = [];
  const banned = "a, img, script, svg, style, iframe, object, embed, link, form, input, textarea, video, audio, [href], [src], [srcset], [style], [action]";
  for (const el of root.querySelectorAll(banned)) problems.push(`banned element ${el.tagName}`);
  for (const el of [root, ...Array.from(root.querySelectorAll("*"))]) {
    if (!PANEL_ALLOWED_TAGS.has(el.tagName)) problems.push(`tag ${el.tagName}`);
    for (const attr of Array.from(el.attributes)) {
      if (!PANEL_ALLOWED_ATTRS.has(attr.name)) problems.push(`attribute ${el.tagName}.${attr.name}`);
      if (/^on/i.test(attr.name)) problems.push(`handler ${attr.name}`);
      for (const piece of sampleText) if (attr.value.includes(piece)) problems.push(`attribute value of ${attr.name} holds ${piece}`);
    }
  }
  return problems;
}

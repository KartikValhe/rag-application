import { CITE_WRAP_TIGHT_CLASS } from "./chipPunctuation.ts";

// Every class name the answer renderer uses (step 6b-5b). They are fixed strings: no class is ever built from answer text.
// Tailwind and the theme tokens only (no colours written out, no inline style).
//
// The root can shrink (min-w-0, max-w-full) and wraps long words anywhere, so no answer widens the page. Soft line breaks in a
// text node are real line feeds, so the root keeps them visible (whitespace-pre-wrap). Code blocks do not wrap: they scroll
// sideways inside themselves. The Devanagari typography of 6b-4 reaches all of this through :lang(mr) on the root.

export const CLS = {
  root: "min-w-0 max-w-full space-y-3 whitespace-pre-wrap text-text [overflow-wrap:anywhere]",
  h3: "text-lg font-semibold",
  h4: "text-base font-semibold",
  h5: "text-sm font-semibold",
  ul: "list-disc space-y-1 pl-6",
  ol: "list-decimal space-y-1 pl-6",
  li: "space-y-1",
  blockquote: "space-y-2 border-l-4 border-border pl-3 text-text-muted",
  hr: "border-border-subtle",
  strong: "font-semibold",
  inlineCode: "rounded bg-surface-muted px-1 font-mono text-[0.9em]",
  pre: "max-w-full overflow-x-auto whitespace-pre rounded-md border border-border-subtle bg-surface-muted p-3 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary",
  preCode: "font-mono",
  mathFallbackInline: "rounded border border-dashed border-border-subtle bg-surface-muted px-1 text-text-muted",
  mathFallbackDisplay: "block rounded border border-dashed border-border-subtle bg-surface-muted px-2 py-1 text-text-muted",
  mathFallbackCode: "font-mono text-sm",
  mathPluginInline: "inline-block max-w-full overflow-x-auto align-middle",
  mathPluginDisplay: "block max-w-full overflow-x-auto",
  citeWrap: "inline",
  // A chip before a full stop or a comma (step 6b-12b): no gap on its right.
  citeWrapTight: CITE_WRAP_TIGHT_CLASS,
} as const;

/** Every class token the renderer can emit. A test checks that no element of any render carries a token outside this set. */
export const ANSWER_CLASS_TOKENS: ReadonlySet<string> = new Set(
  Object.values(CLS)
    .flatMap((value) => value.split(/\s+/))
    .filter((token) => token.length > 0),
);

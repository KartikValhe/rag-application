// Library settings and caps of the maths renderer (step 6b-5c). Plain data: no React, no DOM.

/** What we need from the maths library: TeX in, a string of MathML out. Temml's default export has this shape. */
export interface MathLibrary {
  renderToString(tex: string, options: Record<string, unknown>): string;
}

export interface MathLimits {
  /** Longest TeX we hand to the library. The parser already caps inline at 300 and display at 1,000; this is our own second cap. */
  maxTexChars: number;
  /** Longest MathML string we parse. */
  maxMarkupChars: number;
  /** Most elements in the output. */
  maxElements: number;
  /** Deepest nesting in the output. */
  maxDepth: number;
  /** Most characters of text in the whole output. */
  maxTextChars: number;
  /** The time the whole conversion (library, parse and walk) may take, in milliseconds of the injected clock. */
  timeBudgetMs: number;
}

export const DEFAULT_LIMITS: Readonly<MathLimits> = Object.freeze({
  maxTexChars: 1000,
  maxMarkupChars: 100_000,
  maxElements: 2000,
  maxDepth: 64,
  maxTextChars: 5000,
  timeBudgetMs: 150,
});

/** The library's own limits. maxExpand stops a macro bomb after this many expansions (its default is 1,000). */
export const MAX_EXPAND = 200;
/** [largest size in em, largest size in pt]. Our walker also refuses any length above 50 em or 600 pt, and any negative one beyond that. */
export const MAX_SIZE: readonly [number, number] = Object.freeze([10, 100]) as readonly [number, number];

/**
 * The options for one library call. A fresh object every time: the library keeps user macros (\gdef) inside the options object
 * and would carry them into the next formula if we reused it.
 *
 *  displayMode      the display flag of the maths node.
 *  throwOnError     true: a parse error throws, we catch it and never read its text (it quotes the TeX).
 *  trust            false: \href, \url, \includegraphics, \class, \style, \id, \data are refused.
 *  strict           false. Temml's strict mode prints a log line for two commands and cannot be silenced, and a logged
 *                   command is a leak. What strict adds is covered elsewhere: unknown commands always throw, the HTML
 *                   commands are refused by trust: false, and the walker refuses anything unlisted.
 *  annotate         false: no annotation element, so the TeX is not copied into the output.
 *  macros           empty and fresh: no user macros, nothing carried between formulas.
 *  maxExpand        see MAX_EXPAND.
 *  maxSize          see MAX_SIZE.
 *  xml              false: plain MathML, no namespace attribute.
 *  wrap             "none": no automatic line breaking markup.
 *  colorIsTextColor false and leqno false: the defaults, written out so a library change does not move them.
 */
export function libraryOptions(display: boolean): Record<string, unknown> {
  return {
    displayMode: display,
    throwOnError: true,
    trust: false,
    strict: false,
    annotate: false,
    macros: {},
    maxExpand: MAX_EXPAND,
    maxSize: [MAX_SIZE[0], MAX_SIZE[1]],
    xml: false,
    wrap: "none",
    colorIsTextColor: false,
    leqno: false,
  };
}

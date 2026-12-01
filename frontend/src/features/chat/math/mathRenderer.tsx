import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { CLS } from "../render/answerStyles.ts";
import type { RenderMath } from "../render/renderNodes.tsx";
import { buildElement } from "./buildElements.tsx";
import { parseMarkup as defaultParseMarkup } from "./domParse.ts";
import { loadTemml } from "./loadTemml.ts";
import { DEFAULT_LIMITS, libraryOptions, type MathLibrary, type MathLimits } from "./settings.ts";
import { supportsMathML as defaultSupportsMathML } from "./supportsMathML.ts";
import { hasUnsafeCharacter, walkMarkup, type MarkupNode } from "./walk.ts";

// The maths plug-in for AnswerView (step 6b-5c): TeX in, safe React elements out, drawn by the browser's own MathML.
//
// Pipeline for one formula, every step able to fail, every failure the same: return null, and AnswerView shows the raw TeX in its
// code element. The library's error text is never read, nothing is logged, nothing is thrown.
//   1. our own cap on the TeX, and no control or bidi character in it
//   2. the library turns TeX into a string of MathML (trust off, macro and size limits, fresh options)
//   3. the string is parsed into an inert document and walked; only listed elements and attributes become elements
//   4. caps on markup size, element count, depth and text, and a time budget measured with an injected clock
// The string from the library never reaches the page: React elements are built from the walker's data.

export interface MathRendererOptions {
  /** Loads the library. Default: a dynamic import of Temml (see loadTemml.ts). */
  loadLibrary?: () => Promise<MathLibrary>;
  /** Parses a string of MathML into an inert document body. Default: the browser parser (see domParse.ts). */
  parseMarkup?: (markup: string) => MarkupNode | null;
  /** True when the browser draws MathML. Checked once, on the first formula. Default: see supportsMathML.ts. */
  supportsMathML?: () => boolean;
  /** A clock in milliseconds. Default: performance.now. It is only read, never waited on. */
  now?: () => number;
  /** Lower caps for tests. */
  limits?: Partial<MathLimits>;
}

const CACHE_SIZE = 256;

function defaultNow(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/** What shows while the library is still loading, and when it cannot be loaded: the same code element as the fallback. */
function SourceOnly({ tex }: { tex: string }): ReactElement {
  return <code className={CLS.mathFallbackCode}>{tex}</code>;
}

interface PendingProps {
  tex: string;
  display: boolean;
  ensure: () => Promise<boolean>;
  convert: (tex: string, display: boolean) => ReactElement | null;
}
interface Settled {
  key: string;
  node: ReactElement | null;
}

/** Shown on the first formula only: the TeX source, then the formula once the library has arrived. */
function PendingMath({ tex, display, ensure, convert }: PendingProps): ReactElement {
  const key = `${display ? "d" : "i"}:${tex}`;
  const [settled, setSettled] = useState<Settled | null>(null);
  useEffect(() => {
    let live = true;
    void ensure().then((ok) => {
      if (live) setSettled({ key, node: ok ? convert(tex, display) : null });
    });
    return () => {
      live = false;
    };
  }, [key, tex, display, ensure, convert]);
  if (settled !== null && settled.key === key && settled.node !== null) return settled.node;
  return <SourceOnly tex={tex} />;
}

/** The plug-in function, plus a clear() that forgets every formula it has drawn (step 6b-7, B135: called when the session ends). */
export type MathRenderer = RenderMath & { clear(): void };

export function createMathRenderer(options: MathRendererOptions = {}): MathRenderer {
  const load = options.loadLibrary ?? loadTemml;
  const parse = options.parseMarkup ?? defaultParseMarkup;
  const check = options.supportsMathML ?? defaultSupportsMathML;
  const now = options.now ?? defaultNow;
  const limits: MathLimits = { ...DEFAULT_LIMITS, ...options.limits };

  let supported: boolean | null = null;
  let library: MathLibrary | null = null;
  let loading: Promise<boolean> | null = null;
  const cache = new Map<string, ReactElement | null>();

  function isSupported(): boolean {
    if (supported === null) {
      try {
        supported = check() === true;
      } catch {
        supported = false;
      }
    }
    return supported;
  }

  /** Loads the library once. Resolves true when it is ready and false when it could not be loaded; never rejects. A failed load is tried again by the next formula. */
  function ensure(): Promise<boolean> {
    if (library !== null) return Promise.resolve(true);
    if (loading === null) {
      loading = (async () => {
        try {
          const lib = await load();
          if (lib === null || typeof lib !== "object" || typeof lib.renderToString !== "function") return false;
          library = lib;
          return true;
        } catch {
          return false;
        } finally {
          loading = null;
        }
      })();
    }
    return loading;
  }

  /** TeX to a React element, or null. Never throws, never logs. The cache holds results that do not depend on the clock. */
  function convert(tex: string, display: boolean): ReactElement | null {
    const lib = library;
    if (lib === null) return null;
    const key = `${display ? "d" : "i"}:${tex}`;
    if (cache.has(key)) return cache.get(key) ?? null;
    let timedOut = false;
    let result: ReactElement | null = null;
    try {
      const start = now();
      const overBudget = (): boolean => {
        const over = now() - start > limits.timeBudgetMs;
        if (over) timedOut = true;
        return over;
      };
      const markup = lib.renderToString(tex, libraryOptions(display));
      if (typeof markup === "string" && markup.length > 0 && markup.length <= limits.maxMarkupChars && !overBudget()) {
        const body = parse(markup);
        if (body !== null && !overBudget()) {
          const walked = walkMarkup(body, limits, overBudget);
          if (walked.ok && !overBudget()) result = buildElement(walked.root, 0);
        }
      }
    } catch {
      result = null;
    }
    if (!timedOut) {
      if (cache.size >= CACHE_SIZE) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
      cache.set(key, result);
    }
    return result;
  }

  function renderMath(tex: string, display: boolean): ReactNode {
    try {
      if (typeof tex !== "string" || tex.trim() === "" || tex.length > limits.maxTexChars || hasUnsafeCharacter(tex)) return null;
      if (!isSupported()) return null;
      if (library !== null) return convert(tex, display === true);
      return <PendingMath tex={tex} display={display === true} ensure={ensure} convert={convert} />;
    } catch {
      return null;
    }
  }

  /** Forget the drawn formulas (the TeX text is in the cache keys). The loaded library is code, not data, so it stays. */
  function clear(): void {
    // One entry at a time: the chat source guard bans the storage method name on any object, so a Map is not cleared by that name.
    for (const key of [...cache.keys()]) cache.delete(key);
  }

  return Object.assign(renderMath, { clear });
}

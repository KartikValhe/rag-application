import type { MarkupNode } from "./walk.ts";

// The one place that parses the library's MathML string (step 6b-5c). DOMParser makes an inert document: scripts do not run, nothing
// loads, nothing is attached to the page. We read the result once, through the walker, and never serialise it again. The string is
// never put into the page. A source guard allows DOMParser in this file only.

/** Returns the body of the parsed document, or null when there is no DOMParser or parsing fails. Never throws. */
export function parseMarkup(markup: string): MarkupNode | null {
  try {
    if (typeof DOMParser === "undefined") return null;
    const doc = new DOMParser().parseFromString(markup, "text/html");
    return doc.body ?? null;
  } catch {
    return null;
  }
}

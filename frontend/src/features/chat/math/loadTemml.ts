import type { MathLibrary } from "./settings.ts";
// The stylesheet is small (under 1 kB gzip). It is imported here, so it loads with the page that uses maths; the library itself is the lazy part.
import "./math.css";

// The one place that loads the maths library (step 6b-5c). A dynamic import keeps Temml (about 59 kB gzip) out of the chat page
// until the first formula appears; the bundler turns it into its own file. This is the single deliberate exception to the ban on
// dynamic import in features/chat: one named file, one fixed module name. A source guard fails for any other file or name.

export const TEMML_SPECIFIER = "temml";

/** Loads Temml and returns its default export. Rejects when the file cannot be fetched or has the wrong shape; the caller falls back. */
export async function loadTemml(): Promise<MathLibrary> {
  const mod: { default?: unknown } = await import("temml");
  const lib = (mod.default ?? mod) as Partial<MathLibrary>;
  if (typeof lib.renderToString !== "function") throw new Error("math library has the wrong shape");
  return lib as MathLibrary;
}

// The allowlists of the maths renderer (step 6b-5c). Plain data and two tiny checkers: no React, no DOM.
//
// The library (Temml) returns a string of MathML. We parse it into an inert document, walk it, and build React elements only for
// what is written in this file. Everything else makes the whole formula fail, and the answer then shows the raw TeX source.
//
// Nothing here is computed from data. The lists are reviewed literals; a test holds a second copy and fails when they differ.
//
// Always refused, whatever a list says: style and class values we did not write down, href, xlink:href, src, any attribute whose
// name starts with "on", any namespaced attribute, annotation and annotation-xml elements, and any element not on the list.

export const MATHML_NS = "http://www.w3.org/1998/Math/MathML";

/** Element names we may build. Reviewed from what Temml really emits for the ordinary sample set (23 names). */
export const MATH_ELEMENTS: readonly string[] = Object.freeze([
  "math", "mrow", "mi", "mn", "mo", "mtext", "mspace", "mfrac", "msqrt", "mroot", "msup", "msub", "msubsup", "mover", "munder",
  "munderover", "mtable", "mtr", "mtd", "mstyle", "menclose", "mpadded", "mphantom",
]);

/** The only elements that may hold text. Every other element holds elements only. */
export const TOKEN_ELEMENTS: readonly string[] = Object.freeze(["mi", "mn", "mo", "mtext"]);

/** Attribute names (besides the class and style that code maps) that may appear, per element. */
export const ELEMENT_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  math: Object.freeze(["display"]),
  mrow: Object.freeze(["scriptlevel"]),
  mi: Object.freeze(["mathvariant", "scriptlevel"]),
  mn: Object.freeze(["scriptlevel"]),
  mo: Object.freeze(["form", "fence", "stretchy", "separator", "movablelimits", "symmetric", "lspace", "rspace", "minsize", "maxsize", "mathvariant", "scriptlevel"]),
  mtext: Object.freeze(["mathvariant"]),
  mspace: Object.freeze(["width", "height", "depth"]),
  mfrac: Object.freeze(["linethickness", "scriptlevel"]),
  msqrt: Object.freeze([]),
  mroot: Object.freeze([]),
  msup: Object.freeze(["scriptlevel"]),
  msub: Object.freeze(["scriptlevel"]),
  msubsup: Object.freeze(["scriptlevel"]),
  mover: Object.freeze(["accent", "scriptlevel"]),
  munder: Object.freeze(["accentunder", "scriptlevel"]),
  munderover: Object.freeze(["accent", "accentunder", "scriptlevel"]),
  mtable: Object.freeze(["displaystyle"]),
  mtr: Object.freeze([]),
  mtd: Object.freeze([]),
  mstyle: Object.freeze(["displaystyle", "scriptlevel"]),
  menclose: Object.freeze(["notation"]),
  mpadded: Object.freeze(["lspace", "width", "height", "depth", "voffset"]),
  mphantom: Object.freeze([]),
});

/** Every attribute name the renderer can ever pass on (the union of the lists above). The rendering code writes out exactly these. */
export const MATH_ATTRIBUTE_NAMES: readonly string[] = Object.freeze([
  "display", "displaystyle", "scriptlevel", "mathvariant", "form", "fence", "stretchy", "separator", "movablelimits", "symmetric", "accent",
  "accentunder", "lspace", "rspace", "width", "height", "depth", "voffset", "minsize", "maxsize", "linethickness", "notation",
]);

export const MATHVARIANTS: readonly string[] = Object.freeze([
  "normal", "bold", "italic", "bold-italic", "double-struck", "script", "bold-script", "fraktur", "bold-fraktur", "sans-serif",
  "bold-sans-serif", "sans-serif-italic", "sans-serif-bold-italic", "monospace",
]);

const BOOLEANS = ["true", "false"];
const ENUMS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  display: ["block", "inline"],
  displaystyle: BOOLEANS,
  mathvariant: MATHVARIANTS,
  form: ["prefix", "infix", "postfix"],
  fence: BOOLEANS,
  stretchy: BOOLEANS,
  separator: BOOLEANS,
  movablelimits: BOOLEANS,
  symmetric: BOOLEANS,
  accent: BOOLEANS,
  accentunder: BOOLEANS,
  notation: ["top", "bottom"],
});
const LEVEL_ATTRIBUTES = ["scriptlevel"];
const LENGTH_ATTRIBUTES = ["lspace", "rspace", "width", "height", "depth", "voffset", "minsize", "maxsize", "linethickness"];

/** A length may be at most this long, in em or ex and in pt or px. A hostile size (99999em) is refused, not clamped. */
export const MAX_LENGTH_EM = 50;
export const MAX_LENGTH_PT = 600;
const LENGTH_RE = /^(-?\d{1,4}(?:\.\d{1,6})?)(em|ex|pt|px)?$/;

/** True when the value is a safe length: a number with em, ex, pt or px (or a plain 0), small enough. */
export function isSafeLength(value: string): boolean {
  const m = LENGTH_RE.exec(value);
  if (!m) return false;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return false;
  const unit = m[2];
  if (unit === undefined) return n === 0;
  return Math.abs(n) <= (unit === "em" || unit === "ex" ? MAX_LENGTH_EM : MAX_LENGTH_PT);
}

/** True when the attribute may appear on that element and its value is one of the allowed shapes. */
export function isAllowedAttribute(tag: string, name: string, value: string): boolean {
  const names = Object.prototype.hasOwnProperty.call(ELEMENT_ATTRIBUTES, tag) ? ELEMENT_ATTRIBUTES[tag] : undefined;
  if (!names || !names.includes(name)) return false;
  if (LEVEL_ATTRIBUTES.includes(name)) return /^[0-3]$/.test(value);
  if (LENGTH_ATTRIBUTES.includes(name)) return isSafeLength(value);
  const allowed = Object.prototype.hasOwnProperty.call(ENUMS, name) ? ENUMS[name] : undefined;
  return allowed !== undefined && allowed.includes(value);
}

// ---- class and style: mapped by code, never copied -----------------------------------------------------------------------------
//
// Temml writes class names and a few inline style declarations that its own stylesheet (which we do not ship) turns into layout. We
// do not pass any of them on. A value that is in the tables below becomes a fixed class that WE wrote (the cm-* names, defined in
// math.css). A value that is not in the tables makes the formula fail. An entry with an empty class means "known, nothing to draw".

export const ROOT_CLASS = "cm-root";

/** Temml class name to our class (empty: known, dropped on purpose). Visual loss is only where the right-hand side is empty. */
export const CLASS_ENTRIES: ReadonlyArray<readonly [string, string]> = Object.freeze([
  ["tml-display", ""], // display maths is drawn by display="block" and the wrapper; nothing is lost
  ["tml-prime", ""], // Temml draws the prime in its own font; we use the math font (a prime may sit a little differently)
  ["tml-sml-pad", "cm-pad-1"],
  ["tml-med-pad", "cm-pad-2"],
  ["tml-lrg-pad", "cm-pad-3"],
  ["tml-vec", "cm-vec"],
  ["tml-left", "cm-left"],
  ["tml-right", "cm-right"],
  ["tml-jot", "cm-jot"],
  ["tml-small", "cm-small"],
  ["tml-overline", "cm-overline"],
  ["tml-underline", "cm-underline"],
  ["tml-hat-1", "cm-hat-1"],
  ["tml-hat-2", "cm-hat-2"],
  ["tml-hat-3", "cm-hat-3"],
  ["tml-hat-4", "cm-hat-4"],
  ["tml-tilde-2", "cm-tilde-2"],
  ["tml-tilde-3", "cm-tilde-3"],
  ["tml-tilde-4", "cm-tilde-4"],
  ["wbk-acc", "cm-wbk-acc"],
  ["wbk-sml", "cm-wbk-sml"],
  ["wbk-sml-acc", "cm-wbk-sml-acc"],
  ["wbk-sml-vec", "cm-wbk-sml-vec"],
  ["wbk-med", "cm-wbk-med"],
  ["wbk-med-acc", "cm-wbk-med-acc"],
  ["wbk-med-vec", "cm-wbk-med-vec"],
  ["wbk-lrg", "cm-wbk-lrg"],
  ["wbk-lrg-acc", "cm-wbk-lrg-acc"],
  ["wbk-lrg-vec", "cm-wbk-lrg-vec"],
  ["chr-sml", "cm-chr-sml"],
  ["chr-sml-vec", "cm-chr-sml-vec"],
  ["chr-med", "cm-chr-med"],
  ["chr-med-vec", "cm-chr-med-vec"],
  ["chr-lrg", "cm-chr-lrg"],
  ["chr-lrg-vec", "cm-chr-lrg-vec"],
]);

/** The padding classes a table cell can get (the padding-left and padding-right declarations are bucketed into these). */
export const PADDING_BUCKETS: readonly string[] = Object.freeze(["0", "h", "1", "2"]);
export const DEPTH_CLASSES: readonly string[] = Object.freeze(["cm-d0", "cm-d1", "cm-d2", "cm-d3"]);

/** Every class token the renderer can put on a MathML element. A test holds a reviewed copy. */
export const MATH_CLASS_TOKENS: ReadonlySet<string> = new Set([
  ROOT_CLASS,
  ...CLASS_ENTRIES.map(([, ours]) => ours).filter((c) => c.length > 0),
  ...DEPTH_CLASSES,
  ...PADDING_BUCKETS.flatMap((b) => [`cm-pl-${b}`, `cm-pr-${b}`]),
]);

const CLASS_MAP: ReadonlyMap<string, string> = new Map(CLASS_ENTRIES);
const PT_PER_EM = 11.9552; // Temml's own conversion: 5.9776pt is half an em

/**
 * Maps the class attribute of a library element to our class tokens, or null when any token is not in the table.
 * Tokens come from the table only; the input is only ever used as a lookup key.
 */
export function mapClassAttribute(value: string): string[] | null {
  const out: string[] = [];
  for (const token of value.split(/\s+/)) {
    if (token === "") continue;
    const ours = CLASS_MAP.get(token);
    if (ours === undefined) return null;
    if (ours !== "") out.push(ours);
  }
  return out;
}

function paddingBucket(value: string): string | null {
  const m = /^(\d{1,3}(?:\.\d{1,4})?)(em|pt)$/.exec(value);
  if (!m) return null;
  const em = m[2] === "em" ? Number(m[1]) : Number(m[1]) / PT_PER_EM;
  if (em === 0) return "0";
  if (em <= 0.75) return "h";
  if (em <= 1.5) return "1";
  if (em <= 2.5) return "2";
  return null;
}

/**
 * Maps the inline style of a library element to our class tokens, or null when it holds anything we did not list.
 * Listed: display:block math (on math only), math-depth:0..3, padding-left and padding-right (on mtd only, bucketed).
 */
export function mapStyleAttribute(tag: string, value: string): string[] | null {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of value.split(";")) {
    const decl = part.trim();
    if (decl === "") continue;
    const colon = decl.indexOf(":");
    if (colon < 1) return null;
    const prop = decl.slice(0, colon).trim();
    const val = decl.slice(colon + 1).trim();
    if (seen.has(prop)) return null;
    seen.add(prop);
    if (prop === "display") {
      if (tag !== "math" || val !== "block math") return null;
    } else if (prop === "math-depth") {
      if (!/^[0-3]$/.test(val)) return null;
      out.push(`cm-d${val}`);
    } else if (prop === "padding-left" || prop === "padding-right") {
      if (tag !== "mtd") return null;
      const bucket = paddingBucket(val);
      if (bucket === null) return null;
      out.push(prop === "padding-left" ? `cm-pl-${bucket}` : `cm-pr-${bucket}`);
    } else {
      return null;
    }
  }
  return out;
}

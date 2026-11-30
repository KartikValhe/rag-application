// The MathML allowlist walker (step 6b-5c). Pure: no React, no DOM calls, no library. It reads an inert, already parsed document
// through a tiny read-only interface and returns plain data, or a reason (our own word, never text from the markup).
//
// Rules, in order, for every node:
//  - an element must be in the MathML namespace and on the element list; depth, element count and time are capped;
//  - an attribute must be on the list for that element with a safe value; class and style are only ever mapped through the tables
//    in allowlist.ts (our own class names come out); a namespaced attribute, an "on" attribute or any other name fails the formula;
//  - text is only allowed inside mi, mn, mo and mtext, and never with a control or bidi character;
//  - a comment, a processing instruction or any other node type fails the formula.
// One refused thing fails the whole formula: the caller then shows the raw TeX. Nothing is repaired and nothing is dropped quietly.

import {
  ELEMENT_ATTRIBUTES,
  MATHML_NS,
  MATH_ELEMENTS,
  ROOT_CLASS,
  TOKEN_ELEMENTS,
  isAllowedAttribute,
  mapClassAttribute,
  mapStyleAttribute,
} from "./allowlist.ts";
import type { MathLimits } from "./settings.ts";

/** The parts of a DOM node the walker reads. A jsdom or browser node fits; so does a hand-made object in a test. */
export interface MarkupAttr {
  name: string;
  value: string;
  namespaceURI?: string | null;
  prefix?: string | null;
}
export interface MarkupNode {
  nodeType: number;
  localName?: string | null;
  namespaceURI?: string | null;
  attributes?: ArrayLike<MarkupAttr> | null;
  childNodes?: ArrayLike<MarkupNode> | null;
  nodeValue?: string | null;
}

/** What the walker returns: plain data only. The attributes are [name, value] pairs from the lists in allowlist.ts. */
export interface MathNode {
  tag: string;
  className: string;
  attrs: ReadonlyArray<readonly [string, string]>;
  children: Array<MathNode | string>;
}

export type WalkFailure = "shape" | "element" | "namespace" | "attribute" | "node" | "text" | "depth" | "cap" | "budget";
export type WalkResult = { ok: true; root: MathNode; elements: number } | { ok: false; reason: WalkFailure };

const ELEMENT = 1;
const TEXT = 3;
/** How often (in elements) the clock is read. */
const CLOCK_EVERY = 32;

/** True for a control character (not tab, line feed or carriage return) or a bidi control. Used on TeX and on output text. */
export function hasUnsafeCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 32 && c !== 9 && c !== 10 && c !== 13) return true;
    if (c >= 127 && c <= 159) return true;
    if (c === 0x061c || c === 0x200e || c === 0x200f || c === 0x2028 || c === 0x2029 || c === 0xfeff) return true;
    if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return true;
  }
  return false;
}

class Refuse {
  readonly reason: WalkFailure;
  constructor(reason: WalkFailure) {
    this.reason = reason;
  }
}

interface State {
  limits: MathLimits;
  overBudget: () => boolean;
  elements: number;
  textChars: number;
}

const elementSet: ReadonlySet<string> = new Set(MATH_ELEMENTS);
const tokenSet: ReadonlySet<string> = new Set(TOKEN_ELEMENTS);

function list<T>(value: ArrayLike<T> | null | undefined): T[] {
  return value ? Array.from(value) : [];
}

function walkElement(node: MarkupNode, depth: number, state: State): MathNode {
  if (depth > state.limits.maxDepth) throw new Refuse("depth");
  state.elements += 1;
  if (state.elements > state.limits.maxElements) throw new Refuse("cap");
  if (state.elements % CLOCK_EVERY === 0 && state.overBudget()) throw new Refuse("budget");
  if (node.namespaceURI !== MATHML_NS) throw new Refuse("namespace");
  const tag = typeof node.localName === "string" ? node.localName : "";
  if (!elementSet.has(tag) || !Object.prototype.hasOwnProperty.call(ELEMENT_ATTRIBUTES, tag)) throw new Refuse("element");

  const classes: string[] = tag === "math" && depth === 0 ? [ROOT_CLASS] : [];
  const attrs: Array<readonly [string, string]> = [];
  const seen = new Set<string>();
  for (const attr of list(node.attributes)) {
    const name = attr.name;
    if (typeof name !== "string" || typeof attr.value !== "string") throw new Refuse("attribute");
    if ((attr.namespaceURI !== undefined && attr.namespaceURI !== null && attr.namespaceURI !== "") || (attr.prefix !== undefined && attr.prefix !== null && attr.prefix !== "") || name.includes(":")) {
      throw new Refuse("attribute");
    }
    if (seen.has(name)) throw new Refuse("attribute");
    seen.add(name);
    if (name === "class") {
      const mapped = mapClassAttribute(attr.value);
      if (mapped === null) throw new Refuse("attribute");
      classes.push(...mapped);
    } else if (name === "style") {
      const mapped = mapStyleAttribute(tag, attr.value);
      if (mapped === null) throw new Refuse("attribute");
      classes.push(...mapped);
    } else if (isAllowedAttribute(tag, name, attr.value)) {
      attrs.push([name, attr.value]);
    } else {
      throw new Refuse("attribute");
    }
  }

  const isToken = tokenSet.has(tag);
  const children: Array<MathNode | string> = [];
  for (const child of list(node.childNodes)) {
    if (child.nodeType === ELEMENT) {
      if (isToken) throw new Refuse("element");
      children.push(walkElement(child, depth + 1, state));
    } else if (child.nodeType === TEXT) {
      const text = typeof child.nodeValue === "string" ? child.nodeValue : "";
      if (!isToken) {
        if (text.trim() === "") continue;
        throw new Refuse("text");
      }
      state.textChars += text.length;
      if (state.textChars > state.limits.maxTextChars || hasUnsafeCharacter(text)) throw new Refuse("text");
      if (text !== "") children.push(text);
    } else {
      throw new Refuse("node");
    }
  }
  return { tag, className: [...new Set(classes)].join(" "), attrs, children };
}

/**
 * Walks the parsed container (the body of the parsed document). It must hold exactly one element: the math element.
 * Never throws: every refusal becomes { ok: false, reason }.
 */
export function walkMarkup(container: MarkupNode | null | undefined, limits: MathLimits, overBudget: () => boolean): WalkResult {
  try {
    if (!container) return { ok: false, reason: "shape" };
    const state: State = { limits, overBudget, elements: 0, textChars: 0 };
    const kids = list(container.childNodes);
    const elements = kids.filter((k) => k.nodeType === ELEMENT);
    const others = kids.filter((k) => k.nodeType !== ELEMENT && !(k.nodeType === TEXT && (k.nodeValue ?? "").trim() === ""));
    if (elements.length !== 1 || others.length > 0 || elements[0].localName !== "math") return { ok: false, reason: "shape" };
    const root = walkElement(elements[0], 0, state);
    return { ok: true, root, elements: state.elements };
  } catch (error) {
    if (error instanceof Refuse) return { ok: false, reason: error.reason };
    return { ok: false, reason: "shape" };
  }
}

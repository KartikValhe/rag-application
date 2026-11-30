// The tree that the answer parser produces (step 6b-5a). Pure data: no React, no DOM.
//
// The union is closed. A node holds only its fixed fields: type, text where it holds text, children where it has
// children, and small bounded values (heading level 1 to 3, list ordered flag and start, code block open flag, math
// display flag, cite number 1 to 99). No field can hold a URL, a style, a class, an id or a key/value map, so the
// renderer cannot be handed an attribute by the model. assertAstShape is the one validator that says so.

export const MAX_INPUT_CHARS = 20_000;
export const MAX_NODES = 5_000;
export const MAX_TREE_DEPTH = 8;
export const INLINE_MATH_MAX = 300;
export const DISPLAY_MATH_MAX = 1_000;
export const LIST_DEPTH_MAX = 3;
export const QUOTE_DEPTH_MAX = 2;
export const HEADING_LEVEL_MAX = 3;
export const LIST_START_MAX = 9_999;
export const CITE_MAX = 99;
/** A link or image target longer than this is not treated as a link (it stays literal text). */
export const LINK_TARGET_MAX = 2_048;

export interface TextNode {
  type: "text";
  text: string;
}
export interface InlineCodeNode {
  type: "code";
  text: string;
}
/** Raw TeX source between the delimiters. The parser never converts it. */
export interface MathNode {
  type: "math";
  text: string;
  display: boolean;
}
export interface CiteNode {
  type: "cite";
  n: number;
}
export interface BreakNode {
  type: "br";
}
export interface StrongNode {
  type: "strong";
  children: InlineNode[];
}
export interface EmNode {
  type: "em";
  children: InlineNode[];
}
export type InlineNode = TextNode | InlineCodeNode | MathNode | CiteNode | BreakNode | StrongNode | EmNode;

export interface ParagraphNode {
  type: "paragraph";
  children: InlineNode[];
}
export interface HeadingNode {
  type: "heading";
  level: 1 | 2 | 3;
  children: InlineNode[];
}
export interface CodeBlockNode {
  type: "codeBlock";
  text: string;
  /** True while the closing fence has not arrived (a streaming answer). */
  open: boolean;
}
export interface ListNode {
  type: "list";
  ordered: boolean;
  start: number;
  children: ListItemNode[];
}
export interface ListItemNode {
  type: "listItem";
  children: BlockNode[];
}
export interface BlockquoteNode {
  type: "blockquote";
  children: BlockNode[];
}
export interface DividerNode {
  type: "divider";
}
export type BlockNode = ParagraphNode | HeadingNode | CodeBlockNode | ListNode | BlockquoteNode | DividerNode;

export interface AstRoot {
  type: "root";
  children: BlockNode[];
}

export type AstNode = AstRoot | BlockNode | ListItemNode | InlineNode;

// Characters the parser removes before anything else: C0 controls except tab, line feed and carriage return, DEL, C1
// controls, and the bidi embedding, override and isolate controls. The validator rejects them in any string.
export const STRIPPED_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;

type ChildKind = "block" | "inline" | "item" | null;

interface NodeSpec {
  keys: readonly string[];
  children: ChildKind;
}

const SPECS: Record<string, NodeSpec> = {
  root: { keys: ["type", "children"], children: "block" },
  paragraph: { keys: ["type", "children"], children: "inline" },
  heading: { keys: ["type", "level", "children"], children: "inline" },
  codeBlock: { keys: ["type", "text", "open"], children: null },
  list: { keys: ["type", "ordered", "start", "children"], children: "item" },
  listItem: { keys: ["type", "children"], children: "block" },
  blockquote: { keys: ["type", "children"], children: "block" },
  divider: { keys: ["type"], children: null },
  text: { keys: ["type", "text"], children: null },
  code: { keys: ["type", "text"], children: null },
  math: { keys: ["type", "text", "display"], children: null },
  cite: { keys: ["type", "n"], children: null },
  br: { keys: ["type"], children: null },
  strong: { keys: ["type", "children"], children: "inline" },
  em: { keys: ["type", "children"], children: "inline" },
};

const BLOCK_TYPES = new Set(["paragraph", "heading", "codeBlock", "list", "blockquote", "divider"]);
const INLINE_TYPES = new Set(["text", "code", "math", "cite", "br", "strong", "em"]);

function allowedAs(kind: ChildKind, type: string): boolean {
  if (kind === "block") return BLOCK_TYPES.has(type);
  if (kind === "inline") return INLINE_TYPES.has(type);
  if (kind === "item") return type === "listItem";
  return false;
}

/** Thrown by assertAstShape. The message holds a path and a reason, never any text from the tree. */
export class AstShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AstShapeError";
  }
}

function fail(path: string, reason: string): never {
  throw new AstShapeError(`${reason} at ${path}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function checkString(value: unknown, path: string, nonEmpty: boolean): string {
  if (typeof value !== "string") return fail(path, "not a string");
  if (nonEmpty && value.length === 0) return fail(path, "empty text");
  if (STRIPPED_CHARS.test(value)) return fail(path, "control or bidi character in text");
  return value;
}

function checkInt(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) return fail(path, "number out of range");
  return value;
}

function checkBool(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") return fail(path, "not a boolean");
  return value;
}

interface Pending {
  node: unknown;
  path: string;
  parentDepth: number;
  expect: ChildKind | "root";
}

/**
 * Fails (throws AstShapeError) on any unknown node type, unknown or missing key, wrong field type, out-of-range number,
 * a node of the wrong kind for its parent, a control character in a string, more than MAX_NODES nodes, or more than
 * MAX_TREE_DEPTH nested container nodes (blockquote, list, listItem, paragraph, heading, strong, em).
 */
export function assertAstShape(tree: unknown): asserts tree is AstRoot {
  const stack: Pending[] = [{ node: tree, path: "root", parentDepth: 0, expect: "root" }];
  let count = 0;
  while (stack.length > 0) {
    const item = stack.pop() as Pending;
    const { node, path } = item;
    count++;
    if (count > MAX_NODES + 1) fail(path, "too many nodes");
    if (!isPlainObject(node)) return fail(path, "not a plain object");
    const type = node.type;
    if (typeof type !== "string" || !Object.prototype.hasOwnProperty.call(SPECS, type)) return fail(path, "unknown node type");
    if (item.expect === "root") {
      if (type !== "root") return fail(path, "the top node must be a root");
    } else if (!allowedAs(item.expect, type)) {
      return fail(path, `node type not allowed here (${type})`);
    }
    const spec = SPECS[type];
    const keys = Reflect.ownKeys(node);
    if (keys.length !== spec.keys.length) return fail(path, "unknown or missing key");
    for (const key of keys) {
      if (typeof key !== "string" || !spec.keys.includes(key)) return fail(path, "unknown or missing key");
      const desc = Object.getOwnPropertyDescriptor(node, key);
      if (!desc || !("value" in desc)) return fail(path, "accessor property");
    }

    switch (type) {
      case "text":
      case "code":
        checkString(node.text, `${path}.text`, true);
        break;
      case "codeBlock":
        checkString(node.text, `${path}.text`, false);
        checkBool(node.open, `${path}.open`);
        break;
      case "math": {
        const text = checkString(node.text, `${path}.text`, true);
        const display = checkBool(node.display, `${path}.display`);
        if (text.length > (display ? DISPLAY_MATH_MAX : INLINE_MATH_MAX)) fail(path, "math source over the cap");
        if (!/\S/.test(text)) fail(path, "math source is blank");
        break;
      }
      case "cite":
        checkInt(node.n, `${path}.n`, 1, CITE_MAX);
        break;
      case "heading":
        checkInt(node.level, `${path}.level`, 1, HEADING_LEVEL_MAX);
        break;
      case "list":
        checkBool(node.ordered, `${path}.ordered`);
        checkInt(node.start, `${path}.start`, 0, LIST_START_MAX);
        break;
      default:
        break;
    }

    if (spec.children !== null) {
      const children = node.children;
      if (!Array.isArray(children)) return fail(path, "children is not an array");
      if (type === "list" && children.length === 0) return fail(path, "a list needs at least one item");
      const depth = type === "root" ? 0 : item.parentDepth + 1;
      if (depth > MAX_TREE_DEPTH) return fail(path, "tree too deep");
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push({ node: children[i], path: `${path}.${type}[${i}]`, parentDepth: depth, expect: spec.children });
      }
    }
  }
}

/** Number of nodes below the root. */
export function countNodes(root: AstRoot): number {
  let n = 0;
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as { children?: unknown[] };
    if (Array.isArray(node.children)) {
      n += node.children.length;
      for (const c of node.children) stack.push(c);
    }
  }
  return n;
}

/** Longest chain of nested container nodes (root not counted). */
export function treeDepth(root: AstRoot): number {
  let max = 0;
  const stack: Array<{ node: { children?: unknown[] }; depth: number }> = [{ node: root, depth: 0 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop() as { node: { children?: unknown[] }; depth: number };
    if (Array.isArray(node.children)) {
      if (depth > max) max = depth;
      for (const c of node.children) stack.push({ node: c as { children?: unknown[] }, depth: depth + 1 });
    }
  }
  return max;
}

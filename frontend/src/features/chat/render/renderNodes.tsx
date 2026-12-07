import { Component, type ReactNode } from "react";
import type { BlockNode, InlineNode, ListItemNode } from "../markdown/ast.ts";
import { CLS } from "./answerStyles.ts";
import { chipEndsTight } from "./chipPunctuation.ts";

// The renderers of the answer tree (step 6b-5b): two switches, one for blocks and one for inline nodes.
//
// Rules this file keeps:
//  - Every string of the tree is a React text child. Nothing here builds HTML, reads an address or computes an attribute from text.
//  - The attributes are: class (fixed strings from answerStyles.ts), lang (on the root, in AnswerView), start (a number, ordered
//    lists), tabIndex 0, role="group" (a constant) and aria-label (code blocks, a label from the label table), and data-math (a fixed word, maths wrappers).
//  - Both switches end in unreachable(node): a new node type in ast.ts does not compile until it is handled here. At run time an
//    unknown type (it cannot come from the parser) renders nothing and never throws.

export type RenderMath = (tex: string, display: boolean) => ReactNode;
export type RenderCite = (n: number) => ReactNode;

/** What every node needs: the two optional plug-ins and the accessible name of a code block. */
export interface RenderContext {
  renderMath?: RenderMath;
  renderCite?: RenderCite;
  codeLabel: string;
}

function unreachable(_node: never): null {
  return null;
}

function isNode(value: unknown): value is { type: unknown } {
  return typeof value === "object" && value !== null && "type" in value;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function items<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/** True for what a plug-in returns when it has nothing to show: it then gets the plain fallback. */
function isEmpty(node: ReactNode): boolean {
  return node === null || node === undefined || node === false || node === true || node === "";
}

/**
 * Shows the fallback when the plug-in result throws while React draws it. It never logs and never rethrows, and it does not read
 * the error (an error text can quote the TeX). It starts again when resetKey changes, so a stream goes on after a bad prefix.
 */
interface SlotProps {
  resetKey: string;
  fallback: ReactNode;
  children: ReactNode;
}
interface SlotState {
  failed: boolean;
  key: string;
}
class PluginSlot extends Component<SlotProps, SlotState> {
  state: SlotState = { failed: false, key: this.props.resetKey };

  static getDerivedStateFromError(): Partial<SlotState> {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: SlotProps, state: SlotState): Partial<SlotState> | null {
    return props.resetKey === state.key ? null : { failed: false, key: props.resetKey };
  }

  render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function MathView({ tex, display, ctx }: { tex: string; display: boolean; ctx: RenderContext }): ReactNode {
  const fallback = (
    <span data-math="fallback" className={display ? CLS.mathFallbackDisplay : CLS.mathFallbackInline}>
      <code className={CLS.mathFallbackCode}>{tex}</code>
    </span>
  );
  if (!ctx.renderMath) return fallback;
  let out: ReactNode;
  try {
    out = ctx.renderMath(tex, display);
  } catch {
    return fallback;
  }
  if (isEmpty(out)) return fallback;
  return (
    <PluginSlot resetKey={`${display ? "d" : "i"}:${tex}`} fallback={fallback}>
      <span data-math="plugin" className={display ? CLS.mathPluginDisplay : CLS.mathPluginInline}>
        {out}
      </span>
    </PluginSlot>
  );
}

function CiteView({ n, ctx, tight }: { n: number; ctx: RenderContext; tight: boolean }): ReactNode {
  const plain = `[S${n}]`;
  if (!ctx.renderCite) return plain;
  let out: ReactNode;
  try {
    out = ctx.renderCite(n);
  } catch {
    return plain;
  }
  if (isEmpty(out)) return plain;
  return (
    <PluginSlot resetKey={String(n)} fallback={plain}>
      <span className={tight ? CLS.citeWrapTight : CLS.citeWrap}>{out}</span>
    </PluginSlot>
  );
}

export function renderInlines(list: unknown, ctx: RenderContext): ReactNode[] {
  const nodes = items<InlineNode>(list);
  return nodes.map((node, i) => renderInline(node, ctx, i, nodes[i + 1]));
}

/** The text of the node after a chip, when it is plain text (the chip then knows if a closing mark follows it). */
function textAfter(next: InlineNode | undefined): string | null {
  return next !== undefined && isNode(next) && next.type === "text" ? str(next.text) : null;
}

function renderInline(node: InlineNode, ctx: RenderContext, key: number, next?: InlineNode): ReactNode {
  if (!isNode(node)) return null;
  switch (node.type) {
    case "text":
      return str(node.text);
    case "code":
      return (
        <code key={key} className={CLS.inlineCode}>
          {str(node.text)}
        </code>
      );
    case "math":
      return <MathView key={key} tex={str(node.text)} display={node.display === true} ctx={ctx} />;
    case "cite":
      return <CiteView key={key} n={Number(node.n)} ctx={ctx} tight={chipEndsTight(textAfter(next))} />;
    case "br":
      return <br key={key} />;
    case "strong":
      return (
        <strong key={key} className={CLS.strong}>
          {renderInlines(node.children, ctx)}
        </strong>
      );
    case "em":
      return <em key={key}>{renderInlines(node.children, ctx)}</em>;
    default:
      return unreachable(node);
  }
}

export function renderBlocks(list: unknown, ctx: RenderContext): ReactNode[] {
  return items<BlockNode>(list).map((node, i) => renderBlock(node, ctx, i));
}

function renderItem(node: ListItemNode, ctx: RenderContext, key: number): ReactNode {
  if (!isNode(node) || node.type !== "listItem") return null;
  return (
    <li key={key} className={CLS.li}>
      {renderBlocks(node.children, ctx)}
    </li>
  );
}

export function renderBlock(node: BlockNode, ctx: RenderContext, key: number): ReactNode {
  if (!isNode(node)) return null;
  switch (node.type) {
    case "paragraph":
      return <p key={key}>{renderInlines(node.children, ctx)}</p>;
    case "heading":
      // The page already owns h1 and h2: levels 1 to 3 become h3 to h5.
      if (node.level === 1) return <h3 key={key} className={CLS.h3}>{renderInlines(node.children, ctx)}</h3>;
      if (node.level === 2) return <h4 key={key} className={CLS.h4}>{renderInlines(node.children, ctx)}</h4>;
      return <h5 key={key} className={CLS.h5}>{renderInlines(node.children, ctx)}</h5>;
    case "codeBlock":
      // An open block (the closing fence has not arrived) is drawn the same way as a closed one.
      return (
        <pre key={key} role="group" tabIndex={0} aria-label={ctx.codeLabel} className={CLS.pre}>
          <code className={CLS.preCode}>{str(node.text)}</code>
        </pre>
      );
    case "list": {
      const rows = items<ListItemNode>(node.children).map((item, i) => renderItem(item, ctx, i));
      return node.ordered === true ? (
        <ol key={key} start={Number.isInteger(node.start) ? node.start : 1} className={CLS.ol}>
          {rows}
        </ol>
      ) : (
        <ul key={key} className={CLS.ul}>
          {rows}
        </ul>
      );
    }
    case "blockquote":
      return (
        <blockquote key={key} className={CLS.blockquote}>
          {renderBlocks(node.children, ctx)}
        </blockquote>
      );
    case "divider":
      return <hr key={key} className={CLS.hr} />;
    default:
      return unreachable(node);
  }
}

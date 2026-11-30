import React, { memo, useMemo } from "react";
import type { AstRoot } from "../markdown/ast.ts";
import { parseAnswer } from "../markdown/parse.ts";
import { translate } from "../i18n/format.ts";
import { langAttr } from "../i18n/language.ts";
import { useChatLabels } from "../i18n/useChatLabels";
import { CLS } from "./answerStyles.ts";
import { blockSignature } from "./blockSignature.ts";
import { renderBlock, type RenderCite, type RenderContext, type RenderMath } from "./renderNodes.tsx";

// AnswerView (step 6b-5b): the answer text, or its parsed tree, as ordinary React elements.
//
// Pure presentation. It builds elements from text nodes and a fixed allowlist of tags (p, h3, h4, h5, strong, em, code, pre, ul, ol,
// li, blockquote, br, hr, span, and one div: the root). It never handles an address, never builds HTML, never logs and never stores.
//
// Props
//   text | tree   the answer (parsed here, at most once per change), or an already parsed tree
//   language      the language of the turn; en, mr and hi set lang on the root, anything else leaves it out
//   renderMath    optional plug-in for maths (6b-5c); without it the raw TeX shows in a code element
//   renderCite    optional plug-in for [S{n}] chips (6b-8); without it the plain text [S{n}] shows
//
// Streaming: the component is drawn again for every new piece of text (at most once per frame, decided by the caller). Each
// top-level block is a memoised component that is compared by blockSignature (the JSON of that block) and by the context, so
// a finished block is not built again while only the last block grows.

export type { RenderCite, RenderMath };

interface Common {
  language?: string | null;
  renderMath?: RenderMath;
  renderCite?: RenderCite;
}
export type AnswerViewProps = Common & ({ text: string; tree?: undefined } | { tree: AstRoot; text?: undefined });

interface BlockProps {
  node: Parameters<typeof renderBlock>[0];
  sig: string;
  ctx: RenderContext;
}

const BlockView = memo(
  function BlockView({ node, ctx }: BlockProps): React.ReactElement {
    return <>{renderBlock(node, ctx, 0)}</>;
  },
  (a, b) => a.sig === b.sig && a.ctx === b.ctx,
);

export function AnswerView(props: AnswerViewProps): React.ReactElement {
  const { language, renderMath, renderCite, text, tree } = props;
  const { pickLanguage, marathiEnabled } = useChatLabels();
  const codeLabel = translate("aria.code", pickLanguage(language), marathiEnabled);
  const ctx = useMemo<RenderContext>(() => ({ renderMath, renderCite, codeLabel }), [renderMath, renderCite, codeLabel]);

  const parsed = useMemo<unknown>(() => (tree !== undefined ? tree : parseAnswer(text as string)), [tree, text]);
  const blocks = useMemo<unknown[]>(() => {
    const children = (parsed as { children?: unknown } | null | undefined)?.children;
    return Array.isArray(children) ? children : [];
  }, [parsed]);
  const signatures = useMemo(() => blocks.map(blockSignature), [blocks]);

  return (
    <div lang={langAttr(language)} className={CLS.root}>
      {blocks.map((node, i) => (
        <BlockView key={i} node={node as BlockProps["node"]} sig={signatures[i]} ctx={ctx} />
      ))}
    </div>
  );
}

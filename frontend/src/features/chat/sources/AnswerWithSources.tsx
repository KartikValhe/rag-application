import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Citation } from "../api/chatSchemas";
import { AnswerView, type RenderCite, type RenderMath } from "../render/AnswerView";
import { CiteChip } from "./CiteChip";
import { SourcesPanel } from "./SourcesPanel";
import { buildSources } from "./sourceModel";
import { SourcesUiContext, type SourcesUi } from "./sourcesUi";

// An answer with its sources (step 6b-8): the answer text through AnswerView, number chips for the [S{n}] tokens that have a
// source, and the "Sources" disclosure under it. Plain data in (the text, its language, the citations array), so the history
// screen (6b-10) can use it as it is. No network, no storage, no logging.
//
// - A token becomes a chip ONLY when the citations contain that label (after the rules of sourceModel.ts: first duplicate wins,
//   at most MAX_SOURCES, labels S1 to S99). Every other token stays plain text. With no citations (a streaming answer before its
//   citations event, a refusal, a schedule answer) AnswerView gets no renderCite at all.
// - Pressing a chip opens the panel, highlights that source and moves the focus to it. The focus moves WITHOUT the browser's own
//   scrolling, and the item is then scrolled into view once, by the smallest amount ("nearest"), so the message list does not jump.

export interface AnswerWithSourcesProps {
  text: string;
  language?: string | null;
  citations: readonly Citation[] | null | undefined;
  renderMath?: RenderMath;
}

export const AnswerWithSources: React.FC<AnswerWithSourcesProps> = ({ text, language, citations, renderMath }) => {
  const sources = useMemo(() => buildSources(citations), [citations]);
  const numbers = useMemo(() => new Set(sources.map((s) => s.n)), [sources]);
  const [open, setOpen] = useState(false);
  const [activeN, setActiveN] = useState<number | null>(null);
  // Each press asks for one focus move, even on the source that is already highlighted.
  const [focusRequest, setFocusRequest] = useState(0);
  const items = useRef(new Map<number, HTMLLIElement>());
  const panelId = `${useId()}-sources`;

  const press = useCallback((n: number) => {
    setOpen(true);
    setActiveN(n);
    setFocusRequest((value) => value + 1);
  }, []);
  const toggle = useCallback(() => {
    setOpen((value) => !value);
    setActiveN(null);
  }, []);
  const registerItem = useCallback((n: number, element: HTMLLIElement | null) => {
    if (element) items.current.set(n, element);
    else items.current.delete(n);
  }, []);

  useEffect(() => {
    if (focusRequest === 0 || activeN === null) return;
    const element = items.current.get(activeN);
    if (!element) return;
    element.focus({ preventScroll: true });
    if (typeof element.scrollIntoView === "function") element.scrollIntoView({ block: "nearest", inline: "nearest" });
    // Only a press asks for a move; the highlight alone changing (a toggle) does not.
  }, [focusRequest]);

  const ui = useMemo<SourcesUi>(() => ({ open, panelId, press }), [open, panelId, press]);
  const renderCite = useMemo<RenderCite | undefined>(() => (numbers.size === 0 ? undefined : (n: number) => (numbers.has(n) ? <CiteChip n={n} /> : null)), [numbers]);

  return (
    <SourcesUiContext.Provider value={ui}>
      <div data-answer="">
        <AnswerView text={text} language={language} renderMath={renderMath} renderCite={renderCite} />
      </div>
      <SourcesPanel sources={sources} open={open} onToggle={toggle} activeN={activeN} panelId={panelId} registerItem={registerItem} />
    </SourcesUiContext.Provider>
  );
};

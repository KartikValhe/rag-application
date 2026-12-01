import React from "react";
import { useChatLabels } from "../i18n/useChatLabels";
import { SourceItem } from "./SourceItem";
import type { SourceEntry } from "./sourceModel";

// The "Sources" disclosure under an answer (step 6b-8). Plain data in (the entries of sourceModel.ts), no network, no state of its
// own: the open flag and the highlighted number belong to the caller, so the chips of the answer and this panel agree.
//  - The toggle is a real button with aria-expanded and aria-controls, 44 px high. Its name is the label "Sources" and a count.
//  - The panel is in the message flow (no overlay, no portal, no modal, no focus trap). It stays in the page while closed, with
//    the hidden attribute, so aria-controls always points at an element.
//  - The list is in label order. The page decides which one is highlighted.

const TOGGLE =
  "inline-flex min-h-[44px] items-center gap-2 rounded-md border border-border bg-surface px-3 text-sm font-medium text-text hover:bg-surface-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

export interface SourcesPanelProps {
  sources: readonly SourceEntry[];
  open: boolean;
  onToggle: () => void;
  /** The number of the highlighted source, or null. */
  activeN: number | null;
  /** The id of the panel element (from useId), the target of the toggle's aria-controls. */
  panelId: string;
  /** Receives each item's element (and null when it goes), keyed by its number. */
  registerItem: (n: number, element: HTMLLIElement | null) => void;
}

export const SourcesPanel: React.FC<SourcesPanelProps> = ({ sources, open, onToggle, activeN, panelId, registerItem }) => {
  const { t } = useChatLabels();
  if (sources.length === 0) return null;
  return (
    <div className="mt-2">
      <button type="button" className={TOGGLE} aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
        <span>{t("sources.title")}</span> <span>{`(${sources.length})`}</span>
      </button>
      <div id={panelId} hidden={!open}>
        <ol aria-label={t("aria.sources.panel")} className="mt-2 list-none space-y-2 p-0">
          {sources.map((entry) => (
            <SourceItem key={entry.n} entry={entry} active={activeN === entry.n} itemRef={(el) => registerItem(entry.n, el)} />
          ))}
        </ol>
      </div>
    </div>
  );
};

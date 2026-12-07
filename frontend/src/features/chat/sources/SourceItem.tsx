import React from "react";
import { useChatLabels } from "../i18n/useChatLabels";
import { formatLocation } from "./location";
import type { SourceEntry } from "./sourceModel";

// One source of an answer (step 6b-8). Plain data in, no network.
//
// The title, the location and the snippet come from an uploaded document: they are shown as plain text nodes and nowhere else
// (no markdown, no maths, no attribute, no id, no class, no address). The item's own name comes from the labels and the number
// ("Source 2"). No language attribute is set: the contract gives no language per source.
//  - tabIndex -1: the page moves the focus here by code when a chip is pressed.
//  - Highlight (active): a thicker left bar, a ring and a tinted background together, so it does not depend on colour alone;
//    aria-current tells a screen reader which one it is.
//  - Long words wrap anywhere; the snippet is clamped to four lines with CSS (the character cap is applied in sourceModel.ts).

const BASE = "min-w-0 rounded-md border border-l-4 p-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";
const IDLE = "border-border-subtle bg-surface";
const ACTIVE = "border-primary border-l-8 bg-surface-muted ring-2 ring-primary";
// bg-surface, not bg-surface-muted: the blue number on the tinted fill is 3.96:1 in the dark theme (6b-12c); on the plain surface it is 4.8:1 or more.
const NUMBER = "shrink-0 rounded-md border border-border bg-surface px-1 text-xs font-semibold text-primary";
const TITLE = "min-w-0 break-words text-sm font-semibold text-text [overflow-wrap:anywhere]";
const LOCATION = "mt-0.5 break-words text-xs text-text-muted [overflow-wrap:anywhere]";
const SNIPPET = "mt-1 line-clamp-4 break-words text-sm text-text [overflow-wrap:anywhere]";

export interface SourceItemProps {
  entry: SourceEntry;
  active: boolean;
  /** Called with the element when it mounts and with null when it unmounts (the page uses it to focus and scroll). */
  itemRef?: (element: HTMLLIElement | null) => void;
}

export const SourceItem: React.FC<SourceItemProps> = ({ entry, active, itemRef }) => {
  const { t } = useChatLabels();
  const location = formatLocation(entry.location, t);
  return (
    <li ref={itemRef} tabIndex={-1} aria-label={t("sources.chip", { n: entry.n })} aria-current={active ? "true" : undefined} className={`${BASE} ${active ? ACTIVE : IDLE}`}>
      <div className="flex items-start gap-2">
        <span className={NUMBER}>{`[S${entry.n}]`}</span>
        <div className="min-w-0 flex-1">
          {entry.title ? <p className={TITLE}>{entry.title}</p> : null}
          {location ? <p className={LOCATION}>{location}</p> : null}
          {entry.snippet ? <p className={SNIPPET}>{entry.snippet}</p> : null}
        </div>
      </div>
    </li>
  );
};

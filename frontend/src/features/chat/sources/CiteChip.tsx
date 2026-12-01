import React, { useContext } from "react";
import { useChatLabels } from "../i18n/useChatLabels";
import { SourcesUiContext } from "./sourcesUi";

// The small chip that replaces an [S{n}] token of an answer (step 6b-8). A real button.
//  - Its visible text is exactly the token it replaces, so the answer text does not change when a token becomes a chip.
//  - Its accessible name comes from the labels and the number only ("Source 2"), never from any document text.
//  - The touch target is 44 px square: the visible chip is small, the ::after box around it carries the size (it does not take
//    room in the line, so the text does not jump).
//  - aria-expanded and aria-controls tell whether the sources panel under the answer is open.

const CHIP =
  "relative mx-0.5 inline-flex items-center rounded-md border border-border bg-surface-muted px-1 align-baseline text-[0.8em] font-semibold leading-snug text-primary " +
  "after:absolute after:left-1/2 after:top-1/2 after:h-11 after:w-11 after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] " +
  "hover:bg-border-subtle focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

export const CiteChip: React.FC<{ n: number }> = ({ n }) => {
  const ui = useContext(SourcesUiContext);
  const { t } = useChatLabels();
  const token = `[S${n}]`;
  if (!ui) return <>{token}</>;
  return (
    <button
      type="button"
      className={CHIP}
      aria-label={t("sources.chip", { n })}
      aria-expanded={ui.open}
      aria-controls={ui.panelId}
      onClick={() => ui.press(n)}
    >
      {token}
    </button>
  );
};

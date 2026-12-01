import React, { useContext } from "react";
import { useChatLabels } from "../i18n/useChatLabels";
import { CHIP_CLASS } from "./chipSizing";
import { SourcesUiContext } from "./sourcesUi";

// The small chip that replaces an [S{n}] token of an answer (step 6b-8). A real button.
//  - Its visible text is exactly the token it replaces, so the answer text does not change when a token becomes a chip.
//  - Its accessible name comes from the labels and the number only ("Source 2"), never from any document text.
//  - The touch target is 44 px tall and at least 44 px wide: the visible chip is small (a minimum width and a gap on both sides),
//    the ::after box around it carries the size (it does not take room in the line, so the text does not jump). Two chips in a
//    row keep their touch areas apart (sources/chipSizing.ts, step 6b-9).
//  - aria-expanded and aria-controls tell whether the sources panel under the answer is open.

export const CiteChip: React.FC<{ n: number }> = ({ n }) => {
  const ui = useContext(SourcesUiContext);
  const { t } = useChatLabels();
  const token = `[S${n}]`;
  if (!ui) return <>{token}</>;
  return (
    <button
      type="button"
      className={CHIP_CLASS}
      aria-label={t("sources.chip", { n })}
      aria-expanded={ui.open}
      aria-controls={ui.panelId}
      onClick={() => ui.press(n)}
    >
      {token}
    </button>
  );
};

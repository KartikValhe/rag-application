import { createContext } from "react";

// What the number chips in an answer need to know about the sources panel under that answer (step 6b-8).
// The chips read it from this context instead of from renderCite's closure, so the answer's blocks are NOT built again when the
// panel opens or closes: only the chips redraw.

export interface SourcesUi {
  /** The panel is open (the chip's aria-expanded). */
  open: boolean;
  /** The id of the panel element (the chip's aria-controls). Made by React (useId), never from data. */
  panelId: string;
  /** A chip was pressed: open the panel, scroll that source into view, move the focus to it and highlight it. */
  press: (n: number) => void;
}

export const SourcesUiContext = createContext<SourcesUi | null>(null);

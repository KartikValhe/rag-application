// The rule of the "thinking" state (step 6b-13). Pure: no React, no clock, no DOM.
//
// From the moment the student presses Send until the first piece of answer text arrives, the assistant position shows three dots.
// The state is read from the turn alone: a turn that is running (connecting, or streaming with the stream open) and has no text yet.
// Everything else ends it at once: the first token, a replace (a refusal or a timetable answer that arrives whole), done, an error,
// Stop, an interrupted stream. Nothing here waits, so the dots have no minimum time on screen and no delay before they show.
import type { TurnState } from "../turn/types.ts";

/** After this long without any text a quiet extra line is added under the dots. The clock is injected where it is used. */
export const THINKING_SLOW_MS = 8000;

export function isThinking(turn: TurnState): boolean {
  return (turn.phase === "connecting" || turn.phase === "streaming") && turn.text.length === 0 && !turn.replaced;
}

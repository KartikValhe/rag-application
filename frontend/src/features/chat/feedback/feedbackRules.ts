// Rules of the feedback control (step 6b-10). Pure.
import type { TurnState } from "../turn/types.ts";

/** Contract 3.4: the comment is 0 to 500 characters after cleaning. */
export const FEEDBACK_COMMENT_MAX_CHARS = 500;

/** The length the contract counts: characters as a person counts them, after trimming and collapsing white space. */
export function commentLength(text: string): number {
  return [...String(text).replace(/\s+/gu, " ").trim()].length;
}

// Owner decision 10 of 6b: thumbs on answered, truncated, fallback and refusal answers; none on schedule answers, interrupted
// or failed turns, or an outcome this version does not know.
const RATEABLE: ReadonlySet<string> = new Set(["answered", "truncated", "not_found", "refused_by_model", "no_valid_citations", "fallback_retrieval_only", "budget_retrieval_only"]);

/** May this finished turn be rated? It needs a stored answer (a message id), a complete end and a route that is not the timetable. */
export function feedbackAllowed(turn: TurnState): boolean {
  return turn.phase === "done" && turn.messageId !== null && turn.route !== "schedule" && turn.outcome !== null && RATEABLE.has(turn.outcome);
}

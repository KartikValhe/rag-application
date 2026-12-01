// A stored answer row (GET .../messages, contract section 3.3) read as the state of a turn (step 6b-9).
//
// The poll shows a stored answer "through the normal answer path": the same TurnState and the same end record that a streamed turn
// ends with, so the page, the notices, the source chips and the buttons need no second code path. Pure: no I/O, no clock.
//
//  - pending                  -> null (not stored yet; keep looking).
//  - interrupted, cancelled   -> a turn that ended part-way, with the stored text and Ask again (the server's 120 s rule reads a
//                                stale pending row as interrupted, section 9).
//  - error, blocked_leak      -> an interrupted turn with NO text: the row is not an answer and its content is never shown.
//  - anything else (answered, refusals, retrieval-only, timetable, an outcome this client does not know)
//                             -> a finished turn, with the stored text and citations. The notice comes from the same table as for a stream.
import { normalizeLanguage, normalizeOutcome } from "../api/chatSchemas.ts";
import type { MessageItem } from "../api/chatRestSchemas.ts";
import { endFromResult, type TurnEnd } from "../turn/presentTurn.ts";
import { initialTurnState } from "../turn/reducer.ts";
import type { TurnState } from "../turn/types.ts";

export interface StoredTurn {
  state: TurnState;
  end: TurnEnd;
}

/** The end of a turn whose answer never came: interrupted, with Ask again (a NEW id). */
export function interruptedEnd(): TurnEnd {
  return endFromResult({ kind: "interrupted", reason: "ended", clientRequestId: "", requestId: null });
}

/** The turn state for a turn that ended without an answer. The text received so far (if any) stays. */
export function interruptedState(previous: TurnState): TurnState {
  return { ...previous, phase: "interrupted", partial: previous.text.length > 0, errorCode: null, errorMessage: null, reloadHistory: true };
}

export function storedTurn(row: MessageItem, previous: TurnState): StoredTurn | null {
  const outcome = normalizeOutcome(row.outcome ?? "");
  if (outcome === "pending") return null;
  const base: TurnState = {
    ...initialTurnState,
    clientRequestId: previous.clientRequestId,
    messageId: row.id,
    userMessageId: previous.userMessageId,
    route: row.route,
    language: normalizeLanguage(row.language ?? ""),
  };
  if (outcome === "error" || outcome === "blocked_leak") {
    return { state: { ...base, phase: "interrupted", partial: false, reloadHistory: true, outcome }, end: interruptedEnd() };
  }
  if (outcome === "interrupted" || outcome === "cancelled") {
    return {
      state: { ...base, phase: "interrupted", text: row.content, citations: row.citations, partial: true, reloadHistory: true, outcome },
      end: interruptedEnd(),
    };
  }
  const state: TurnState = {
    ...base,
    phase: "done",
    text: row.content,
    citations: row.citations,
    outcome,
    unknownOutcomeNotice: outcome === "unknown",
    partial: row.partial,
  };
  return { state, end: endFromResult({ kind: "finished", outcome, partial: row.partial, clientRequestId: "", requestId: null }) };
}

// The seam between the chat page and whatever sends questions (step 6b-6).
//
// The page works against this interface only. 6b-6 supplies a stub that is never connected; 6b-7 supplies the real one (the stream
// client, the turn reducer, Stop, replace swapping, outcome notices). Nothing here sends anything.
//
// The shape follows the plan: the state of the current turn is the TurnState of turn/reducer.ts, and the "retry" and "ask again"
// hooks are the two answers of the retry table (stream/retryDecision.ts): `retry` re-sends the same question with the SAME
// client_request_id (only where the table says "reuse"), `askAgain` sends it as a new question with a NEW id.
import { useMemo } from "react";
import type { TurnState } from "../turn/types.ts";
import { initialTurnState } from "../turn/reducer.ts";

/** The class and subject of a chat. Both are required in v1 and fixed after the first question. */
export interface ChatScope {
  classId: string;
  subjectId: string;
}

/** One question and what came back for it. The list is fed from these, never from the network. */
export interface ChatTurnView {
  /** A local key for the list. Not a server id. */
  id: string;
  /** The question as the student sent it (plain text). */
  question: string;
  turn: TurnState;
}

export interface ChatTurnController {
  /** False for the stub: the page then says that sending is not switched on and keeps Send off. */
  readonly connected: boolean;
  /** The state of the current turn: the last item of `turns`, or the idle state when there is none. */
  readonly state: TurnState;
  /** Every turn of this chat, oldest first (the current one last). Empty before the first question. */
  readonly turns: readonly ChatTurnView[];
  /** Send a question that already passed prepareQuestion. Does nothing while a turn is running. */
  send(question: string): void;
  /** Stop the running turn. */
  stop(): void;
  /** Send the same question again with the same client_request_id (after a wait, where the retry table allows it). */
  retry(): void;
  /** Ask the same question as a new turn, with a new client_request_id. */
  askAgain(): void;
}

const NO_TURNS: readonly ChatTurnView[] = [];

function noop(): void {
  // The stub does nothing, on purpose: it is not connected.
}

/** A controller that is not connected: idle state, no turns, and every action does nothing. */
export function createStubTurnController(): ChatTurnController {
  return { connected: false, state: initialTurnState, turns: NO_TURNS, send: noop, stop: noop, retry: noop, askAgain: noop };
}

/** The controller the page uses by default. 6b-7 replaces the body of this hook with the real one. The scope is for that step. */
export function useChatTurnController(_scope: ChatScope | null): ChatTurnController {
  return useMemo(() => createStubTurnController(), []);
}

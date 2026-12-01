// The seam between the chat page and whatever sends questions: the types only (steps 6b-6 and 6b-7).
//
// The page works against this interface. The real implementation is the turn store (chatTurnStore.ts) behind the hook of
// ChatTurnController.ts. The state of a turn is the TurnState of turn/reducer.ts; what to show and which buttons to offer is
// the TurnPresentation of turn/presentTurn.ts, which reads the retry table (stream/retryDecision.ts).
import type { FeedbackItem } from "../api/chatRestSchemas.ts";
import type { ChatErrorInfo } from "../errors/chatErrors.ts";
import type { NoticeKind, TurnPresentation } from "../turn/presentTurn.ts";
import type { TurnState } from "../turn/types.ts";
import type { WaitView } from "./waitCountdown.ts";

/** The class and subject of a chat. Both are required in v1 and fixed after the first question. */
export interface ChatScope {
  classId: string;
  subjectId: string;
}

/** How the loading of a stored conversation stands (step 6b-10). `not_found` is one neutral state for every reason. */
export interface StoredView {
  phase: "none" | "loading" | "ready" | "error" | "not_found";
  /** Mapped error of a failed first load (phase "error" only). Null for not_found: nothing may tell the reasons apart. */
  error: ChatErrorInfo | null;
  /** An older page exists and may be loaded. */
  hasEarlier: boolean;
  loadingEarlier: boolean;
  /** Mapped error of a failed older page; what is shown stays. */
  earlierError: ChatErrorInfo | null;
  /** The cap of loaded messages is reached and older ones exist. */
  capped: boolean;
}

/** One question and what came back for it. The list is fed from these, never from the network. */
export interface ChatTurnView {
  /** A local key for the list. Not a server id. */
  id: string;
  /** The question as the student sent it (plain text). */
  question: string;
  turn: TurnState;
  /** A short line about the answer or about how the turn ended. Absent for turns that carry none. */
  notice?: NoticeKind | null;
  /** The error row to show for a failed turn (our own text, never a server message). */
  problem?: ChatErrorInfo | null;
  /** The rating the server already holds for this answer (a stored answer), or null. */
  feedback?: FeedbackItem | null;
}

export interface ChatTurnController {
  /** The state of the current turn: the last item of `turns`, or the idle state when there is none. */
  readonly state: TurnState;
  /** Every turn of this chat, oldest first (the current one last). Empty before the first question. */
  readonly turns: readonly ChatTurnView[];
  /** What to show and which buttons to offer for the current turn. */
  readonly presentation: TurnPresentation;
  /** A conversation exists on the server: the class and subject are fixed from now on. */
  readonly conversationStarted: boolean;
  /** The countdown before Try again may be used (step 6b-9). Null when the last turn has none. */
  readonly wait: WaitView | null;
  /** The answer may be stored already and the store is looking for it ("Still working on your answer", step 6b-9). */
  readonly polling: boolean;
  /** The conversation of this chat once it exists on the server (created here or opened from the history). */
  readonly conversationId: string | null;
  /** Loading of a stored conversation (step 6b-10). */
  readonly stored: StoredView;
  /** Open a stored conversation (the page calls it once for the id of its address). */
  open(conversationId: string): void;
  /** Try again after a failed open. */
  retryOpen(): void;
  /** Load the next older page of messages. */
  loadEarlier(): void;
  /** Forget this chat (abort what runs). The page asks the student first when a turn runs. */
  newChat(): void;
  /** Send a question that already passed prepareQuestion. Does nothing while a turn is running. */
  send(question: string): void;
  /** Stop the running turn. */
  stop(): void;
  /** Send the same question again with the same client_request_id (only where the retry table allows it). */
  retry(): void;
  /** Ask the same question as a new turn, with a new client_request_id. */
  askAgain(): void;
}

import type { ChatLanguage, ChatSseEvent, Citation, Outcome } from "../api/chatSchemas.ts";

export type TurnPhase = "idle" | "connecting" | "streaming" | "done" | "error" | "interrupted" | "cancelled";

export interface TurnState {
  phase: TurnPhase;
  /** Stored as given. Whether to reuse it for a retry is decided elsewhere (idempotency matrix, step 6b-3). */
  clientRequestId: string | null;
  messageId: string | null;
  userMessageId: string | null;
  route: string | null;
  language: ChatLanguage | null;
  /** The answer text as shown now. A replace swaps it whole. */
  text: string;
  citations: readonly Citation[];
  /** Final outcome (from done, or from replace until done arrives). "unknown" for a value we do not know. */
  outcome: Outcome | null;
  /** True when the server sent an outcome we do not know: show a plain answer plus a generic notice. */
  unknownOutcomeNotice: boolean;
  /** True when the text is only a part of an answer (error with partial, cancelled, interrupted). */
  partial: boolean;
  /** The text hit the client cap and stopped growing. */
  tooLong: boolean;
  /** A replace was applied: later tokens are ignored. */
  replaced: boolean;
  /** A code only. The server's own message of an error event is never kept (step 6b-10, B140): the text comes from our error table. */
  errorCode: string | null;
  /** Position of a stream protocol error (index of the event block), never any text. */
  errorPosition: number | null;
  /** The stored row is the truth: the caller should reload the history. */
  reloadHistory: boolean;
}

export type TurnAction =
  | { type: "send"; clientRequestId: string }
  | { type: "event"; event: ChatSseEvent }
  | { type: "abort" }
  | { type: "streamEnded" }
  | { type: "networkError" }
  | { type: "stall" }
  | { type: "protocolError"; code: string; position?: number }
  /** An error before the stream (a failed create or a non-2xx answer), already mapped to a code of the error table. Step 6b-7. */
  | { type: "failed"; code: string };

// What the student sees for a turn, and which buttons are offered (step 6b-7). Pure: no I/O, no clock, no React.
//
// Inputs: the turn state (turn/reducer.ts) and how the turn ended (`TurnEnd`, built from the stream client's result). Outputs:
//  - notice:  a short plain-text line about the answer (cut short, passages only, refused, ...) or about how the turn ended;
//  - problem: a row of the chat error table (our own bilingual text, never a server message) when the turn failed;
//  - offers:  Stop while a turn runs; Retry (the SAME client_request_id) and Ask again (a NEW id) only where the retry table of
//             stream/retryDecision.ts says so. This file does not decide that: it reads RetryDecision.
//
// A turn that ended without a recorded end (a state set by hand in a test) is read from the state alone (`deriveEnd`). The real
// controller always records the end, so the state-only reading is a fallback and never what a student gets.
import { CHAT_ERROR_TABLE, mapChatErrorCode, mapChatStreamError, type ChatErrorInfo } from "../errors/chatErrors.ts";
import { decideRetry, decisionForResult, type RetryDecision } from "../stream/retryDecision.ts";
import type { StreamResult } from "../stream/streamClient.ts";
import { hasCountdown } from "../limits/waitPolicy.ts";
import type { LabelKey } from "../i18n/labelKeys.ts";
import type { TurnState } from "./types.ts";

export type NoticeKind = "truncated" | "passages_only" | "refused" | "schedule" | "interrupted" | "unknown_outcome" | "duplicate";

export interface TurnOffers {
  /** A turn is running: show Stop. */
  stop: boolean;
  /** Send the same question again with the SAME id (only where the retry table says it is safe). */
  retry: boolean;
  /** Ask the same question as a new turn with a NEW id. */
  askAgain: boolean;
}

export interface TurnPresentation {
  notice: NoticeKind | null;
  problem: ChatErrorInfo | null;
  offers: TurnOffers;
}

/** How a turn ended: the kind of the stream client's result, the mapped error (if any) and the retry decision. Codes only, no text. */
export interface TurnEnd {
  kind: StreamResult["kind"];
  error: ChatErrorInfo | null;
  decision: RetryDecision | null;
}

export const NO_OFFERS: TurnOffers = { stop: false, retry: false, askAgain: false };
const EMPTY: TurnPresentation = { notice: null, problem: null, offers: NO_OFFERS };

const NOTICE_LABELS: Record<NoticeKind, LabelKey> = {
  truncated: "notice.truncated",
  passages_only: "notice.passages_only",
  refused: "notice.refused",
  schedule: "notice.schedule",
  interrupted: "stream.interrupted",
  unknown_outcome: "notice.unknown",
  duplicate: "notice.duplicate",
};

export function noticeLabelKey(kind: NoticeKind): LabelKey {
  return NOTICE_LABELS[kind];
}

const has = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

/** The end of a turn from the stream client's result. The retry decision comes from decisionForResult, not from here. */
export function endFromResult(result: StreamResult): TurnEnd {
  const decision = decisionForResult(result);
  switch (result.kind) {
    case "server_error":
    case "http_error":
    case "invalid_input":
      return { kind: result.kind, error: result.error, decision };
    case "auth_expired":
      return { kind: result.kind, error: mapChatErrorCode("invalid_token"), decision };
    case "network_error":
      return { kind: result.kind, error: mapChatErrorCode("network_error"), decision };
    case "protocol_error":
      return { kind: result.kind, error: mapChatErrorCode("unexpected_response"), decision };
    default:
      return { kind: result.kind, error: null, decision };
  }
}

/** A failed conversation create: an HTTP-style error before anything was sent. */
export function endFromError(error: ChatErrorInfo): TurnEnd {
  return { kind: "http_error", error, decision: decideRetry({ kind: "http_error", error }) };
}

/** The student pressed Stop. The same-id resend (abort_then_resend) is never read: it would be a 409. */
export function endStopped(): TurnEnd {
  return { kind: "cancelled", error: null, decision: decideRetry({ kind: "ask_again", after: "cancelled" }) };
}

function deriveEnd(state: TurnState): TurnEnd | null {
  switch (state.phase) {
    case "cancelled":
      return endStopped();
    case "interrupted":
      return state.errorCode === "network_error"
        ? { kind: "network_error", error: mapChatErrorCode("network_error"), decision: decideRetry({ kind: "connection_lost_before_response" }) }
        : { kind: "interrupted", error: null, decision: decideRetry({ kind: "ask_again", after: "interrupted" }) };
    case "error": {
      const code = state.errorCode;
      const meta = code !== null && has(CHAT_ERROR_TABLE, code) ? CHAT_ERROR_TABLE[code] : null;
      if (code !== null && meta !== null && meta.stream) {
        return { kind: "server_error", error: mapChatStreamError(code), decision: decideRetry({ kind: "ask_again", after: "stream_error" }) };
      }
      if (code !== null && meta !== null) {
        const error = mapChatErrorCode(code);
        return { kind: "http_error", error, decision: decideRetry({ kind: "http_error", error }) };
      }
      // A code of ours (a stream protocol error) or one that is not in the table: the generic text, then ask again.
      return { kind: "protocol_error", error: mapChatErrorCode(code), decision: decideRetry({ kind: "ask_again", after: "interrupted" }) };
    }
    case "done":
      return endFromResult({ kind: "finished", outcome: state.outcome ?? "unknown", partial: state.partial, clientRequestId: "", requestId: null });
    default:
      return null;
  }
}

function noticeForOutcome(state: TurnState): NoticeKind | null {
  if (state.unknownOutcomeNotice || state.outcome === "unknown") return "unknown_outcome";
  switch (state.outcome) {
    case "truncated":
      return "truncated";
    case "not_found":
    case "refused_by_model":
    case "no_valid_citations":
      return "refused";
    case "fallback_retrieval_only":
    case "budget_retrieval_only":
      return "passages_only";
    case "schedule_answered":
      return "schedule";
    default:
      return null;
  }
}

function offersFrom(end: TurnEnd): TurnOffers {
  const d = end.decision;
  if (d === null) return NO_OFFERS;
  return {
    stop: false,
    // Same id: only where the table says "reuse" and something may be sent, and never after Stop (the row is stored, a resend is a 409).
    // A limit that lasts hours (the daily limit) has no Try again either: the screen only says "try again later" (step 6b-10).
    retry: end.kind !== "cancelled" && d.clientRequestId === "reuse" && (d.send === "yes" || d.send === "after_wait") && (end.error === null || hasCountdown(end.error.code)),
    askAgain: d.clientRequestId === "new" && d.send === "yes",
  };
}

export function presentTurn(state: TurnState, recorded: TurnEnd | null): TurnPresentation {
  if (state.phase === "idle") return EMPTY;
  if (state.phase === "connecting" || state.phase === "streaming") {
    return { notice: null, problem: null, offers: { stop: true, retry: false, askAgain: false } };
  }
  const end = recorded ?? deriveEnd(state);
  if (end === null) return EMPTY;
  const offers = offersFrom(end);

  if (state.phase === "done") return { notice: noticeForOutcome(state), problem: null, offers };

  switch (end.kind) {
    case "cancelled":
    case "interrupted":
      return { notice: "interrupted", problem: null, offers };
    case "http_error":
      // 409: the question was already received. Nothing is sent; a plain notice, not an error.
      if (end.error?.code === "duplicate_request") return { notice: "duplicate", problem: null, offers };
      return { notice: null, problem: end.error, offers };
    case "finished":
      return { notice: "interrupted", problem: null, offers };
    default:
      return { notice: null, problem: end.error, offers };
  }
}

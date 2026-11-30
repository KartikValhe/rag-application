// The idempotency matrix of docs/phase6b-0-report.md 2.1 as a table, checked against docs/api/phase6.md
// sections 6 to 9. Pure: no I/O, no clock. The UI (step 6b-7) asks this function what it may do next.
//
// The rule: the same client_request_id is reused only for the same question that the server never stored
// (a dropped connection, a 429, a 503, a 401 retry) or to see the stored row (a 409 or a resend after Stop).
// A different question, or an "ask again", gets a NEW id (section 7, section 9).
//
// Where the matrix and the contract differ, the contract wins:
//  - 422 and 413 (matrix: "same id after the countdown"): the text itself was refused, so the person must edit it,
//    and an edited question is a different question (section 7): NEW id.
//  - Double click or second tab: the contract gives a 409, or a 429 chat_stream_in_progress while the first
//    request is still starting; the server never starts a second answer. The UI should not rely on that and
//    should simply ignore a click while a turn is active.
import { DEFAULT_RETRY_AFTER_SECONDS, type ChatErrorInfo } from "../errors/chatErrors.ts";
import type { StreamResult } from "./streamClient.ts";

/** Section 7 and B120: while the stored answer of a 409 is still pending, look again after this many seconds. */
export const PENDING_POLL_SECONDS = 2;

/** yes: send now. after_wait: send when waitSeconds are over. after_edit: only after the person changed the text. no: send nothing. */
export type RetrySend = "yes" | "after_wait" | "after_edit" | "no";

export interface RetryDecision {
  send: RetrySend;
  /** reuse: the id of the first try. new: choose a new id. not_applicable: nothing is sent. */
  clientRequestId: "reuse" | "new" | "not_applicable";
  /** Seconds to wait before sending (after_wait), or before looking at the stored row again (no, with a pending 409). */
  waitSeconds: number;
  /** The stored row is the truth: reload the history. */
  reloadHistory: boolean;
}

export type AskAgainAfter = "interrupted" | "cancelled" | "stream_error" | "refusal";

export type RetrySituation =
  | { kind: "connection_lost_before_response" }
  | { kind: "duplicate_click_or_second_tab" }
  /** A non-2xx answer before the stream, already mapped by the chat error mapper. */
  | { kind: "http_error"; error: ChatErrorInfo }
  | { kind: "unauthorized"; refreshAttempted: boolean }
  | { kind: "abort_then_resend" }
  | { kind: "ask_again"; after: AskAgainAfter };

const decision = (send: RetrySend, clientRequestId: RetryDecision["clientRequestId"], waitSeconds: number, reloadHistory: boolean): RetryDecision => ({
  send,
  clientRequestId,
  waitSeconds,
  reloadHistory,
});

// One row per fixed situation. The wait of a countdown is filled in from the error.
const FIXED = {
  // Died before any response: the server answers the first request, or a 409 with the stored row (section 7).
  connection_lost_before_response: decision("yes", "reuse", 0, false),
  duplicate_click_or_second_tab: decision("yes", "reuse", 0, false),
  // Stop stored the row as cancelled with partial: true (section 8): a resend with the same id gets a 409, so show the stored partial.
  abort_then_resend: decision("yes", "reuse", 0, true),
  // "Ask again" is a new turn with a new id. Interrupted, cancelled and a stream error left a stored row that differs
  // from what the client saw, so the history is reloaded. A refusal is stored exactly as shown (contract 4.2, rule 3).
  ask_again_interrupted: decision("yes", "new", 0, true),
  ask_again_cancelled: decision("yes", "new", 0, true),
  ask_again_stream_error: decision("yes", "new", 0, true),
  ask_again_refusal: decision("yes", "new", 0, false),
  // 401 before the stream stored nothing: refresh once and resend with the same id. After a refresh, stop.
  unauthorized_first: decision("yes", "reuse", 0, false),
  unauthorized_after_refresh: decision("no", "not_applicable", 0, false),
  // 429, 503 and 500 before the stream stored nothing (limits run before the question is stored, section 2).
  wait_and_resend: decision("after_wait", "reuse", 0, false),
  // 422 and 413: the text must change; a different question needs a new id (section 7).
  edit_and_ask: decision("after_edit", "new", 0, false),
  // 409: send nothing, show the stored row.
  show_stored: decision("no", "not_applicable", 0, true),
  // 404, 403, chat switched off, 401 codes: nothing to resend.
  nothing: decision("no", "not_applicable", 0, false),
} as const;

type HttpClass = "wait" | "edit" | "stored" | "nothing";

// By error code (a key of CHAT_ERROR_TABLE). A code that is not here is treated as "nothing": default deny.
const HTTP_CLASS: Record<string, HttpClass> = {
  chat_rate_limit_exceeded: "wait",
  chat_daily_limit_reached: "wait",
  chat_stream_in_progress: "wait",
  chat_busy: "wait",
  conversation_rate_limit_exceeded: "wait",
  rate_limited: "wait",
  service_unavailable: "wait",
  internal_error: "wait",
  invalid_message: "edit",
  message_too_long: "edit",
  file_too_large: "edit",
  invalid_request: "edit",
  duplicate_request: "stored",
  not_found: "nothing",
  permission_denied: "nothing",
  chat_disabled: "nothing",
  missing_token: "nothing",
  invalid_token: "nothing",
};

const copy = (row: RetryDecision): RetryDecision => ({ ...row });

function httpDecision(error: ChatErrorInfo): RetryDecision {
  switch (HTTP_CLASS[error.code] ?? "nothing") {
    case "wait":
      return { ...copy(FIXED.wait_and_resend), waitSeconds: error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS };
    case "edit":
      return copy(FIXED.edit_and_ask);
    case "stored":
      return { ...copy(FIXED.show_stored), waitSeconds: error.duplicate?.outcome === "pending" ? PENDING_POLL_SECONDS : 0 };
    default:
      return copy(FIXED.nothing);
  }
}

export function decideRetry(situation: RetrySituation): RetryDecision {
  switch (situation.kind) {
    case "connection_lost_before_response":
      return copy(FIXED.connection_lost_before_response);
    case "duplicate_click_or_second_tab":
      return copy(FIXED.duplicate_click_or_second_tab);
    case "abort_then_resend":
      return copy(FIXED.abort_then_resend);
    case "unauthorized":
      return copy(situation.refreshAttempted ? FIXED.unauthorized_after_refresh : FIXED.unauthorized_first);
    case "http_error":
      return httpDecision(situation.error);
    case "ask_again":
      return copy(
        situation.after === "interrupted"
          ? FIXED.ask_again_interrupted
          : situation.after === "cancelled"
            ? FIXED.ask_again_cancelled
            : situation.after === "stream_error"
              ? FIXED.ask_again_stream_error
              : FIXED.ask_again_refusal,
      );
  }
}

const REFUSAL_OUTCOMES: ReadonlySet<string> = new Set(["not_found", "refused_by_model", "no_valid_citations"]);

/**
 * What may happen after this turn ended. Null when the turn went well and there is nothing to retry.
 * The stream client's own 401 retry has already happened by the time a result exists: auth_expired is final.
 */
export function decisionForResult(result: StreamResult): RetryDecision | null {
  switch (result.kind) {
    case "finished":
      return REFUSAL_OUTCOMES.has(result.outcome) ? decideRetry({ kind: "ask_again", after: "refusal" }) : null;
    case "server_error":
      return decideRetry({ kind: "ask_again", after: "stream_error" });
    case "http_error":
      return decideRetry({ kind: "http_error", error: result.error });
    case "auth_expired":
      return decideRetry({ kind: "unauthorized", refreshAttempted: true });
    case "interrupted":
    case "protocol_error":
      return decideRetry({ kind: "ask_again", after: "interrupted" });
    case "network_error":
      return decideRetry({ kind: "connection_lost_before_response" });
    case "cancelled":
      return decideRetry({ kind: "ask_again", after: "cancelled" });
    case "invalid_input":
      return httpDecision(result.error);
  }
}

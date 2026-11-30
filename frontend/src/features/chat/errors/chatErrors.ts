// Pure mapper from a chat error (an axios-style error, a local input error, or a stream error code) to
// { code, kind, action, retryAfterSeconds?, text: { en, mr } }. The table covers every code of the error
// tables in docs/api/phase6.md (sections 5.1 and 5.2); the drift test keeps the two in step.
//
// Rules: the server's message, body text, headers (other than Retry-After) and the request text are never
// copied into the output or into a thrown error. Nothing is logged. A code the table does not know becomes
// a generic error and the unknown code itself is not echoed. Display text comes only from chatErrorTexts.ts.
import { SCHEMA_MISMATCH_NAME } from "../../../api/errorMessages.ts";
import { ChatInputError } from "../api/chatClientErrors.ts";
import { normalizeOutcome, type Outcome } from "../api/chatSchemas.ts";
import { CHAT_ERROR_TEXTS, type ChatErrorText } from "./chatErrorTexts.ts";

export type ChatErrorKind =
  | "auth"
  | "permission"
  | "not_found"
  | "validation"
  | "duplicate"
  | "rate_limit"
  | "busy"
  | "disabled"
  | "unavailable"
  | "interrupted"
  | "server"
  | "network"
  | "cancelled"
  | "unknown";

/** What the screen should offer. The text says why; the action says what to do next. */
export type ChatErrorAction =
  | "sign_in" // the session is gone
  | "wait_and_retry" // a limit: wait retryAfterSeconds, then the same request is safe (section 7)
  | "retry_later" // a service problem: try again after a while
  | "reload_history" // section 7: show the stored answer, send nothing
  | "reload_list" // section 3.1: the list cursor is stale
  | "leave_conversation" // section 11.5: remove it from the screen, do not retry
  | "edit_input" // the person must change the text
  | "ask_again" // section 9: ask again with a NEW client_request_id
  | "none";

interface ChatErrorMeta {
  kind: ChatErrorKind;
  action: ChatErrorAction;
  /** HTTP status of the code in doc section 5.1. */
  http?: number;
  /** The code exists as an `error` event in doc section 5.2. */
  stream?: boolean;
  /** The doc lists `retry_after_seconds` for this code (or, for rate_limited, the generic 429). */
  retry?: boolean;
}

/** One row per code. Codes with neither `http` nor `stream` are our own (generic and local failures). */
export const CHAT_ERROR_TABLE: Record<string, ChatErrorMeta> = {
  // HTTP, doc section 5.1
  permission_denied: { kind: "permission", action: "none", http: 403 },
  not_found: { kind: "not_found", action: "leave_conversation", http: 404 },
  missing_token: { kind: "auth", action: "sign_in", http: 401 },
  invalid_token: { kind: "auth", action: "sign_in", http: 401 },
  file_too_large: { kind: "validation", action: "edit_input", http: 413 },
  invalid_message: { kind: "validation", action: "edit_input", http: 422 },
  message_too_long: { kind: "validation", action: "edit_input", http: 422 },
  duplicate_request: { kind: "duplicate", action: "reload_history", http: 409 },
  chat_rate_limit_exceeded: { kind: "rate_limit", action: "wait_and_retry", http: 429, retry: true },
  chat_daily_limit_reached: { kind: "rate_limit", action: "wait_and_retry", http: 429, retry: true },
  chat_stream_in_progress: { kind: "rate_limit", action: "wait_and_retry", http: 429, retry: true },
  chat_busy: { kind: "busy", action: "wait_and_retry", http: 429, retry: true },
  conversation_rate_limit_exceeded: { kind: "rate_limit", action: "wait_and_retry", http: 429, retry: true },
  internal_error: { kind: "server", action: "retry_later", http: 500, stream: true },
  chat_disabled: { kind: "disabled", action: "none", http: 503 },
  service_unavailable: { kind: "unavailable", action: "retry_later", http: 503 },
  invalid_cursor: { kind: "validation", action: "reload_list", http: 422 },
  comment_too_long: { kind: "validation", action: "edit_input", http: 422 },
  invalid_setting: { kind: "validation", action: "edit_input", http: 422 },
  provider_not_allowed: { kind: "validation", action: "edit_input", http: 422 },
  token_budget_invalid: { kind: "validation", action: "edit_input", http: 422 },
  token_budget_above_platform_ceiling: { kind: "validation", action: "edit_input", http: 422 },
  // Stream, doc section 5.2
  schedule_unavailable: { kind: "unavailable", action: "ask_again", stream: true },
  answer_unavailable: { kind: "unavailable", action: "retry_later", stream: true },
  stream_interrupted: { kind: "interrupted", action: "ask_again", stream: true },
  search_unavailable: { kind: "unavailable", action: "ask_again", stream: true },
  search_busy: { kind: "busy", action: "ask_again", stream: true },
  search_timeout: { kind: "unavailable", action: "ask_again", stream: true },
  // Ours: generic cases and local failures
  unknown_error: { kind: "unknown", action: "retry_later" },
  invalid_request: { kind: "validation", action: "edit_input" },
  rate_limited: { kind: "rate_limit", action: "wait_and_retry", retry: true },
  network_error: { kind: "network", action: "retry_later" },
  request_cancelled: { kind: "cancelled", action: "none" },
  unexpected_response: { kind: "server", action: "retry_later" },
};

export const DEFAULT_RETRY_AFTER_SECONDS = 30;
export const MAX_RETRY_AFTER_SECONDS = 86_400;

export interface ChatErrorInfo {
  /** A key of CHAT_ERROR_TABLE. Never a code the server invented. */
  code: string;
  kind: ChatErrorKind;
  action: ChatErrorAction;
  /** Present only for the 429 codes: whole seconds, from the body, then the Retry-After header, then the default. */
  retryAfterSeconds?: number;
  /** Texts from chatErrorTexts.ts. A "{n}" slot stands for retryAfterSeconds (see fillRetrySlot). */
  text: ChatErrorText;
  /** Only for duplicate_request (doc section 7): the stored answer to reload. */
  duplicate?: { messageId: string; outcome: Outcome };
}

const has = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);
const CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function build(code: string, extra: { retryAfterSeconds?: number; duplicate?: ChatErrorInfo["duplicate"] } = {}): ChatErrorInfo {
  const meta = CHAT_ERROR_TABLE[code];
  const text = CHAT_ERROR_TEXTS[code];
  const info: ChatErrorInfo = { code, kind: meta.kind, action: meta.action, text: { en: text.en, mr: text.mr } };
  if (extra.retryAfterSeconds !== undefined) info.retryAfterSeconds = extra.retryAfterSeconds;
  if (extra.duplicate !== undefined) info.duplicate = extra.duplicate;
  return info;
}

/** Replace every "{n}" slot with a number of seconds. */
export function fillRetrySlot(text: string, seconds: number): string {
  return text.split("{n}").join(String(seconds));
}

function positiveSeconds(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return Math.min(Math.ceil(value), MAX_RETRY_AFTER_SECONDS);
}

function headerSeconds(headers: unknown): number | null {
  if (!isRecord(headers)) return null;
  let raw: unknown;
  const get = headers.get;
  if (typeof get === "function") {
    raw = (get as (n: string) => unknown).call(headers, "retry-after") ?? (get as (n: string) => unknown).call(headers, "Retry-After");
  } else {
    raw = headers["retry-after"] ?? headers["Retry-After"];
  }
  if (typeof raw === "number") return positiveSeconds(raw);
  if (typeof raw !== "string" || !/^\s*\d{1,9}\s*$/.test(raw)) return null; // a date form is not used
  return positiveSeconds(Number(raw));
}

/** Contract section 6 and backlog B116: the body first, the header second (CORS may hide it), then a default. */
function retrySeconds(detail: unknown, data: unknown, headers: unknown): number {
  const fromBody = positiveSeconds(isRecord(detail) ? detail.retry_after_seconds : undefined) ?? positiveSeconds(isRecord(data) ? data.retry_after_seconds : undefined);
  return fromBody ?? headerSeconds(headers) ?? DEFAULT_RETRY_AFTER_SECONDS;
}

function codeFromDetail(detail: unknown): string | null {
  if (!isRecord(detail)) return null;
  const code = detail.code;
  if (typeof code !== "string" || !CODE_RE.test(code) || !has(CHAT_ERROR_TABLE, code)) return null;
  const meta = CHAT_ERROR_TABLE[code];
  return meta.http !== undefined || meta.stream ? code : null; // our own codes are never accepted from the wire
}

function codeFromStatus(status: unknown): string {
  if (typeof status !== "number") return "unknown_error";
  if (status === 401) return "invalid_token";
  if (status === 403) return "permission_denied";
  if (status === 404) return "not_found";
  if (status === 413) return "file_too_large";
  if (status === 422) return "invalid_request";
  if (status === 429) return "rate_limited";
  if (status === 500) return "internal_error";
  if (status > 500 && status < 600) return "service_unavailable";
  return "unknown_error";
}

function mapUnsafe(err: unknown): ChatErrorInfo {
  if (err instanceof ChatInputError) return build(has(CHAT_ERROR_TABLE, err.code) ? err.code : "invalid_request");
  if (!isRecord(err)) return build("unknown_error");
  if (err.name === SCHEMA_MISMATCH_NAME) return build("unexpected_response");

  const response = err.response;
  if (!isRecord(response)) {
    if (err.code === "ERR_CANCELED" || err.name === "CanceledError") return build("request_cancelled");
    if (err.isAxiosError === true) return build("network_error"); // no response at all: offline, DNS, CORS, timeout
    return build("unknown_error");
  }

  const data = response.data;
  const detail = isRecord(data) ? data.detail : undefined;
  const code = codeFromDetail(detail) ?? codeFromStatus(response.status);
  const meta = CHAT_ERROR_TABLE[code];
  const extra: { retryAfterSeconds?: number; duplicate?: ChatErrorInfo["duplicate"] } = {};

  if (meta.retry) extra.retryAfterSeconds = retrySeconds(detail, data, response.headers);

  if (code === "duplicate_request" && isRecord(detail)) {
    const id = detail.message_id;
    if (typeof id === "string" && UUID_RE.test(id)) {
      extra.duplicate = { messageId: id, outcome: normalizeOutcome(typeof detail.outcome === "string" ? detail.outcome : "") };
    }
  }
  return build(code, extra);
}

/** Map anything a chat REST call can throw. Never throws, never logs. */
export function mapChatHttpError(err: unknown): ChatErrorInfo {
  try {
    return mapUnsafe(err);
  } catch {
    return build("unknown_error");
  }
}

/**
 * Map a code that is held in state (the turn reducer keeps codes only, step 6b-6): any code of the table gives its row.
 * Anything else gives the generic row, and the unknown value is not echoed.
 */
export function mapChatErrorCode(code: unknown): ChatErrorInfo {
  if (typeof code === "string" && CODE_RE.test(code) && has(CHAT_ERROR_TABLE, code)) return build(code);
  return build("unknown_error");
}

/** Map the `code` of a stream `error` event (doc section 5.2). Only the code is read; the event message is never used. */
export function mapChatStreamError(code: unknown): ChatErrorInfo {
  if (typeof code === "string" && CODE_RE.test(code) && has(CHAT_ERROR_TABLE, code) && CHAT_ERROR_TABLE[code].stream) return build(code);
  return build("unknown_error");
}

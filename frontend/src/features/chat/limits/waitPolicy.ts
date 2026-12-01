// How long a student waits before Try again (step 6b-9, owner decision 1).
//
// The wait is `retry_after_seconds` from the response body (docs/api/phase6.md section 6), which the error mapper has already read
// (body first, then the Retry-After header where CORS lets us read it, B116, then 30 s). Where the mapper found nothing (a 503 or a
// 500 carries no wait in the contract) this table gives a fixed default per code. The numbers are ours, not the contract's, and are
// written down in docs/phase6-plan.md (6b-9 build record).
import type { ChatErrorInfo } from "../errors/chatErrors.ts";

/** Used when a code has no entry (it should not happen: every code that offers a wait is in the table). */
export const FALLBACK_WAIT_SECONDS = 30;

export const DEFAULT_WAIT_SECONDS: Record<string, number> = {
  // The 429 codes always carry retry_after_seconds in the contract. If one is missing the mapper's 30 s applies before this table
  // is read; these numbers only stand behind a code the mapper gave no wait. This is the ONE table of default waits (6b-10, B150):
// stream/retryDecision.ts reads it too, so the countdown and the retry table cannot disagree.
  chat_rate_limit_exceeded: 30, // questions per minute: the window is a minute
  chat_daily_limit_reached: 30,
  chat_stream_in_progress: 10, // an answer is being written: it ends within the 60 s stream cap
  chat_busy: 30,
  conversation_rate_limit_exceeded: 30,
  rate_limited: 30, // a 429 with no code of ours
  // 503 and 500 before the stream: the contract gives no wait.
  service_unavailable: 60, // the text itself says "in a few minutes"
  internal_error: 15,
};

/**
 * Codes whose limit lasts hours, so a countdown would mislead (step 6b-10): the rolling 24-hour question limit. The student gets the
 * error text ("try again later") and no countdown and no Try again button. The retry RULES (stream/retryDecision.ts) are unchanged.
 */
export const NO_COUNTDOWN_CODES: readonly string[] = ["chat_daily_limit_reached"];

/** Does this code get a countdown before Try again? */
export function hasCountdown(code: string): boolean {
  return !NO_COUNTDOWN_CODES.includes(code);
}

/** Seconds to wait for this error: the server's number when there is one, else the default of its code. */
export function waitSecondsFor(error: ChatErrorInfo | null): number {
  if (error === null) return FALLBACK_WAIT_SECONDS;
  if (typeof error.retryAfterSeconds === "number" && Number.isFinite(error.retryAfterSeconds) && error.retryAfterSeconds > 0) return error.retryAfterSeconds;
  return Object.prototype.hasOwnProperty.call(DEFAULT_WAIT_SECONDS, error.code) ? DEFAULT_WAIT_SECONDS[error.code] : FALLBACK_WAIT_SECONDS;
}

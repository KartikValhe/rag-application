// Pure rules of the question box (step 6b-6). No React, no DOM: the component only wires events to these functions.
import { prepareQuestion, questionLength, QUESTION_MAX_CHARS } from "../api/chatApi.ts";
import { ChatInputError } from "../api/chatClientErrors.ts";

/** The parts of a key event the Enter rule needs. */
export interface EnterKeyInfo {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  /** True while an input method (IME) is composing text. Marathi keyboards compose. */
  isComposing: boolean;
  keyCode: number;
}

export interface EnterContext {
  /** A touch device: Enter makes a newline and the Send button sends. */
  touch: boolean;
  /** The component saw compositionstart and no compositionend yet. */
  composing: boolean;
}

/** "send": send now and cancel the key. "default": leave the key to the browser (a newline, or the IME confirming a word). */
export type EnterDecision = "send" | "default";

/**
 * Enter sends on a hardware keyboard, Shift+Enter is a newline, Enter on a touch device is a newline.
 * NEVER send while an input method is composing: three signals are checked, because browsers disagree. Chrome sets isComposing
 * on the Enter that confirms a word; Safari fires compositionend first and then sends keyCode 229; some keyboards only give
 * the composition events.
 */
export function decideEnter(event: EnterKeyInfo, context: EnterContext): EnterDecision {
  if (event.key !== "Enter") return "default";
  if (event.isComposing || context.composing || event.keyCode === 229) return "default";
  if (context.touch) return "default";
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return "default";
  return "send";
}

export interface QuestionStatus {
  /** Characters of the cleaned question (white space collapsed and trimmed), counted as a person counts them. */
  count: number;
  limit: number;
  empty: boolean;
  tooLong: boolean;
  /** The cleaned question to send, or null when it cannot be sent. */
  prepared: string | null;
  /** The code the error table knows, for the text to show (never typed here). */
  errorCode: "invalid_message" | "message_too_long" | null;
}

/** The counter, the limit and the send rule in one place: prepareQuestion decides, questionLength counts. */
export function questionStatus(text: string): QuestionStatus {
  const count = questionLength(text);
  try {
    return { count, limit: QUESTION_MAX_CHARS, empty: false, tooLong: false, prepared: prepareQuestion(text), errorCode: null };
  } catch (err) {
    const tooLong = err instanceof ChatInputError && err.code === "message_too_long";
    return {
      count,
      limit: QUESTION_MAX_CHARS,
      empty: !tooLong,
      tooLong,
      prepared: null,
      errorCode: tooLong ? "message_too_long" : "invalid_message",
    };
  }
}

/**
 * The character counter shows only when the text is at or above 80% of the limit, or over it (step 6b-13). Below that a number would
 * only be noise. Integer arithmetic, so 400 of 500 is exactly on the line.
 */
export function showCounter(status: QuestionStatus): boolean {
  return status.count * 5 >= status.limit * 4;
}

/** Send is possible only for a valid question, when sending is enabled, and not while a turn is running. */
export function canSendQuestion(status: QuestionStatus, state: { busy: boolean; enabled: boolean }): boolean {
  return status.prepared !== null && state.enabled && !state.busy;
}

/** How long after a send from the box a pointer tap on Stop is ignored (step 6b-12b). */
export const STOP_GUARD_MS = 400;

/**
 * Stop takes the place of Send, so the second tap of a quick double tap on Send lands on Stop. It must not stop the answer that the
 * first tap just started. A pointer tap is ignored when it is the second click of a double click (detail 2 or more, as before), or
 * when it comes less than STOP_GUARD_MS after the send from this box (a slow double tap, or two first clicks). A keyboard press
 * (detail 0) is never ignored, and neither is a tap when this box did not start the turn (`sentAtMs` is null), so a deliberate Stop
 * always works. A clock that went backwards (`nowMs` before `sentAtMs`) does not lock Stop.
 */
export function stopTapIgnored(tap: { detail: number; sentAtMs: number | null; nowMs: number }): boolean {
  if (tap.detail >= 2) return true;
  if (tap.detail === 0 || tap.sentAtMs === null) return false;
  const elapsed = tap.nowMs - tap.sentAtMs;
  return elapsed >= 0 && elapsed < STOP_GUARD_MS;
}

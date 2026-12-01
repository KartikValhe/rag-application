// Pure reducer for one chat turn: no I/O, no clock, no randomness.
// Contract: docs/api/phase6.md sections 4 and 11 (replace, error, no done, abort).
import { normalizeLanguage, normalizeOutcome } from "../api/chatSchemas.ts";
import type { TurnAction, TurnState } from "./types.ts";

// The server stops an answer at 8,000 characters (chat_stream_filter.MAX_ANSWER_CHARS; the contract does not
// state this number). The client allows twice that before it stops growing the text.
export const MAX_ANSWER_CHARS = 16_000;

export const initialTurnState: TurnState = {
  phase: "idle",
  clientRequestId: null,
  messageId: null,
  userMessageId: null,
  route: null,
  language: null,
  text: "",
  citations: [],
  outcome: null,
  unknownOutcomeNotice: false,
  partial: false,
  tooLong: false,
  replaced: false,
  errorCode: null,
  errorMessage: null,
  errorPosition: null,
  reloadHistory: false,
};

/** Cut to `max` characters without leaving half of a surrogate pair at the end. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

function isActive(s: TurnState): boolean {
  return s.phase === "connecting" || s.phase === "streaming";
}

function protocolError(s: TurnState, code: string, position: number | null): TurnState {
  return {
    ...s,
    phase: "error",
    errorCode: code,
    errorMessage: null,
    errorPosition: position,
    partial: s.text.length > 0,
    reloadHistory: true,
  };
}

function interrupted(s: TurnState, code: string | null): TurnState {
  return { ...s, phase: "interrupted", partial: true, reloadHistory: true, errorCode: code };
}

export function turnReducer(state: TurnState, action: TurnAction): TurnState {
  switch (action.type) {
    case "send":
      if (isActive(state)) return state;
      return { ...initialTurnState, phase: "connecting", clientRequestId: action.clientRequestId };

    case "abort":
      if (!isActive(state)) return state;
      return { ...state, phase: "cancelled", partial: state.phase === "streaming" };

    case "streamEnded":
      return isActive(state) ? interrupted(state, null) : state;

    case "networkError":
      return isActive(state) ? interrupted(state, "network_error") : state;

    case "stall":
      return isActive(state) ? interrupted(state, "stalled") : state;

    case "protocolError":
      return isActive(state) ? protocolError(state, action.code, action.position ?? null) : state;

    case "failed":
      // Nothing was stored for an error before the stream, so the stored row is not the truth: no history reload.
      return isActive(state) ? { ...state, phase: "error", errorCode: action.code, errorMessage: null, partial: false } : state;

    case "event":
      return applyEvent(state, action.event);
  }
}

function applyEvent(state: TurnState, event: Extract<TurnAction, { type: "event" }>["event"]): TurnState {
  if (!isActive(state)) return state;

  if (event.name === "meta") {
    if (state.phase !== "connecting") return state;
    return {
      ...state,
      phase: "streaming",
      messageId: event.data.message_id,
      userMessageId: event.data.user_message_id,
      route: event.data.route,
      language: normalizeLanguage(event.data.language),
    };
  }

  if (event.name === "error") {
    const keepText = event.data.partial;
    return {
      ...state,
      phase: "error",
      text: keepText ? state.text : "",
      citations: [],
      partial: event.data.partial,
      errorCode: event.data.code,
      errorMessage: event.data.message,
    };
  }

  // Everything else needs the stream to have started with meta.
  if (state.phase !== "streaming") return protocolError(state, "protocol_error", null);

  switch (event.name) {
    case "token": {
      if (state.tooLong || state.replaced) return state;
      const room = MAX_ANSWER_CHARS - state.text.length;
      if (event.data.text.length <= room) return { ...state, text: state.text + event.data.text };
      return { ...state, text: state.text + cut(event.data.text, room), tooLong: true };
    }
    case "replace": {
      const over = event.data.text.length > MAX_ANSWER_CHARS;
      const outcome = normalizeOutcome(event.data.outcome);
      return {
        ...state,
        text: cut(event.data.text, MAX_ANSWER_CHARS),
        tooLong: over,
        replaced: true,
        citations: [],
        outcome,
        unknownOutcomeNotice: outcome === "unknown",
      };
    }
    case "citations":
      return { ...state, citations: event.data.items };
    case "done": {
      const outcome = normalizeOutcome(event.data.outcome);
      return {
        ...state,
        phase: "done",
        outcome,
        unknownOutcomeNotice: outcome === "unknown",
        partial: event.data.partial,
      };
    }
  }
}

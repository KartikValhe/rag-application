// Step 6b-13: the pure rule of the "thinking" state. The state shows from Send until the first token and for no longer.
import test from "node:test";
import assert from "node:assert/strict";
import { initialTurnState } from "../turn/reducer.ts";
import type { TurnPhase, TurnState } from "../turn/types.ts";
import { THINKING_SLOW_MS, isThinking } from "../page/thinkingRules.ts";

const state = (over: Partial<TurnState>): TurnState => ({ ...initialTurnState, ...over });

test("thinking from Send (connecting) until the first token, and while the stream is open but still empty", () => {
  assert.equal(isThinking(state({ phase: "connecting" })), true);
  assert.equal(isThinking(state({ phase: "streaming", text: "" })), true, "the meta event arrived, no token yet");
});

test("not thinking once any text is there (the first token), and not after a replace", () => {
  assert.equal(isThinking(state({ phase: "streaming", text: "H" })), false);
  assert.equal(isThinking(state({ phase: "connecting", text: "H" })), false);
  assert.equal(isThinking(state({ phase: "streaming", text: "", replaced: true })), false);
  assert.equal(isThinking(state({ phase: "streaming", text: "Sorry.", replaced: true })), false);
});

test("not thinking in any phase that is not a running one (done, error, Stop, interrupted, idle), with or without text", () => {
  const phases: TurnPhase[] = ["idle", "done", "error", "interrupted", "cancelled"];
  for (const phase of phases) {
    assert.equal(isThinking(state({ phase, text: "" })), false, `${phase} without text`);
    assert.equal(isThinking(state({ phase, text: "x" })), false, `${phase} with text`);
  }
});

test("the quiet extra line comes after 8 seconds", () => {
  assert.equal(THINKING_SLOW_MS, 8000);
});

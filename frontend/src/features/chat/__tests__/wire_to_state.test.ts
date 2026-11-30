import test from "node:test";
import assert from "node:assert/strict";
import { createSseParser } from "../sse/parseSse.ts";
import { initialTurnState, turnReducer } from "../turn/reducer.ts";
import { sseItemToAction } from "../turn/sseToAction.ts";
import type { TurnState } from "../turn/types.ts";
import { installConsoleSpy, recordedStreams, splitAtEveryOffset, sse, toBytes } from "./chunking.ts";

/** Drive one turn from wire chunks the way the stream client will: parse, validate, reduce, then streamEnded. */
function playTurn(chunks: Uint8Array[], opts: { endWithStreamEnded?: boolean } = {}): TurnState {
  const parser = createSseParser();
  let state = turnReducer(initialTurnState, { type: "send", clientRequestId: "req-1" });
  for (const chunk of chunks) {
    for (const item of parser.push(chunk)) state = turnReducer(state, sseItemToAction(item));
  }
  parser.end();
  if (opts.endWithStreamEnded !== false) state = turnReducer(state, { type: "streamEnded" });
  return state;
}

const streams = recordedStreams();

test("recorded answered stream ends as a done answer with two citations", () => {
  const s = playTurn([toBytes(streams.answered)]);
  assert.equal(s.phase, "done");
  assert.equal(s.text, "A prop is an input [S1] and state is local [S2].");
  assert.equal(s.outcome, "answered");
  assert.deepEqual(s.citations.map((c) => c.label), ["S1", "S2"]);
  assert.equal(s.language, "en");
  assert.equal(s.partial, false);
});

test("recorded replace stream shows only the refusal; the retracted text is nowhere in the state", () => {
  const s = playTurn([toBytes(streams.replace)]);
  assert.equal(s.phase, "done");
  assert.equal(s.text, "I couldn't find this in your class material. Try asking in a different way, or ask your teacher.");
  assert.equal(s.outcome, "no_valid_citations");
  assert.ok(!JSON.stringify(s).includes("Props are inputs"));
  assert.ok(!JSON.stringify(s).includes("Nothing cited"));
});

test("recorded error stream keeps the partial text and the error code", () => {
  const s = playTurn([toBytes(streams.error)]);
  assert.equal(s.phase, "error");
  assert.equal(s.partial, true);
  assert.equal(s.text, "Props are inputs [S1]");
  assert.equal(s.errorCode, "stream_interrupted");
});

test("the same final state for a split at every byte offset", () => {
  for (const wire of Object.values(streams)) {
    const whole = playTurn([toBytes(wire)]);
    for (const [a, b] of splitAtEveryOffset(wire)) assert.deepEqual(playTurn([a, b]), whole);
  }
});

test("a stream cut before done or error ends as interrupted", () => {
  const cut = streams.answered.slice(0, streams.answered.indexOf("event: citations"));
  const s = playTurn([toBytes(cut)]);
  assert.equal(s.phase, "interrupted");
  assert.equal(s.reloadHistory, true);
  assert.equal(s.text, "A prop is an input [S1] and state is local [S2].");
});

test("a truncated answer and a schedule answer (hand-built streams)", () => {
  const trunc =
    sse("meta", { message_id: "m", user_message_id: "u", route: "rag", language: "mr" }) +
    sse("token", { text: "उत्तर [S1]" }) +
    sse("done", { outcome: "truncated", partial: false, usage: { prompt_tokens: 1, completion_tokens: 1, estimated: true }, latency_ms: { first_token: 1, total: 1 } });
  const t = playTurn([toBytes(trunc)]);
  assert.equal(t.outcome, "truncated");
  assert.equal(t.language, "mr");
  const sched =
    sse("meta", { message_id: "m", user_message_id: "u", route: "schedule", language: "en" }) +
    sse("token", { text: "Your next lecture is Maths." }) +
    sse("done", { outcome: "schedule_answered", partial: false, usage: { prompt_tokens: 0, completion_tokens: 0, estimated: false }, latency_ms: { first_token: 1, total: 1 } });
  const s = playTurn([toBytes(sched)]);
  assert.equal(s.route, "schedule");
  assert.equal(s.outcome, "schedule_answered");
  assert.deepEqual(s.citations, []);
});

test("bad JSON, a schema mismatch and an oversized event end the turn as a protocol error without leaking text", () => {
  const canary = "CANARY-5d2e-student-question";
  const meta = sse("meta", { message_id: "m", user_message_id: "u", route: "rag", language: "en" });
  const cases: Array<[string, string, string]> = [
    ["bad_json", meta + `event: token\ndata: {"text":"${canary}\n\n`, "bad_json"],
    ["schema", meta + sse("token", { text: 5, canary }), "schema_mismatch"],
    ["too_large", meta + `event: token\ndata: {"text":"${"z".repeat(300_000)}${canary}"}\n\n`, "event_too_large"],
  ];
  for (const [label, wire, code] of cases) {
    const spy = installConsoleSpy();
    const s = playTurn([toBytes(wire)]);
    spy.restore();
    assert.equal(s.phase, "error", label);
    assert.equal(s.errorCode, code, label);
    assert.equal(spy.calls.length, 0, label);
    assert.ok(!JSON.stringify(s).includes(canary), `${label}: no payload text in the state`);
  }
});

test("an unknown event in the middle changes nothing", () => {
  const wire = streams.answered.replace("event: citations", "event: debug_trace\ndata: {\"x\":1}\n\nevent: citations");
  assert.deepEqual(playTurn([toBytes(wire)]), playTurn([toBytes(streams.answered)]));
});

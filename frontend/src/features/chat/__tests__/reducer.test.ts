import test from "node:test";
import assert from "node:assert/strict";
import { initialTurnState, MAX_ANSWER_CHARS, turnReducer } from "../turn/reducer.ts";
import type { TurnAction, TurnState } from "../turn/types.ts";
import { installConsoleSpy } from "./chunking.ts";

const REQ = "0b6d3f0e-4a47-4e53-9d8f-6c4d7f2d9b11";
const META = { message_id: "m-1", user_message_id: "u-1", route: "rag", language: "en" };
const CIT = (label: string) => ({
  label,
  document_title: "Doc",
  location_kind: "page",
  page_start: 1,
  page_end: 1,
  heading_path: "H",
  snippet: "snippet text",
});
const DONE = (outcome = "answered", partial = false) => ({
  outcome,
  partial,
  usage: { prompt_tokens: 1, completion_tokens: 1, estimated: false },
  latency_ms: { first_token: 1, total: 2 },
});

const send: TurnAction = { type: "send", clientRequestId: REQ };
const meta = (over = {}): TurnAction => ({ type: "event", event: { name: "meta", data: { ...META, ...over } } });
const token = (text: string): TurnAction => ({ type: "event", event: { name: "token", data: { text } } });
const replace = (text: string, outcome = "no_valid_citations"): TurnAction => ({ type: "event", event: { name: "replace", data: { text, outcome } } });
const citations = (...labels: string[]): TurnAction => ({ type: "event", event: { name: "citations", data: { items: labels.map(CIT) } } });
const error = (code: string, partial: boolean, message = "Fixed text."): TurnAction => ({ type: "event", event: { name: "error", data: { code, message, partial } } });
const done = (outcome = "answered"): TurnAction => ({ type: "event", event: { name: "done", data: DONE(outcome) } });

function run(...actions: TurnAction[]): TurnState {
  return actions.reduce(turnReducer, initialTurnState);
}

test("initial state is idle and empty", () => {
  assert.equal(initialTurnState.phase, "idle");
  assert.equal(initialTurnState.text, "");
  assert.deepEqual(initialTurnState.citations, []);
  assert.equal(initialTurnState.outcome, null);
});

test("send moves to connecting and stores the client_request_id as given", () => {
  const s = run(send);
  assert.equal(s.phase, "connecting");
  assert.equal(s.clientRequestId, REQ);
  assert.equal(run({ type: "send", clientRequestId: "not-a-uuid" }).clientRequestId, "not-a-uuid");
});

test("meta, tokens, citations, done", () => {
  const s = run(send, meta({ language: "mr", route: "rag" }), token("A prop"), token(" is [S1]"), citations("S1"), done());
  assert.equal(s.phase, "done");
  assert.equal(s.text, "A prop is [S1]");
  assert.equal(s.outcome, "answered");
  assert.equal(s.language, "mr");
  assert.equal(s.route, "rag");
  assert.equal(s.messageId, "m-1");
  assert.equal(s.userMessageId, "u-1");
  assert.equal(s.partial, false);
  assert.equal(s.citations.length, 1);
  assert.equal(s.unknownOutcomeNotice, false);
  assert.equal(s.clientRequestId, REQ);
});

test("meta moves connecting to streaming", () => {
  const s = run(send, meta());
  assert.equal(s.phase, "streaming");
  assert.equal(s.text, "");
});

test("replace swaps the whole text in one update: before tokens, after tokens, with no tokens", () => {
  const OLD = "OLD-SECRET-TEXT [S9]";
  const cases: Array<[string, TurnAction[]]> = [
    ["after tokens", [send, meta(), token("OLD-SECRET"), token("-TEXT [S9]"), replace("Refusal."), done("no_valid_citations")]],
    ["before tokens", [send, meta(), replace("Refusal."), done("no_valid_citations")]],
    ["no tokens at all", [send, meta(), replace("Refusal."), done("no_valid_citations")]],
  ];
  for (const [label, actions] of cases) {
    const s = run(...actions);
    assert.equal(s.text, "Refusal.", label);
    assert.equal(s.outcome, "no_valid_citations", label);
    assert.equal(s.phase, "done", label);
    assert.ok(!JSON.stringify(s).includes("OLD-SECRET"), `${label}: old text must not survive anywhere in the state`);
  }
  // One update: the step right after replace already has only the new text.
  const mid = run(send, meta(), token(OLD), replace("Refusal."));
  assert.equal(mid.text, "Refusal.");
  assert.equal(mid.phase, "streaming");
  assert.ok(!JSON.stringify(mid).includes("OLD-SECRET"));
});

test("replace drops citations that came before it and ignores tokens after it", () => {
  const s = run(send, meta(), token("x"), citations("S1"), replace("Refusal."), token(" more"), done("no_valid_citations"));
  assert.equal(s.text, "Refusal.");
  assert.deepEqual(s.citations, []);
});

test("a second replace swaps again (the last one is the final text)", () => {
  const s = run(send, meta(), token("a"), replace("first"), replace("second"), done("no_valid_citations"));
  assert.equal(s.text, "second");
  assert.ok(!JSON.stringify(s).includes("first"));
});

test("error after meta, with partial true keeps the text and with partial false drops it", () => {
  const p = run(send, meta(), token("Props are"), token(" inputs [S1]"), error("stream_interrupted", true, "The answer was interrupted."));
  assert.equal(p.phase, "error");
  assert.equal(p.partial, true);
  assert.equal(p.text, "Props are inputs [S1]");
  assert.equal(p.errorCode, "stream_interrupted");
  assert.equal("errorMessage" in p, false, "the server message is not kept (B140)");
  assert.ok(!JSON.stringify(p).includes("The answer was interrupted."));

  const f = run(send, meta(), token("stray"), error("search_unavailable", false));
  assert.equal(f.phase, "error");
  assert.equal(f.partial, false);
  assert.equal(f.text, "");
  assert.ok(!JSON.stringify(f).includes("stray"));
  assert.equal(f.errorCode, "search_unavailable");
});

test("error before meta is accepted as an error", () => {
  const s = run(send, error("internal_error", false));
  assert.equal(s.phase, "error");
  assert.equal(s.errorCode, "internal_error");
});

test("events after done or error are ignored; a second meta is ignored", () => {
  const finished = run(send, meta(), token("a"), done());
  const failed = run(send, meta(), token("a"), error("internal_error", true));
  const late: TurnAction[] = [
    token("late"),
    replace("late"),
    citations("S1"),
    meta({ message_id: "other" }),
    done("truncated"),
    error("x", false),
    { type: "streamEnded" },
    { type: "abort" },
    { type: "networkError" },
    { type: "stall" },
    { type: "protocolError", code: "bad_json" },
  ];
  for (const a of late) {
    assert.equal(turnReducer(finished, a), finished, `after done: ${JSON.stringify(a)}`);
    assert.equal(turnReducer(failed, a), failed, `after error: ${JSON.stringify(a)}`);
  }
  const streaming = run(send, meta(), token("a"));
  assert.equal(turnReducer(streaming, meta({ message_id: "other", language: "mr" })), streaming);
});

test("tokens, replace, citations and done before meta are a protocol error", () => {
  for (const a of [token("x"), replace("x"), citations("S1"), done()]) {
    const s = run(send, a);
    assert.equal(s.phase, "error", JSON.stringify(a));
    assert.equal(s.errorCode, "protocol_error");
    assert.equal(s.text, "");
  }
});

test("events while idle are ignored", () => {
  for (const a of [meta(), token("x"), done(), error("e", false), { type: "streamEnded" } as TurnAction, { type: "abort" } as TurnAction]) {
    assert.equal(turnReducer(initialTurnState, a), initialTurnState);
  }
});

test("abort before meta and mid-stream", () => {
  const before = run(send, { type: "abort" });
  assert.equal(before.phase, "cancelled");
  assert.equal(before.text, "");
  assert.equal(before.partial, false);
  assert.equal(before.clientRequestId, REQ);

  const mid = run(send, meta(), token("half an ans"), { type: "abort" });
  assert.equal(mid.phase, "cancelled");
  assert.equal(mid.text, "half an ans");
  assert.equal(mid.partial, true);
  assert.equal(mid.messageId, "m-1");
  // Late server events after the abort do not change it.
  assert.equal(turnReducer(mid, token("more")), mid);
  assert.equal(turnReducer(mid, done()), mid);
});

test("a stream that ends with no done or error is interrupted (reload history)", () => {
  const mid = run(send, meta(), token("abc"), { type: "streamEnded" });
  assert.equal(mid.phase, "interrupted");
  assert.equal(mid.reloadHistory, true);
  assert.equal(mid.partial, true);
  assert.equal(mid.text, "abc");
  const noMeta = run(send, { type: "streamEnded" });
  assert.equal(noMeta.phase, "interrupted");
  assert.equal(noMeta.reloadHistory, true);
  assert.equal(noMeta.messageId, null);
});

test("network error and stall end the turn as interrupted with their own code", () => {
  for (const [type, code] of [["networkError", "network_error"], ["stall", "stalled"]] as const) {
    const s = run(send, meta(), token("t"), { type });
    assert.equal(s.phase, "interrupted");
    assert.equal(s.errorCode, code);
    assert.equal(s.reloadHistory, true);
    assert.equal(s.text, "t");
    const early = run(send, { type });
    assert.equal(early.phase, "interrupted");
    assert.equal(early.errorCode, code);
  }
});

test("protocol error ends the turn as an error with a code and a position only", () => {
  const s = run(send, meta(), token("t"), { type: "protocolError", code: "bad_json", position: 4 });
  assert.equal(s.phase, "error");
  assert.equal(s.errorCode, "bad_json");
  assert.equal(s.errorPosition, 4);
  assert.equal("errorMessage" in s, false);
  assert.equal(s.reloadHistory, true);
  const early = run(send, { type: "protocolError", code: "event_too_large" });
  assert.equal(early.phase, "error");
  assert.equal(early.errorPosition, null);
});

test("an unknown outcome becomes a plain answer plus a generic notice flag, never a crash", () => {
  const s = run(send, meta(), token("text [S1]"), citations("S1"), done("brand_new_outcome"));
  assert.equal(s.phase, "done");
  assert.equal(s.outcome, "unknown");
  assert.equal(s.unknownOutcomeNotice, true);
  assert.equal(s.text, "text [S1]");
  assert.ok(!JSON.stringify(s).includes("brand_new_outcome"));
  const r = run(send, meta(), replace("fixed", "also_new"));
  assert.equal(r.outcome, "unknown");
  assert.equal(r.unknownOutcomeNotice, true);
  const known = run(send, meta(), token("x"), done("truncated"));
  assert.equal(known.outcome, "truncated");
  assert.equal(known.unknownOutcomeNotice, false);
});

test("done outcome wins over the replace outcome", () => {
  const s = run(send, meta(), replace("r", "refused_by_model"), done("no_valid_citations"));
  assert.equal(s.outcome, "no_valid_citations");
});

test("citations whose label is not in the text are kept (linking is a later step)", () => {
  const s = run(send, meta(), token("no labels here"), citations("S1", "S2"), done());
  assert.deepEqual(s.citations.map((c) => c.label), ["S1", "S2"]);
  assert.equal(s.text, "no labels here");
});

test("the answer length is capped: the state says too long and stops growing", () => {
  assert.ok(MAX_ANSWER_CHARS >= 8000, "at least the server cap");
  const chunk = "x".repeat(1000);
  let s = run(send, meta());
  for (let i = 0; i < MAX_ANSWER_CHARS / 1000 + 5; i++) s = turnReducer(s, token(chunk));
  assert.equal(s.tooLong, true);
  assert.equal(s.text.length, MAX_ANSWER_CHARS);
  const frozen = s.text;
  s = turnReducer(s, token("more"));
  assert.equal(s.text, frozen);
  s = turnReducer(s, done());
  assert.equal(s.phase, "done");
  assert.equal(s.text, frozen);
  assert.equal(s.tooLong, true);
});

test("the cap does not split a surrogate pair, and a replace recomputes the flag", () => {
  let s = run(send, meta(), token("a".repeat(MAX_ANSWER_CHARS - 1)));
  s = turnReducer(s, token("😀"));
  assert.equal(s.tooLong, true);
  assert.equal(s.text.length, MAX_ANSWER_CHARS - 1);
  assert.ok(!/[\uD800-\uDBFF]$/.test(s.text));
  s = turnReducer(s, replace("short"));
  assert.equal(s.tooLong, false);
  assert.equal(s.text, "short");
  const big = run(send, meta(), replace("y".repeat(MAX_ANSWER_CHARS + 50)));
  assert.equal(big.tooLong, true);
  assert.equal(big.text.length, MAX_ANSWER_CHARS);
});

test("send again after a finished turn resets everything; send while active is ignored", () => {
  const first = run(send, meta(), token("old answer"), citations("S1"), done());
  const second = turnReducer(first, { type: "send", clientRequestId: "new-id" });
  assert.equal(second.phase, "connecting");
  assert.equal(second.clientRequestId, "new-id");
  assert.equal(second.text, "");
  assert.deepEqual(second.citations, []);
  assert.equal(second.messageId, null);
  assert.ok(!JSON.stringify(second).includes("old answer"));
  for (const from of [run(send), run(send, meta(), token("a"))]) {
    assert.equal(turnReducer(from, { type: "send", clientRequestId: "another" }), from);
  }
  for (const end of [
    run(send, { type: "abort" }),
    run(send, meta(), { type: "streamEnded" }),
    run(send, error("internal_error", false)),
  ]) {
    assert.equal(turnReducer(end, { type: "send", clientRequestId: "n" }).phase, "connecting");
  }
});

test("the reducer is pure: it does not change its input and logs nothing", () => {
  const spy = installConsoleSpy();
  const before = run(send, meta(), token("abc"), citations("S1"));
  const snapshot = JSON.stringify(before);
  turnReducer(before, token("def"));
  turnReducer(before, replace("zzz"));
  turnReducer(before, done());
  turnReducer(before, { type: "abort" });
  spy.restore();
  assert.equal(JSON.stringify(before), snapshot);
  assert.equal(spy.calls.length, 0);
});

test("a table of every phase transition for every action never throws and always yields a known phase", () => {
  const phases = ["idle", "connecting", "streaming", "done", "error", "interrupted", "cancelled"];
  const states = [
    initialTurnState,
    run(send),
    run(send, meta(), token("a")),
    run(send, meta(), done()),
    run(send, error("e", true)),
    run(send, { type: "streamEnded" }),
    run(send, { type: "abort" }),
  ];
  const actions: TurnAction[] = [
    send,
    meta(),
    token("t"),
    replace("r"),
    citations("S1"),
    error("c", true),
    done(),
    { type: "abort" },
    { type: "streamEnded" },
    { type: "networkError" },
    { type: "stall" },
    { type: "protocolError", code: "bad_json", position: 0 },
  ];
  for (const s of states) {
    for (const a of actions) {
      const next = turnReducer(s, a);
      assert.ok(phases.includes(next.phase));
    }
  }
});

// ---- step 6b-7: "failed" (an error before the stream: the controller maps it, the reducer keeps a code only) ----

test("failed: an active turn becomes an error with the code and no server text", () => {
  const sent = turnReducer(initialTurnState, { type: "send", clientRequestId: "id-1" });
  const s = turnReducer(sent, { type: "failed", code: "chat_rate_limit_exceeded" });
  assert.equal(s.phase, "error");
  assert.equal(s.errorCode, "chat_rate_limit_exceeded");
  assert.equal("errorMessage" in s, false);
  assert.equal(s.clientRequestId, "id-1", "the id of the first try is kept for a resend");
  assert.equal(s.text, "");
  assert.equal(s.partial, false);
});

test("failed: ignored when no turn is active", () => {
  assert.equal(turnReducer(initialTurnState, { type: "failed", code: "not_found" }), initialTurnState);
});

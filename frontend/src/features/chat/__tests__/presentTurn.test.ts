// Step 6b-7: what the student sees and which buttons are offered, as a pure function of the turn state and how it ended.
import test from "node:test";
import assert from "node:assert/strict";
import { initialTurnState, turnReducer } from "../turn/reducer.ts";
import type { TurnAction, TurnState } from "../turn/types.ts";
import { mapChatErrorCode } from "../errors/chatErrors.ts";
import { endFromError, endStopped, endFromResult, noticeLabelKey, presentTurn, type NoticeKind } from "../turn/presentTurn.ts";
import { decideRetry } from "../stream/retryDecision.ts";
import { KNOWN_OUTCOMES } from "../api/chatSchemas.ts";
import { en } from "../i18n/en.ts";
import { mr } from "../i18n/mr.ts";

const run = (...actions: TurnAction[]): TurnState => actions.reduce(turnReducer, initialTurnState);
const meta = (): TurnAction => ({ type: "event", event: { name: "meta", data: { message_id: "m", user_message_id: "u", route: "rag", language: "en" } } });
const token = (text: string): TurnAction => ({ type: "event", event: { name: "token", data: { text } } });
const done = (outcome: string): TurnAction => ({
  type: "event",
  event: { name: "done", data: { outcome, partial: false, usage: { prompt_tokens: 1, completion_tokens: 1, estimated: false }, latency_ms: { first_token: 1, total: 1 } } },
});
const send: TurnAction = { type: "send", clientRequestId: "id-1" };

test("idle: nothing", () => {
  assert.deepEqual(presentTurn(initialTurnState, null), { notice: null, problem: null, offers: { stop: false, retry: false, askAgain: false } });
});

test("connecting and streaming: only Stop", () => {
  for (const state of [run(send), run(send, meta(), token("a"))]) {
    assert.deepEqual(presentTurn(state, null), { notice: null, problem: null, offers: { stop: true, retry: false, askAgain: false } });
  }
});

test("the notice of every known outcome (done)", () => {
  const want: Record<string, NoticeKind | null> = {
    pending: null,
    answered: null,
    truncated: "truncated",
    not_found: "refused",
    refused_by_model: "refused",
    no_valid_citations: "refused",
    fallback_retrieval_only: "passages_only",
    budget_retrieval_only: "passages_only",
    schedule_answered: "schedule",
    schedule_no_timetable: null,
    clarify: null,
    interrupted: null,
    cancelled: null,
    blocked_leak: null,
    error: null,
  };
  assert.deepEqual(Object.keys(want).sort(), [...KNOWN_OUTCOMES].sort(), "the table covers every known outcome");
  for (const [outcome, notice] of Object.entries(want)) {
    const p = presentTurn(run(send, meta(), token("x"), done(outcome)), null);
    assert.equal(p.notice, notice, outcome);
    assert.equal(p.problem, null, outcome);
  }
});

test("an outcome this client does not know gets the generic notice, never an error", () => {
  const p = presentTurn(run(send, meta(), token("x"), done("brand_new")), null);
  assert.equal(p.notice, "unknown_outcome");
  assert.equal(p.problem, null);
});

test("not_found is a refusal with Ask again (new id), never an error problem", () => {
  const p = presentTurn(run(send, meta(), token("fixed text"), done("not_found")), null);
  assert.deepEqual(p, { notice: "refused", problem: null, offers: { stop: false, retry: false, askAgain: true } });
});

test("a refusal after a replace keeps the notice of the final outcome", () => {
  const replaced = run(
    send,
    meta(),
    token("model text"),
    { type: "event", event: { name: "replace", data: { text: "fixed refusal", outcome: "refused_by_model" } } },
    done("refused_by_model"),
  );
  assert.equal(presentTurn(replaced, null).notice, "refused");
});

test("Stop: interrupted notice, Ask again only, never Retry", () => {
  const state = run(send, meta(), token("part"), { type: "abort" });
  assert.deepEqual(presentTurn(state, endStopped()), { notice: "interrupted", problem: null, offers: { stop: false, retry: false, askAgain: true } });
  assert.deepEqual(presentTurn(state, null).offers, { stop: false, retry: false, askAgain: true });
});

test("after Stop the same-id resend is never offered, even if a decision said so (a resend would be a 409)", () => {
  const state = run(send, meta(), token("part"), { type: "abort" });
  const wrong = { kind: "cancelled" as const, error: null, decision: decideRetry({ kind: "abort_then_resend" }) };
  assert.equal(wrong.decision.clientRequestId, "reuse", "the table row itself says reuse: the presenter must not offer it");
  assert.equal(presentTurn(state, wrong).offers.retry, false);
});

test("a stream that ended or stalled: interrupted notice and Ask again", () => {
  for (const action of [{ type: "streamEnded" }, { type: "stall" }] as TurnAction[]) {
    const p = presentTurn(run(send, meta(), token("part"), action), null);
    assert.equal(p.notice, "interrupted");
    assert.equal(p.offers.askAgain, true);
    assert.equal(p.offers.retry, false);
  }
});

test("the connection died before any response: connection text and Retry (same id)", () => {
  const p = presentTurn(run(send, { type: "networkError" }), null);
  assert.equal(p.problem?.code, "network_error");
  assert.deepEqual(p.offers, { stop: false, retry: true, askAgain: false });
});

test("state-only fallback: stream codes ask again, HTTP wait codes retry, edit codes and chat_disabled offer nothing", () => {
  const error = (code: string, partial = false): TurnState =>
    run(send, meta(), { type: "event", event: { name: "error", data: { code, message: "SENTINEL", partial } } });
  assert.deepEqual(presentTurn(error("answer_unavailable"), null).offers, { stop: false, retry: false, askAgain: true });
  assert.equal(presentTurn(error("answer_unavailable"), null).problem?.code, "answer_unavailable");
  const failed = (code: string): TurnState => run(send, { type: "failed", code });
  assert.deepEqual(presentTurn(failed("chat_rate_limit_exceeded"), null).offers, { stop: false, retry: true, askAgain: false });
  assert.deepEqual(presentTurn(failed("invalid_message"), null).offers, { stop: false, retry: false, askAgain: false });
  assert.deepEqual(presentTurn(failed("chat_disabled"), null).offers, { stop: false, retry: false, askAgain: false });
  assert.equal(presentTurn(failed("duplicate_request"), null).notice, "duplicate");
  assert.equal(presentTurn(failed("duplicate_request"), null).problem, null);
});

test("a code the table does not know shows the generic problem, never the code itself", () => {
  const p = presentTurn(run(send, { type: "failed", code: "weird_SENTINEL" }), null);
  assert.equal(p.problem?.code, "unknown_error");
  assert.doesNotMatch(JSON.stringify(p), /SENTINEL/);
});

test("endFromError (a failed conversation create) offers Retry for a wait code only", () => {
  const state = run(send, { type: "failed", code: "conversation_rate_limit_exceeded" });
  assert.equal(presentTurn(state, endFromError(mapChatErrorCode("conversation_rate_limit_exceeded"))).offers.retry, true);
  assert.equal(presentTurn(run(send, { type: "failed", code: "not_found" }), endFromError(mapChatErrorCode("not_found"))).offers.retry, false);
});

test("endFromResult follows decisionForResult: auth_expired offers nothing", () => {
  const end = endFromResult({ kind: "auth_expired", clientRequestId: "id-1", requestId: null });
  const p = presentTurn(run(send, { type: "failed", code: "invalid_token" }), end);
  assert.equal(p.problem?.code, "invalid_token");
  assert.deepEqual(p.offers, { stop: false, retry: false, askAgain: false });
});

test("every notice has a label in both languages", () => {
  const kinds: NoticeKind[] = ["truncated", "passages_only", "refused", "schedule", "interrupted", "unknown_outcome", "duplicate"];
  for (const kind of kinds) {
    const key = noticeLabelKey(kind);
    assert.ok(en[key] && en[key].length > 0, kind);
    assert.ok(mr[key] && mr[key].length > 0, kind);
  }
});

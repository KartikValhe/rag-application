// Step 6b-7: the turn store (the logic behind useChatTurnController) driven by synthetic streams from the contract.
// The REAL stream client runs over a fake fetch and a manual clock. No network, no backend, no provider.
import test from "node:test";
import assert from "node:assert/strict";
import { CONVERSATION_ID, TOKEN_CANARY, NEW_TOKEN_CANARY, detail, jsonResponse, openStream, settle } from "./streamHarness.ts";
import { CITATIONS, errorStream, FALLBACK_SENTENCE, REFUSAL_TEXT, SERVER_MESSAGE_SENTINEL, STREAM_ERROR_CODES, STREAMS, wire } from "./chatStreams.ts";
import { installConsoleSpy } from "./chunking.ts";
import { makeTurnRig, SCOPE, streamOf, until, untilIdle, type TurnRig } from "./turnRig.ts";
import type { NoticeKind } from "../turn/presentTurn.ts";
import { POLL_CAP_MS } from "../controller/pendingPoller.ts";

const QUESTION = "What is a prop in React?";
const ANSWERED = streamOf(STREAMS.answered);

function send(rig: TurnRig, question = QUESTION): void {
  rig.store.send(question, SCOPE);
}

interface Expect {
  phase: string;
  text?: string;
  outcome?: string | null;
  notice: NoticeKind | null;
  problem: string | null;
  retry: boolean;
  askAgain: boolean;
}

function check(rig: TurnRig, want: Expect): void {
  const snap = rig.store.getSnapshot();
  assert.equal(snap.state.phase, want.phase, "phase");
  if (want.text !== undefined) assert.equal(snap.state.text, want.text, "text");
  if (want.outcome !== undefined) assert.equal(snap.state.outcome, want.outcome, "outcome");
  assert.equal(snap.presentation.notice, want.notice, "notice");
  assert.equal(snap.presentation.problem?.code ?? null, want.problem, "problem code");
  assert.equal(snap.presentation.offers.retry, want.retry, "retry offered");
  assert.equal(snap.presentation.offers.askAgain, want.askAgain, "ask again offered");
  assert.equal(snap.presentation.offers.stop, false, "stop is for a running turn only");
}

// What the student ends up with, by outcome (contract 4.5).
const OUTCOME_TABLE: Array<{ name: string; script: string[]; text: string; outcome: string; notice: NoticeKind | null; askAgain: boolean; citations: number }> = [
  { name: "answered", script: STREAMS.answered, text: "A prop is an input [S1] and state is local [S2].", outcome: "answered", notice: null, askAgain: false, citations: 2 },
  { name: "not_found", script: STREAMS.not_found, text: REFUSAL_TEXT, outcome: "not_found", notice: "refused", askAgain: true, citations: 0 },
  { name: "refused_by_model (after a replace)", script: STREAMS.refused_by_model, text: REFUSAL_TEXT, outcome: "refused_by_model", notice: "refused", askAgain: true, citations: 0 },
  { name: "no_valid_citations (after a replace)", script: STREAMS.no_valid_citations, text: REFUSAL_TEXT, outcome: "no_valid_citations", notice: "refused", askAgain: true, citations: 0 },
  { name: "fallback_retrieval_only", script: STREAMS.fallback_retrieval_only, text: FALLBACK_SENTENCE, outcome: "fallback_retrieval_only", notice: "passages_only", askAgain: false, citations: 2 },
  { name: "budget_retrieval_only", script: STREAMS.budget_retrieval_only, text: FALLBACK_SENTENCE, outcome: "budget_retrieval_only", notice: "passages_only", askAgain: false, citations: 2 },
  { name: "truncated", script: STREAMS.truncated, text: "A long answer that stops here [S1]", outcome: "truncated", notice: "truncated", askAgain: false, citations: 2 },
  { name: "schedule_answered", script: STREAMS.schedule_answered, text: "Your next lecture is Mathematics at 10:00.", outcome: "schedule_answered", notice: "schedule", askAgain: false, citations: 0 },
  { name: "schedule_no_timetable", script: STREAMS.schedule_no_timetable, text: "There is no timetable for your class yet.", outcome: "schedule_no_timetable", notice: null, askAgain: false, citations: 0 },
  { name: "clarify", script: STREAMS.clarify, text: "Do you mean today or this week?", outcome: "clarify", notice: null, askAgain: false, citations: 0 },
  { name: "an outcome this client does not know", script: STREAMS.unknown_outcome, text: "An answer.", outcome: "unknown", notice: "unknown_outcome", askAgain: false, citations: 0 },
];

for (const row of OUTCOME_TABLE) {
  test(`outcome ${row.name}: final state, notice and buttons`, async () => {
    const rig = makeTurnRig({ responders: [streamOf(row.script), ANSWERED] });
    send(rig);
    await untilIdle(rig);
    check(rig, { phase: "done", text: row.text, outcome: row.outcome, notice: row.notice, problem: null, retry: false, askAgain: row.askAgain });
    assert.equal(rig.store.getSnapshot().state.citations.length, row.citations, "citations are kept in state");
    if (row.citations > 0) assert.deepEqual(rig.store.getSnapshot().state.citations, CITATIONS);
    // "not_found" is a refusal the server wrote, not an error of ours.
    assert.equal(rig.store.getSnapshot().state.errorCode, null);
    if (row.askAgain) {
      rig.store.askAgain(SCOPE);
      await untilIdle(rig);
      assert.notEqual(rig.requestId(1), rig.requestId(0), "ask again uses a NEW id");
      assert.equal(rig.question(1), QUESTION);
      assert.equal(rig.store.getSnapshot().turns.length, 2, "the question shows twice (a new turn)");
    }
  });
}

test("a replace swaps the whole text, also when no token came before it", async () => {
  const rig = makeTurnRig({ responders: [streamOf([wire.meta(), wire.replace(REFUSAL_TEXT, "refused_by_model"), wire.done("refused_by_model")])] });
  send(rig);
  await untilIdle(rig);
  assert.equal(rig.store.getSnapshot().state.text, REFUSAL_TEXT);
});

test("a replace after streamed tokens leaves nothing of the earlier text, in any snapshot after it", async () => {
  const hand = makeHandFed();
  hand.rig.store.send(QUESTION, SCOPE);
  await until(() => hand.body() !== null);
  hand.body()!.push(wire.meta() + wire.token("EARLIER-TEXT-TO-RETRACT"));
  await until(() => hand.rig.store.getSnapshot().state.phase === "streaming");
  hand.rig.frames.run();
  assert.match(hand.rig.store.getSnapshot().state.text, /EARLIER-TEXT-TO-RETRACT/);
  hand.body()!.push(wire.replace(REFUSAL_TEXT, "refused_by_model"));
  await until(() => hand.rig.store.getSnapshot().state.replaced);
  assert.equal(hand.rig.store.getSnapshot().state.text, REFUSAL_TEXT);
  // A late frame must not bring the old text back.
  hand.rig.frames.run();
  assert.doesNotMatch(JSON.stringify(hand.rig.store.getSnapshot()), /EARLIER-TEXT-TO-RETRACT/);
  hand.body()!.push(wire.done("refused_by_model"));
  await untilIdle(hand.rig);
  assert.doesNotMatch(JSON.stringify(hand.rig.store.getSnapshot()), /EARLIER-TEXT-TO-RETRACT/);
});

// A rig whose first response is an open stream the test feeds by hand.
function makeHandFed(extra: Parameters<typeof makeTurnRig>[0]["responders"] = []) {
  let current: ReturnType<typeof openStream> | null = null;
  const rig = makeTurnRig({
    responders: [
      (call) => {
        current = openStream(call.signal);
        return current.response;
      },
      ...extra,
    ],
  });
  return { rig, body: () => (current ? current.body : null), signalOf: () => rig.fetch.calls[0]?.signal ?? null };
}

// ---- stream errors (contract 5.2): the code decides, the server message is never used ----

for (const { code, partial } of STREAM_ERROR_CODES) {
  test(`stream error ${code}: mapped text, partial ${partial}, Ask again with a new id, server message not kept`, async () => {
    const rig = makeTurnRig({ responders: [streamOf(errorStream(code, partial)), ANSWERED] });
    send(rig);
    await untilIdle(rig);
    check(rig, { phase: "error", notice: null, problem: code, retry: false, askAgain: true });
    const snap = rig.store.getSnapshot();
    assert.equal(snap.state.errorCode, code);
    assert.equal(snap.state.partial, partial);
    assert.equal(snap.state.text, partial ? "Props are inputs [S1]" : "", "partial text stays on screen");
    assert.doesNotMatch(JSON.stringify(snap), new RegExp(SERVER_MESSAGE_SENTINEL), "the server's message text is never kept");
    rig.store.askAgain(SCOPE);
    await untilIdle(rig);
    assert.notEqual(rig.requestId(1), rig.requestId(0));
    assert.equal(rig.store.getSnapshot().turns.length, 2);
    // A stream error stored a row, so a same-id resend is never offered (it would be a 409).
  });
}

// ---- errors before the stream (HTTP) ----

interface HttpCase {
  name: string;
  status: number;
  code: string;
  extra?: Record<string, unknown>;
  headers?: Record<string, string>;
  retry: boolean;
  notice?: NoticeKind;
  askAgain?: boolean;
}

const HTTP_CASES: HttpCase[] = [
  { name: "429 chat_rate_limit_exceeded", status: 429, code: "chat_rate_limit_exceeded", extra: { retry_after_seconds: 7 }, headers: { "retry-after": "7" }, retry: true },
  // 6b-10: the daily limit lasts hours; it has its own text and offers no Try again and no countdown (housekeeping.test.ts).
  { name: "429 chat_daily_limit_reached", status: 429, code: "chat_daily_limit_reached", extra: { retry_after_seconds: 3600 }, retry: false },
  { name: "429 chat_stream_in_progress", status: 429, code: "chat_stream_in_progress", extra: { retry_after_seconds: 5 }, retry: true },
  { name: "429 chat_busy", status: 429, code: "chat_busy", extra: { retry_after_seconds: 5 }, retry: true },
  { name: "503 service_unavailable", status: 503, code: "service_unavailable", retry: true },
  { name: "500 internal_error", status: 500, code: "internal_error", retry: true },
  // 409 duplicate_request is not here any more (6b-9): it reloads the stored answer, see limitsStore.test.ts.
  { name: "422 invalid_message: edit first, then a new question", status: 422, code: "invalid_message", retry: false },
  { name: "422 message_too_long: edit first", status: 422, code: "message_too_long", retry: false },
  { name: "413 file_too_large: edit first", status: 413, code: "file_too_large", retry: false },
  { name: "503 chat_disabled: nothing to resend", status: 503, code: "chat_disabled", retry: false },
  { name: "404 not_found", status: 404, code: "not_found", retry: false },
  { name: "403 permission_denied", status: 403, code: "permission_denied", retry: false },
];

for (const c of HTTP_CASES) {
  test(`HTTP ${c.name}`, async () => {
    const rig = makeTurnRig({ responders: [() => jsonResponse(c.status, detail(c.code, SERVER_MESSAGE_SENTINEL, c.extra), c.headers), ANSWERED] });
    send(rig);
    await untilIdle(rig);
    check(rig, { phase: "error", notice: c.notice ?? null, problem: c.code, retry: c.retry, askAgain: false });
    assert.equal(rig.store.getSnapshot().state.errorCode, c.code, "the code of the error is the state's error code (never the server text)");
    assert.doesNotMatch(JSON.stringify(rig.store.getSnapshot()), new RegExp(SERVER_MESSAGE_SENTINEL));
    if (c.retry) {
      // 6b-9: Try again waits for the countdown. The longest wait in these cases is an hour.
      await rig.time.advance(3_600_000);
      rig.store.retry(SCOPE);
      await untilIdle(rig);
      assert.equal(rig.fetch.calls.length, 2);
      assert.equal(rig.requestId(1), rig.requestId(0), "the SAME id is reused where the table says it is safe");
      assert.equal(rig.question(1), rig.question(0));
      assert.equal(rig.store.getSnapshot().turns.length, 1, "a retry is the same turn, not a new one");
      assert.equal(rig.store.getSnapshot().state.phase, "done");
    } else {
      rig.store.retry(SCOPE);
      rig.store.askAgain(SCOPE);
      await settle();
      assert.equal(rig.fetch.calls.length, 1, "nothing is offered, so nothing is sent");
    }
  });
}

test("429 keeps the wait from the body for the screen", async () => {
  const rig = makeTurnRig({ responders: [() => jsonResponse(429, detail("chat_rate_limit_exceeded", "x", { retry_after_seconds: 42 }), { "retry-after": "42" })] });
  send(rig);
  await untilIdle(rig);
  assert.equal(rig.store.getSnapshot().presentation.problem?.retryAfterSeconds, 42);
});

test("after an edit (422/413) a changed question is sent with a NEW id", async () => {
  const rig = makeTurnRig({ responders: [() => jsonResponse(422, detail("invalid_message", "x")), ANSWERED] });
  send(rig, "first");
  await untilIdle(rig);
  send(rig, "first, edited");
  await untilIdle(rig);
  assert.notEqual(rig.requestId(1), rig.requestId(0));
  assert.equal(rig.store.getSnapshot().turns.length, 2);
});

// ---- connection and stream deaths ----

test("the connection dies before any response: connection error, Retry with the SAME id", async () => {
  const rig = makeTurnRig({ responders: [() => Promise.reject(new TypeError("Failed to fetch")), ANSWERED] });
  send(rig);
  await untilIdle(rig);
  check(rig, { phase: "interrupted", notice: null, problem: "network_error", retry: true, askAgain: false });
  rig.store.retry(SCOPE);
  await untilIdle(rig);
  assert.equal(rig.requestId(1), rig.requestId(0));
  assert.equal(rig.store.getSnapshot().state.phase, "done");
});

test("the stream ends mid-answer with neither done nor error: partial text, interrupted notice, Ask again with a new id", async () => {
  const rig = makeTurnRig({ responders: [streamOf([wire.meta(), wire.token("Props are"), wire.token(" inputs")]), ANSWERED] });
  send(rig);
  await untilIdle(rig);
  assert.equal(rig.store.getSnapshot().polling, true, "6b-9: the stored answer is looked for first");
  await rig.time.advance(POLL_CAP_MS + 1000);
  check(rig, { phase: "interrupted", text: "Props are inputs", notice: "interrupted", problem: null, retry: false, askAgain: true });
  rig.store.retry(SCOPE); // not offered
  await settle();
  assert.equal(rig.fetch.calls.length, 1);
  rig.store.askAgain(SCOPE);
  await untilIdle(rig);
  assert.notEqual(rig.requestId(1), rig.requestId(0));
});

test("the connection breaks while reading: the same interrupted result", async () => {
  const hand = makeHandFed();
  hand.rig.store.send(QUESTION, SCOPE);
  await until(() => hand.body() !== null);
  hand.body()!.push(wire.meta() + wire.token("Props are"));
  await until(() => hand.rig.store.getSnapshot().state.phase === "streaming");
  hand.body()!.fail();
  await untilIdle(hand.rig);
  await hand.rig.time.advance(POLL_CAP_MS + 1000); // 6b-9: no stored answer was found, so the poll gives up
  check(hand.rig, { phase: "interrupted", text: "Props are", notice: "interrupted", problem: null, retry: false, askAgain: true });
});

test("a response that is not an event stream is an error with Ask again, never parsed", async () => {
  const rig = makeTurnRig({ responders: [() => new Response("<html>proxy page</html>", { status: 200, headers: { "content-type": "text/html" } })] });
  send(rig);
  await untilIdle(rig);
  const snap = rig.store.getSnapshot();
  assert.equal(snap.state.phase, "error");
  assert.equal(snap.state.text, "");
  assert.equal(snap.presentation.offers.retry, false);
  assert.equal(snap.presentation.offers.askAgain, true);
});

// ---- Stop ----

test("Stop keeps the partial text, shows the interrupted notice, offers only Ask again, and the same id is never offered", async () => {
  const hand = makeHandFed([ANSWERED]);
  hand.rig.store.send(QUESTION, SCOPE);
  await until(() => hand.body() !== null);
  hand.body()!.push(wire.meta() + wire.token("Props are") + wire.token(" inputs"));
  await until(() => hand.rig.store.getSnapshot().state.phase === "streaming");
  hand.rig.frames.run();
  assert.equal(hand.rig.store.getSnapshot().presentation.offers.stop, true);
  assert.equal(hand.rig.store.getSnapshot().presentation.offers.retry, false);
  hand.rig.store.stop();
  const snap = hand.rig.store.getSnapshot();
  assert.equal(snap.state.phase, "cancelled");
  assert.equal(snap.state.text, "Props are inputs", "the partial text stays on screen");
  assert.equal(snap.presentation.notice, "interrupted");
  assert.deepEqual(snap.presentation.offers, { stop: false, retry: false, askAgain: true });
  assert.equal(hand.signalOf()?.aborted, true, "the request is aborted");
  await settle();
  // abort + resend with the SAME id would be a 409: no way to do it from here.
  hand.rig.store.retry(SCOPE);
  await settle();
  assert.equal(hand.rig.fetch.calls.length, 1);
  hand.rig.store.askAgain(SCOPE);
  await untilIdle(hand.rig);
  assert.equal(hand.rig.fetch.calls.length, 2);
  assert.notEqual(hand.rig.requestId(1), hand.rig.requestId(0));
});

test("late bytes after Stop change nothing", async () => {
  const hand = makeHandFed();
  hand.rig.store.send(QUESTION, SCOPE);
  await until(() => hand.body() !== null);
  hand.body()!.push(wire.meta() + wire.token("Props"));
  await until(() => hand.rig.store.getSnapshot().state.phase === "streaming");
  hand.rig.store.stop();
  const before = JSON.stringify(hand.rig.store.getSnapshot());
  hand.body()!.push(wire.token(" LATE") + wire.done("answered"));
  await settle();
  hand.rig.frames.run();
  assert.equal(JSON.stringify(hand.rig.store.getSnapshot()), before);
});

test("Stop while the conversation is being created: the question is never sent", async () => {
  let release!: (value: { id: string }) => void;
  const rig = makeTurnRig({
    responders: [ANSWERED],
    createConversation: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  send(rig);
  assert.equal(rig.store.getSnapshot().presentation.offers.stop, true);
  rig.store.stop();
  release({ id: CONVERSATION_ID });
  await settle();
  await settle();
  assert.equal(rig.fetch.calls.length, 0);
  assert.equal(rig.store.getSnapshot().state.phase, "cancelled");
});

// ---- one turn at a time ----

test("a second send while a turn runs is ignored (double click, Enter repeat)", async () => {
  const rig = makeTurnRig({ responders: [ANSWERED, ANSWERED] });
  rig.store.send(QUESTION, SCOPE);
  rig.store.send(QUESTION, SCOPE);
  rig.store.send("another question", SCOPE);
  await untilIdle(rig);
  assert.equal(rig.fetch.calls.length, 1);
  assert.equal(rig.created.count, 1);
  assert.equal(rig.store.getSnapshot().turns.length, 1);
});

test("the conversation is created once, before the first send, and the next question reuses it", async () => {
  const rig = makeTurnRig({ responders: [ANSWERED, ANSWERED] });
  assert.equal(rig.store.getSnapshot().conversationStarted, false);
  send(rig);
  await untilIdle(rig);
  assert.equal(rig.store.getSnapshot().conversationStarted, true);
  send(rig, "a second question");
  await untilIdle(rig);
  assert.equal(rig.created.count, 1);
  assert.ok(rig.fetch.calls[0].url.endsWith(`/chat/conversations/${CONVERSATION_ID}/messages`));
  assert.equal(rig.fetch.calls.length, 2);
  assert.equal(rig.store.getSnapshot().turns.length, 2);
});

test("a failed conversation create is mapped; Retry creates again and sends; no raw error text is kept", async () => {
  let calls = 0;
  const sentinel = "RAW-ERROR-SENTINEL-with-token-Bearer-abc";
  const rig = makeTurnRig({
    responders: [ANSWERED],
    createConversation: async () => {
      calls += 1;
      if (calls === 1) {
        throw { isAxiosError: true, name: "AxiosError", message: sentinel, config: { data: `{"q":"${sentinel}"}`, headers: { Authorization: `Bearer ${sentinel}` } }, response: { status: 429, data: { detail: { code: "conversation_rate_limit_exceeded", message: sentinel, retry_after_seconds: 12 } }, headers: {} } };
      }
      return { id: CONVERSATION_ID };
    },
  });
  send(rig);
  await untilIdle(rig);
  const snap = rig.store.getSnapshot();
  assert.equal(snap.state.phase, "error");
  assert.equal(snap.presentation.problem?.code, "conversation_rate_limit_exceeded");
  assert.equal(snap.presentation.problem?.retryAfterSeconds, 12);
  assert.equal(snap.presentation.offers.retry, true);
  assert.equal(snap.conversationStarted, false, "the scope is not locked while there is no conversation");
  assert.doesNotMatch(JSON.stringify(snap), new RegExp(sentinel));
  assert.equal(rig.fetch.calls.length, 0);
  rig.store.retry(SCOPE);
  await settle();
  assert.equal(calls, 1, "6b-9: Try again waits for the 12 s countdown");
  await rig.time.advance(12_000);
  rig.store.retry(SCOPE);
  await untilIdle(rig);
  assert.equal(calls, 2);
  assert.equal(rig.store.getSnapshot().state.phase, "done");
  assert.equal(rig.store.getSnapshot().turns.length, 1);
});

// ---- 401 ----

test("a 401 refreshes ONCE and retries ONCE with the same id and the new token", async () => {
  const rig = makeTurnRig({ responders: [() => jsonResponse(401, detail("invalid_token", "x")), ANSWERED] });
  send(rig);
  await untilIdle(rig);
  assert.equal(rig.refreshCalls.count, 1);
  assert.equal(rig.fetch.calls.length, 2);
  assert.equal(rig.requestId(1), rig.requestId(0));
  assert.equal(rig.fetch.calls[0].headers.authorization, `Bearer ${TOKEN_CANARY}`);
  assert.equal(rig.fetch.calls[1].headers.authorization, `Bearer ${NEW_TOKEN_CANARY}`);
  assert.equal(rig.store.getSnapshot().state.phase, "done");
});

test("a second 401 stops: session ended, nothing is offered, no third request", async () => {
  const rig = makeTurnRig({ responders: [() => jsonResponse(401, detail("invalid_token", "x")), () => jsonResponse(401, detail("invalid_token", "x")), ANSWERED] });
  send(rig);
  await untilIdle(rig);
  assert.equal(rig.refreshCalls.count, 1);
  assert.equal(rig.fetch.calls.length, 2);
  check(rig, { phase: "error", notice: null, problem: "invalid_token", retry: false, askAgain: false });
  assert.equal(rig.store.getSnapshot().state.errorCode, "invalid_token");
  rig.store.retry(SCOPE);
  rig.store.askAgain(SCOPE);
  await settle();
  assert.equal(rig.fetch.calls.length, 2);
});

test("a failed refresh ends the same way and does not leak the old token", async () => {
  const rig = makeTurnRig({ responders: [() => jsonResponse(401, detail("invalid_token", "x"))], refresh: () => Promise.reject(new Error(`boom ${TOKEN_CANARY}`)) });
  send(rig);
  await untilIdle(rig);
  check(rig, { phase: "error", notice: null, problem: "invalid_token", retry: false, askAgain: false });
  assert.doesNotMatch(JSON.stringify(rig.store.getSnapshot()), /CANARY/);
});

// ---- watchdogs (the stream client's, driven through the controller with a fake clock) ----

test("stall watchdog: 30 s without any event or heartbeat ends the turn as interrupted", async () => {
  const hand = makeHandFed();
  hand.rig.store.send(QUESTION, SCOPE);
  await until(() => hand.body() !== null);
  hand.body()!.push(wire.meta() + wire.token("Props"));
  await until(() => hand.rig.store.getSnapshot().state.phase === "streaming");
  await hand.rig.scheduler.advance(29_000);
  assert.equal(hand.rig.store.getSnapshot().state.phase, "streaming");
  await hand.rig.scheduler.advance(1_500);
  await untilIdle(hand.rig);
  await hand.rig.time.advance(POLL_CAP_MS + 1000); // 6b-9: no stored answer was found, so the poll gives up
  check(hand.rig, { phase: "interrupted", text: "Props", notice: "interrupted", problem: null, retry: false, askAgain: true });
  assert.equal(hand.signalOf()?.aborted, true);
});

test("a heartbeat comment keeps the stall watchdog quiet, but the hard cap at 70 s still ends the turn", async () => {
  const hand = makeHandFed();
  hand.rig.store.send(QUESTION, SCOPE);
  await until(() => hand.body() !== null);
  hand.body()!.push(wire.meta() + wire.token("Props"));
  await until(() => hand.rig.store.getSnapshot().state.phase === "streaming");
  for (let t = 0; t < 6; t++) {
    await hand.rig.scheduler.advance(10_000);
    hand.body()!.push(wire.ping());
    await settle();
  }
  assert.equal(hand.rig.store.getSnapshot().state.phase, "streaming", "60 s of heartbeats: still running");
  await hand.rig.scheduler.advance(9_000);
  assert.equal(hand.rig.store.getSnapshot().state.phase, "streaming", "69 s: still running");
  await hand.rig.scheduler.advance(2_000);
  await untilIdle(hand.rig);
  await hand.rig.time.advance(POLL_CAP_MS + 1000); // 6b-9: no stored answer was found, so the poll gives up
  check(hand.rig, { phase: "interrupted", text: "Props", notice: "interrupted", problem: null, retry: false, askAgain: true });
});

// ---- one render per frame ----

test("100 tokens inside one frame produce ONE notification, and the text is complete", async () => {
  const hand = makeHandFed();
  hand.rig.store.send(QUESTION, SCOPE);
  await until(() => hand.body() !== null);
  hand.body()!.push(wire.meta());
  await until(() => hand.rig.store.getSnapshot().state.phase === "streaming");
  const before = hand.rig.notifications.count;
  const tokens = Array.from({ length: 100 }, (_, i) => `t${i} `);
  hand.body()!.push(tokens.map((t) => wire.token(t)).join(""));
  await until(() => hand.rig.frames.pending === 1);
  assert.equal(hand.rig.notifications.count, before, "no notification before the frame");
  assert.equal(hand.rig.store.getSnapshot().state.text, "", "the snapshot is only published on the frame");
  assert.equal(hand.rig.frames.run(), 1);
  assert.equal(hand.rig.notifications.count, before + 1, "exactly one render for 100 tokens");
  assert.equal(hand.rig.store.getSnapshot().state.text, tokens.join(""));
  // The next frame works the same way.
  hand.body()!.push(wire.token("more ") + wire.token("more "));
  await until(() => hand.rig.frames.pending === 1);
  hand.rig.frames.run();
  assert.equal(hand.rig.notifications.count, before + 2);
  assert.equal(hand.rig.frames.requested, 2, "one frame was requested per burst, not per token");
});

test("the end of the stream is published at once and covers the tokens still waiting for a frame", async () => {
  const hand = makeHandFed();
  hand.rig.store.send(QUESTION, SCOPE);
  await until(() => hand.body() !== null);
  hand.body()!.push(wire.meta() + wire.token("A") + wire.token("B") + wire.done("answered"));
  await untilIdle(hand.rig);
  assert.equal(hand.rig.store.getSnapshot().state.text, "AB");
  assert.equal(hand.rig.store.getSnapshot().state.phase, "done");
  assert.equal(hand.rig.frames.pending, 0, "no frame is left waiting");
});

// ---- leaving the page, logout, another user ----

test("dispose (leaving the page) aborts the stream and nothing is published afterwards", async () => {
  const hand = makeHandFed();
  hand.rig.store.send(QUESTION, SCOPE);
  await until(() => hand.body() !== null);
  hand.body()!.push(wire.meta() + wire.token("Props"));
  await until(() => hand.rig.store.getSnapshot().state.phase === "streaming");
  const count = hand.rig.notifications.count;
  hand.rig.store.dispose();
  assert.equal(hand.signalOf()?.aborted, true);
  hand.body()!.push(wire.token(" more") + wire.done("answered"));
  await settle();
  hand.rig.frames.run();
  await hand.rig.scheduler.advance(100_000);
  assert.equal(hand.rig.notifications.count, count, "no listener is told after dispose");
  assert.equal(hand.rig.frames.pending, 0);
});

test("a conversation create that finishes after dispose starts nothing", async () => {
  let release!: (value: { id: string }) => void;
  const rig = makeTurnRig({ responders: [ANSWERED], createConversation: () => new Promise((resolve) => { release = resolve; }) });
  send(rig);
  rig.store.dispose();
  release({ id: CONVERSATION_ID });
  await settle();
  await settle();
  assert.equal(rig.fetch.calls.length, 0);
});

test("reset (logout) mid-stream aborts, empties the state and the turns, and the next user sees nothing", async () => {
  const hand = makeHandFed([ANSWERED]);
  hand.rig.store.send("a private question about zebras", SCOPE);
  await until(() => hand.body() !== null);
  hand.body()!.push(wire.meta() + wire.token("a private answer"));
  await until(() => hand.rig.store.getSnapshot().state.phase === "streaming");
  hand.rig.frames.run();
  assert.match(JSON.stringify(hand.rig.store.getSnapshot()), /private/);
  hand.rig.store.reset();
  assert.equal(hand.signalOf()?.aborted, true);
  const snap = hand.rig.store.getSnapshot();
  assert.equal(snap.turns.length, 0);
  assert.equal(snap.state.phase, "idle");
  assert.equal(snap.state.text, "");
  assert.equal(snap.conversationStarted, false);
  assert.doesNotMatch(JSON.stringify(snap), /private|zebras/);
  // Late bytes of the old stream, and a frame that was waiting, change nothing.
  hand.body()!.push(wire.token(" late") + wire.done("answered"));
  await settle();
  hand.rig.frames.run();
  assert.doesNotMatch(JSON.stringify(hand.rig.store.getSnapshot()), /private|zebras|late/);
  // The same store used by the next user starts a NEW conversation.
  hand.rig.store.send("second user question", SCOPE);
  await untilIdle(hand.rig);
  assert.equal(hand.rig.created.count, 2, "a reset forgets the conversation: the next question starts a new one");
  assert.equal(hand.rig.store.getSnapshot().turns.length, 1);
  assert.doesNotMatch(JSON.stringify(hand.rig.store.getSnapshot()), /private|zebras/);
});

test("a conversation create that finishes after a reset is dropped", async () => {
  let release!: (value: { id: string }) => void;
  const rig = makeTurnRig({ responders: [ANSWERED], createConversation: () => new Promise((resolve) => { release = resolve; }) });
  send(rig);
  rig.store.reset();
  release({ id: CONVERSATION_ID });
  await settle();
  await settle();
  assert.equal(rig.fetch.calls.length, 0);
  assert.equal(rig.store.getSnapshot().conversationStarted, false);
});

test("attach after dispose works again (a development double mount)", async () => {
  const rig = makeTurnRig({ responders: [ANSWERED] });
  rig.store.dispose();
  rig.store.attach();
  send(rig);
  await untilIdle(rig);
  assert.equal(rig.store.getSnapshot().state.phase, "done");
});

// ---- privacy ----

test("nothing is written to the console, whatever happens", async () => {
  const spy = installConsoleSpy();
  try {
    const cases = [streamOf(STREAMS.answered), streamOf(errorStream("answer_unavailable", false)), () => jsonResponse(429, detail("chat_busy", SERVER_MESSAGE_SENTINEL, { retry_after_seconds: 3 })), () => Promise.reject(new TypeError("x"))];
    for (const responder of cases) {
      const rig = makeTurnRig({ responders: [responder] });
      send(rig, "a question that must not be logged");
      await untilIdle(rig);
      rig.store.dispose();
    }
  } finally {
    spy.restore();
  }
  assert.deepEqual(spy.calls, []);
});

test("the question text is only in the request body: not in any header or URL", async () => {
  const rig = makeTurnRig({ responders: [ANSWERED] });
  send(rig, "a question about zebra quadrants");
  await untilIdle(rig);
  const call = rig.fetch.calls[0];
  assert.doesNotMatch(call.url, /zebra/);
  assert.doesNotMatch(JSON.stringify(call.headers), /zebra/);
  assert.match(call.body, /zebra/);
});

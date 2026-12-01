// Step 6b-9: the countdown and the pending-row polling inside the turn store, over the REAL stream client, a fake fetch and a manual
// clock. No backend, no provider, no real stream.
import test from "node:test";
import assert from "node:assert/strict";
import { detail, jsonResponse, settle } from "./streamHarness.ts";
import { CITATIONS, META, SERVER_MESSAGE_SENTINEL, STREAMS, wire } from "./chatStreams.ts";
import { installConsoleSpy } from "./chunking.ts";
import { makeTurnRig, SCOPE, streamOf, until, untilIdle, type MessageListItem, type TurnRig } from "./turnRig.ts";
import { DEFAULT_WAIT_SECONDS } from "../limits/waitPolicy.ts";
import { POLL_CAP_MS } from "../controller/pendingPoller.ts";

const QUESTION = "What is a prop in React?";
const ANSWERED = streamOf(STREAMS.answered);

const send = (rig: TurnRig, question = QUESTION) => rig.store.send(question, SCOPE);
const snap = (rig: TurnRig) => rig.store.getSnapshot();

// ---- stored rows ----

function row(over: Partial<MessageListItem["items"][number]> = {}): MessageListItem["items"][number] {
  return {
    id: META.message_id,
    role: "assistant",
    content: "",
    created_at: "2026-12-01T10:00:00Z",
    route: "rag",
    outcome: "pending",
    language: "en",
    citations: [],
    feedback: null,
    partial: false,
    ...over,
  };
}
const page = (...items: MessageListItem["items"]): MessageListItem => ({ items, has_more: false });
const STORED_ANSWER = row({ outcome: "answered", content: "A stored answer about props [S1].", citations: [CITATIONS[0]] });

/** A reply script for the messages reload: one reply per call, the last one repeats. */
function replies(...list: Array<MessageListItem | { reject: unknown }>): NonNullable<Parameters<typeof makeTurnRig>[0]["listMessages"]> {
  let n = 0;
  return async () => {
    const item = list[Math.min(n, list.length - 1)];
    n += 1;
    if ("reject" in item) throw item.reject;
    return item;
  };
}
const axios429 = (code = "rate_limited", seconds?: number) => ({
  reject: { isAxiosError: true, name: "AxiosError", message: SERVER_MESSAGE_SENTINEL, response: { status: 429, data: { detail: { code, message: SERVER_MESSAGE_SENTINEL, ...(seconds ? { retry_after_seconds: seconds } : {}) } }, headers: {} } },
});
const axiosStatus = (status: number, code: string) => ({
  reject: { isAxiosError: true, name: "AxiosError", message: SERVER_MESSAGE_SENTINEL, response: { status, data: { detail: { code, message: SERVER_MESSAGE_SENTINEL } }, headers: {} } },
});

/** The connection dies after the server accepted the question: meta and a few tokens, then the stream just ends. */
const DIES = streamOf([wire.meta(), wire.token("Props are")]);

// ---- the countdown ----

const WAIT_CASES: Array<{ name: string; status: number; code: string; seconds?: number; expect: number }> = [
  { name: "chat_rate_limit_exceeded", status: 429, code: "chat_rate_limit_exceeded", seconds: 7, expect: 7 },
  { name: "chat_daily_limit_reached", status: 429, code: "chat_daily_limit_reached", seconds: 90, expect: 90 },
  { name: "chat_stream_in_progress", status: 429, code: "chat_stream_in_progress", seconds: 5, expect: 5 },
  { name: "chat_busy", status: 429, code: "chat_busy", seconds: 12, expect: 12 },
  { name: "503 service_unavailable (no retry_after: the documented default)", status: 503, code: "service_unavailable", expect: DEFAULT_WAIT_SECONDS.service_unavailable },
  { name: "500 internal_error (no retry_after: the documented default)", status: 500, code: "internal_error", expect: DEFAULT_WAIT_SECONDS.internal_error },
  { name: "429 without retry_after_seconds (the mapper's 30 s)", status: 429, code: "chat_busy", expect: 30 },
];

for (const c of WAIT_CASES) {
  test(`countdown: ${c.name}`, async () => {
    const rig = makeTurnRig({ responders: [() => jsonResponse(c.status, detail(c.code, SERVER_MESSAGE_SENTINEL, c.seconds ? { retry_after_seconds: c.seconds } : {})), ANSWERED] });
    send(rig);
    await untilIdle(rig);
    const wait = snap(rig).wait;
    assert.equal(wait?.phase, "counting");
    assert.deepEqual(wait?.display, { kind: "seconds", n: c.expect });
    assert.equal(snap(rig).presentation.problem?.code, c.code, "our own table row, never the server text");
    assert.doesNotMatch(JSON.stringify(snap(rig)), new RegExp(SERVER_MESSAGE_SENTINEL));

    // Pressing Try again early does nothing: zero requests, and no automatic one either.
    rig.store.retry(SCOPE);
    await settle();
    assert.equal(rig.fetch.calls.length, 1, "retry is refused while the wait runs");
    await rig.time.advance((c.expect - 1) * 1000);
    rig.store.retry(SCOPE);
    await settle();
    assert.equal(rig.fetch.calls.length, 1, "still one second to go");

    await rig.time.advance(1000);
    assert.equal(snap(rig).wait?.phase, "ready");
    assert.equal(rig.fetch.calls.length, 1, "NO automatic retry when the wait ends");
    await rig.time.advance(10 * 60_000);
    assert.equal(rig.fetch.calls.length, 1, "NO automatic retry, ever");

    rig.store.retry(SCOPE);
    await untilIdle(rig);
    assert.equal(rig.fetch.calls.length, 2);
    assert.equal(rig.requestId(1), rig.requestId(0), "the same id");
    assert.equal(snap(rig).wait, null, "the countdown is gone once the turn runs again");
  });
}

test("countdown: a wait above 120 s shows the 'a few minutes' bucket and keeps retry off until the real time has passed", async () => {
  const rig = makeTurnRig({ responders: [() => jsonResponse(429, detail("chat_daily_limit_reached", "x", { retry_after_seconds: 300 })), ANSWERED] });
  send(rig);
  await untilIdle(rig);
  assert.deepEqual(snap(rig).wait?.display, { kind: "minutes" });
  await rig.time.advance(299_000);
  rig.store.retry(SCOPE);
  await settle();
  assert.equal(rig.fetch.calls.length, 1);
  await rig.time.advance(1000);
  rig.store.retry(SCOPE);
  await untilIdle(rig);
  assert.equal(rig.fetch.calls.length, 2);
});

test("countdown: Send is refused while it runs; after it, a new question goes out with a NEW id", async () => {
  const rig = makeTurnRig({ responders: [() => jsonResponse(429, detail("chat_busy", "x", { retry_after_seconds: 5 })), ANSWERED] });
  send(rig);
  await untilIdle(rig);
  send(rig, "something else");
  await settle();
  assert.equal(rig.fetch.calls.length, 1, "send is ignored during the countdown");
  assert.equal(snap(rig).turns.length, 1);
  await rig.time.advance(5000);
  send(rig, "the edited question");
  await untilIdle(rig);
  assert.equal(rig.fetch.calls.length, 2);
  assert.notEqual(rig.requestId(1), rig.requestId(0), "an edited question is a different question: a new id");
  assert.equal(rig.question(1), "the edited question");
});

test("countdown: a sleeping tab. The clock jumped; resume() shows the right number at once, and a long sleep makes Try again available", async () => {
  const rig = makeTurnRig({ responders: [() => jsonResponse(429, detail("chat_busy", "x", { retry_after_seconds: 90 })), ANSWERED] });
  send(rig);
  await untilIdle(rig);
  rig.time.jump(61_000);
  rig.store.resume();
  assert.deepEqual(snap(rig).wait?.display, { kind: "seconds", n: 29 });
  rig.time.jump(100_000);
  rig.store.resume();
  assert.equal(snap(rig).wait?.phase, "ready");
  rig.store.retry(SCOPE);
  await untilIdle(rig);
  assert.equal(rig.fetch.calls.length, 2);
});

test("countdown: a failed conversation create (429 conversation_rate_limit_exceeded) counts down too, and Try again creates it again", async () => {
  let creates = 0;
  const rig = makeTurnRig({
    responders: [ANSWERED],
    createConversation: async () => {
      creates += 1;
      if (creates === 1) throw { isAxiosError: true, response: { status: 429, data: { detail: { code: "conversation_rate_limit_exceeded", message: SERVER_MESSAGE_SENTINEL, retry_after_seconds: 20 } }, headers: {} } };
      return { id: "6f84fb23-8299-4628-a686-20fbb42514cd" };
    },
  });
  send(rig);
  await settle();
  await settle();
  assert.equal(snap(rig).wait?.phase, "counting");
  assert.deepEqual(snap(rig).wait?.display, { kind: "seconds", n: 20 });
  rig.store.retry(SCOPE);
  await settle();
  assert.equal(creates, 1);
  await rig.time.advance(20_000);
  rig.store.retry(SCOPE);
  await untilIdle(rig);
  assert.equal(creates, 2);
  assert.equal(snap(rig).state.phase, "done");
});

test("countdown: no countdown for errors that offer no wait (422, 404, chat_disabled, a stream error)", async () => {
  for (const [status, code] of [[422, "invalid_message"], [404, "not_found"], [503, "chat_disabled"]] as const) {
    const rig = makeTurnRig({ responders: [() => jsonResponse(status, detail(code, "x"))] });
    send(rig);
    await untilIdle(rig);
    assert.equal(snap(rig).wait, null, code);
  }
  const rig = makeTurnRig({ responders: [streamOf([wire.meta(), wire.error("answer_unavailable", false)])] });
  send(rig);
  await untilIdle(rig);
  assert.equal(snap(rig).wait, null);
});

test("countdown: reset (logout, another user) clears it and leaves no timer", async () => {
  const rig = makeTurnRig({ responders: [() => jsonResponse(429, detail("chat_busy", "x", { retry_after_seconds: 60 }))] });
  send(rig);
  await untilIdle(rig);
  assert.equal(rig.time.pending(), 1);
  rig.store.reset();
  assert.equal(snap(rig).wait, null);
  assert.equal(rig.time.pending(), 0);
});

test("countdown: dispose (leaving the page) leaves no timer", async () => {
  const rig = makeTurnRig({ responders: [() => jsonResponse(429, detail("chat_busy", "x", { retry_after_seconds: 60 }))] });
  send(rig);
  await untilIdle(rig);
  rig.store.dispose();
  assert.equal(rig.time.pending(), 0);
});

// ---- polling after the connection died ----

test("polling: the connection dies after meta. The store shows 'still working', checks after 3 s, and shows the stored answer with its citations", async () => {
  const rig = makeTurnRig({ responders: [DIES], listMessages: replies(page(STORED_ANSWER)) });
  send(rig);
  await untilIdle(rig);
  assert.equal(snap(rig).polling, true);
  assert.equal(snap(rig).presentation.notice, null, "no interrupted notice while it still may arrive");
  assert.equal(snap(rig).presentation.offers.askAgain, false);
  assert.equal(rig.listCalls.length, 0, "first check after 3 s, not before");
  await rig.time.advance(2999);
  assert.equal(rig.listCalls.length, 0);
  await rig.time.advance(1);
  await until(() => !snap(rig).polling);
  assert.equal(rig.listCalls.length, 1);
  assert.equal(rig.listCalls[0].conversationId, "6f84fb23-8299-4628-a686-20fbb42514cd");
  const s = snap(rig).state;
  assert.equal(s.phase, "done");
  assert.equal(s.text, "A stored answer about props [S1].");
  assert.equal(s.outcome, "answered");
  assert.equal(s.citations.length, 1);
  assert.equal(s.citations[0].label, "S1");
  assert.equal(s.messageId, META.message_id);
  assert.equal(snap(rig).turns[0].turn.text, s.text);
  assert.equal(snap(rig).presentation.notice, null);
  assert.equal(rig.time.pending(), 0);
  assert.equal(rig.fetch.calls.length, 1, "nothing is sent again");
});

test("polling: still pending at 3 s and 8 s, the answer at 16 s", async () => {
  const rig = makeTurnRig({ responders: [DIES], listMessages: replies(page(row()), page(row()), page(STORED_ANSWER)) });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(3000);
  assert.equal(snap(rig).polling, true);
  await rig.time.advance(5000);
  assert.equal(snap(rig).polling, true);
  assert.equal(rig.listCalls.length, 2);
  await rig.time.advance(8000);
  assert.equal(snap(rig).polling, false);
  assert.equal(snap(rig).state.text, STORED_ANSWER.content);
});

test("polling: a stored retrieval-only answer shows its notice like a streamed one", async () => {
  const stored = row({ outcome: "fallback_retrieval_only", content: "These passages might help. [S1] [S2]", citations: CITATIONS });
  const rig = makeTurnRig({ responders: [DIES], listMessages: replies(page(stored)) });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(3000);
  assert.equal(snap(rig).presentation.notice, "passages_only");
  assert.equal(snap(rig).state.citations.length, 2);
});

test("polling: a stored interrupted row (the server's 120 s rule) ends as interrupted with Ask again", async () => {
  const stored = row({ outcome: "interrupted", content: "Props are", partial: true });
  const rig = makeTurnRig({ responders: [DIES], listMessages: replies(page(stored)) });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(3000);
  assert.equal(snap(rig).polling, false);
  assert.equal(snap(rig).presentation.notice, "interrupted");
  assert.equal(snap(rig).presentation.offers.askAgain, true);
  assert.equal(snap(rig).state.text, "Props are");
});

test("polling: the cap. It never answers; the store gives up with the interrupted notice and Ask again", async () => {
  const rig = makeTurnRig({ responders: [DIES], listMessages: replies(page(row())) });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(POLL_CAP_MS + 60_000);
  assert.equal(snap(rig).polling, false);
  assert.equal(snap(rig).presentation.notice, "interrupted");
  assert.equal(snap(rig).presentation.offers.askAgain, true);
  assert.equal(rig.listCalls.length, 12);
  assert.equal(rig.time.pending(), 0);
  const before = rig.listCalls.length;
  await rig.time.advance(10 * 60_000);
  assert.equal(rig.listCalls.length, before, "no more calls after giving up");
});

test("polling: Ask again after giving up sends a NEW id", async () => {
  const rig = makeTurnRig({ responders: [DIES, ANSWERED], listMessages: replies(page(row())) });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(POLL_CAP_MS + 1000);
  rig.store.askAgain(SCOPE);
  await untilIdle(rig);
  assert.equal(rig.fetch.calls.length, 2);
  assert.notEqual(rig.requestId(1), rig.requestId(0));
});

test("polling: at most one check at a time, even with many visibility nudges", async () => {
  const h: { release: (() => void) | null } = { release: null };
  let inFlight = 0;
  let maxInFlight = 0;
  let calls = 0;
  const rig = makeTurnRig({
    responders: [DIES],
    listMessages: async () => {
      calls += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => (h.release = resolve));
      inFlight -= 1;
      return page(row());
    },
  });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(3000);
  for (let i = 0; i < 5; i++) rig.store.resume();
  await settle();
  assert.equal(calls, 1);
  h.release?.();
  await settle();
  assert.equal(maxInFlight, 1);
});

test("polling: a visible tab again checks at once instead of waiting for the next slot", async () => {
  const rig = makeTurnRig({ responders: [DIES], listMessages: replies(page(row()), page(STORED_ANSWER)) });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(3000); // first check, pending; the next slot is 5 s away
  assert.equal(rig.listCalls.length, 1);
  await rig.time.advance(1000);
  rig.store.resume();
  await until(() => !snap(rig).polling);
  assert.equal(rig.listCalls.length, 2);
  assert.equal(snap(rig).state.text, STORED_ANSWER.content);
});

test("polling: the student sends something new. Polling stops, the old turn is closed as interrupted, a late reply is ignored", async () => {
  const h: { release: ((m: MessageListItem) => void) | null } = { release: null };
  const rig = makeTurnRig({
    responders: [DIES, ANSWERED],
    listMessages: () => new Promise<MessageListItem>((resolve) => (h.release = resolve)),
  });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(3000); // a check is out
  send(rig, "a second question");
  await untilIdle(rig);
  assert.equal(snap(rig).turns.length, 2);
  assert.equal(snap(rig).polling, false);
  const secondText = snap(rig).turns[1].turn.text;
  h.release?.(page(STORED_ANSWER));
  await settle();
  assert.equal(snap(rig).turns[1].turn.text, secondText, "the first question's stored answer never lands on the second question");
  assert.notEqual(snap(rig).turns[1].turn.text, STORED_ANSWER.content);
  assert.equal(snap(rig).turns[0].turn.text, "Props are", "the first turn keeps what the stream gave it");
  assert.equal(snap(rig).turns[0].notice, "interrupted");
  const calls = rig.listCalls.length;
  await rig.time.advance(120_000);
  assert.equal(rig.listCalls.length, calls, "no more checks after the new send");
});

test("polling: reset (logout) stops it at once; nothing is left", async () => {
  const rig = makeTurnRig({ responders: [DIES], listMessages: replies(page(STORED_ANSWER)) });
  send(rig);
  await untilIdle(rig);
  rig.store.reset();
  assert.equal(snap(rig).polling, false);
  assert.equal(rig.time.pending(), 0);
  await rig.time.advance(120_000);
  assert.equal(rig.listCalls.length, 0);
});

test("polling: dispose (leaving the page) stops it; a check that was already out cannot change anything", async () => {
  const h: { release: ((m: MessageListItem) => void) | null } = { release: null };
  const rig = makeTurnRig({ responders: [DIES], listMessages: () => new Promise<MessageListItem>((resolve) => (h.release = resolve)) });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(3000);
  const seen = rig.notifications.count;
  rig.store.dispose();
  h.release?.(page(STORED_ANSWER));
  await settle();
  assert.equal(rig.notifications.count, seen, "nobody is told after dispose");
  assert.equal(rig.time.pending(), 0);
  await rig.time.advance(120_000);
  assert.equal(rig.listCalls.length, 1);
});

test("polling: a second user after reset sees no countdown and no poll state", async () => {
  const rig = makeTurnRig({ responders: [DIES], listMessages: replies(page(row())) });
  send(rig);
  await untilIdle(rig);
  rig.store.reset();
  assert.equal(snap(rig).polling, false);
  assert.equal(snap(rig).wait, null);
  assert.equal(snap(rig).turns.length, 0);
  assert.equal(snap(rig).presentation.notice, null);
});

test("polling: a 429 of the messages route backs off further, one call at a time", async () => {
  const rig = makeTurnRig({ responders: [DIES], listMessages: replies(axios429(), axios429(), page(STORED_ANSWER)) });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(3000);
  assert.equal(rig.listCalls.length, 1);
  assert.equal(snap(rig).polling, true);
  // A plain schedule would look again 5 s later. A refusal doubles that, and the server's own wait (the 30 s default) is the least.
  await rig.time.advance(10_000);
  assert.equal(rig.listCalls.length, 1, "backed off, not at the plain 5 s slot");
  await rig.time.advance(40_000);
  assert.ok(rig.listCalls.length >= 2);
  assert.doesNotMatch(JSON.stringify(snap(rig)), new RegExp(SERVER_MESSAGE_SENTINEL));
});

test("polling: a transient failure (a 500, no network) goes on; a 404 gives up at once", async () => {
  const flaky = makeTurnRig({ responders: [DIES], listMessages: replies(axiosStatus(500, "internal_error"), page(STORED_ANSWER)) });
  send(flaky);
  await untilIdle(flaky);
  await flaky.time.advance(3000 + 5000);
  assert.equal(snap(flaky).state.text, STORED_ANSWER.content);

  const gone = makeTurnRig({ responders: [DIES], listMessages: replies(axiosStatus(404, "not_found")) });
  send(gone);
  await untilIdle(gone);
  await gone.time.advance(3000);
  assert.equal(snap(gone).polling, false);
  assert.equal(snap(gone).presentation.notice, "interrupted");
  assert.equal(snap(gone).presentation.offers.askAgain, true);
  assert.equal(gone.listCalls.length, 1);
});

test("polling: only the row of THIS question counts (another message id in the list is ignored)", async () => {
  const other = row({ id: "11111111-2222-4333-8444-555555555555", outcome: "answered", content: "SOME OTHER ANSWER" });
  const rig = makeTurnRig({ responders: [DIES], listMessages: replies(page(other)) });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(3000);
  assert.equal(snap(rig).polling, true);
  assert.notEqual(snap(rig).state.text, "SOME OTHER ANSWER");
});

test("polling: no polling when the stream never delivered meta (nothing is known about a stored row)", async () => {
  const rig = makeTurnRig({ responders: [streamOf([])], listMessages: replies(page(STORED_ANSWER)) });
  send(rig);
  await untilIdle(rig);
  assert.equal(snap(rig).polling, false);
  assert.equal(snap(rig).presentation.notice, "interrupted");
  assert.equal(snap(rig).presentation.offers.askAgain, true);
  await rig.time.advance(60_000);
  assert.equal(rig.listCalls.length, 0);
});

test("polling: Stop never starts polling", async () => {
  const rig = makeTurnRig({ responders: [(call) => new Promise<Response>(() => void call)], listMessages: replies(page(STORED_ANSWER)) });
  send(rig);
  await settle();
  rig.store.stop();
  await settle();
  await rig.time.advance(60_000);
  assert.equal(rig.listCalls.length, 0);
});

// ---- 409 duplicate_request ----

const dup = (outcome: string) => () => jsonResponse(409, detail("duplicate_request", SERVER_MESSAGE_SENTINEL, { message_id: META.message_id, outcome }));

test("409 with a stored answer: reload at once and show it with its citations, not the plain notice", async () => {
  const rig = makeTurnRig({ responders: [dup("answered")], listMessages: replies(page(STORED_ANSWER)) });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(0);
  await until(() => !snap(rig).polling);
  assert.equal(rig.listCalls.length, 1);
  assert.equal(snap(rig).state.phase, "done");
  assert.equal(snap(rig).state.text, STORED_ANSWER.content);
  assert.equal(snap(rig).state.citations.length, 1);
  assert.equal(snap(rig).presentation.notice, null, "not the plain 'already received' notice");
  assert.equal(snap(rig).presentation.problem, null);
  assert.equal(snap(rig).wait, null);
  assert.equal(rig.fetch.calls.length, 1, "nothing is sent again");
});

test("409 with a pending row: polls on the gentle schedule until the answer is stored", async () => {
  const rig = makeTurnRig({ responders: [dup("pending")], listMessages: replies(page(row()), page(STORED_ANSWER)) });
  send(rig);
  await untilIdle(rig);
  assert.equal(snap(rig).polling, true);
  assert.equal(rig.listCalls.length, 0);
  await rig.time.advance(3000);
  assert.equal(rig.listCalls.length, 1);
  assert.equal(snap(rig).polling, true);
  await rig.time.advance(5000);
  assert.equal(snap(rig).polling, false);
  assert.equal(snap(rig).state.text, STORED_ANSWER.content);
});

test("409 whose reload never finds the answer ends as interrupted with Ask again", async () => {
  const rig = makeTurnRig({ responders: [dup("pending")], listMessages: replies(page(row())) });
  send(rig);
  await untilIdle(rig);
  await rig.time.advance(POLL_CAP_MS + 1000);
  assert.equal(snap(rig).presentation.notice, "interrupted");
  assert.equal(snap(rig).presentation.offers.askAgain, true);
});

test("409 without a usable message id: nothing to reload, the plain notice stays", async () => {
  const rig = makeTurnRig({ responders: [() => jsonResponse(409, detail("duplicate_request", SERVER_MESSAGE_SENTINEL, { message_id: "not-a-uuid", outcome: "answered" }))], listMessages: replies(page(STORED_ANSWER)) });
  send(rig);
  await untilIdle(rig);
  assert.equal(snap(rig).polling, false);
  assert.equal(snap(rig).presentation.notice, "duplicate");
  await rig.time.advance(60_000);
  assert.equal(rig.listCalls.length, 0);
});

test("a retry after a lost connection (same id) that earns a 409 is answered from the stored row", async () => {
  const rig = makeTurnRig({ responders: [() => Promise.reject(new TypeError("offline")), dup("answered")], listMessages: replies(page(STORED_ANSWER)) });
  send(rig);
  await untilIdle(rig);
  assert.equal(snap(rig).presentation.offers.retry, true);
  assert.equal(snap(rig).wait, null, "a lost connection before any answer has no wait");
  rig.store.retry(SCOPE);
  await untilIdle(rig);
  await rig.time.advance(0);
  await until(() => !snap(rig).polling);
  assert.equal(rig.requestId(1), rig.requestId(0));
  assert.equal(snap(rig).state.text, STORED_ANSWER.content);
});

// ---- privacy ----

test("nothing is logged by the countdown or the polling, and no server text is kept", async () => {
  const spy = installConsoleSpy();
  try {
    const a = makeTurnRig({ responders: [() => jsonResponse(429, detail("chat_busy", SERVER_MESSAGE_SENTINEL, { retry_after_seconds: 3 })), ANSWERED] });
    send(a);
    await untilIdle(a);
    await a.time.advance(3000);
    a.store.retry(SCOPE);
    await untilIdle(a);
    const b = makeTurnRig({ responders: [DIES], listMessages: replies(axios429(), page(STORED_ANSWER)) });
    send(b);
    await untilIdle(b);
    await b.time.advance(60_000);
    assert.doesNotMatch(JSON.stringify(snap(b)), new RegExp(SERVER_MESSAGE_SENTINEL));
  } finally {
    spy.restore();
  }
  assert.deepEqual(spy.calls, []);
});

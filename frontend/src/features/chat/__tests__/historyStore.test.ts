// Step 6b-10: stored conversations inside the turn store (open, earlier messages, pending rows, continue, new chat, reset), over the
// REAL stream client with a fake fetch and a manual clock. No backend, no provider, no real stream.
import test from "node:test";
import assert from "node:assert/strict";
import { installConsoleSpy } from "./chunking.ts";
import { CONVERSATION_ID, settle } from "./streamHarness.ts";
import { META, SERVER_MESSAGE_SENTINEL, STREAMS } from "./chatStreams.ts";
import { makeTurnRig, streamOf, until, untilIdle, SCOPE, type TurnRig } from "./turnRig.ts";
import { MESSAGES_MAX_LOADED, MESSAGES_PAGE_SIZE } from "../history/historyData.ts";
import { SENTINEL, answer, axiosError, messagePage, question, uid } from "./historyFixtures.ts";
import type { MessageItem, MessageListItem } from "../api/chatRestSchemas.ts";

const spy = installConsoleSpy();
const snap = (rig: TurnRig) => rig.store.getSnapshot();

/** One reply per call; the last repeats. A `reject` entry throws. */
function script(...list: Array<MessageListItem | { reject: unknown }>): NonNullable<Parameters<typeof makeTurnRig>[0]["listMessages"]> {
  let n = 0;
  return async () => {
    const item = list[Math.min(n, list.length - 1)];
    n += 1;
    if ("reject" in item) throw item.reject;
    return item;
  };
}

const PAIR = [question(uid(1), "what is a prop"), answer(uid(2), { content: "A prop is an input [S1]." })];

async function opened(...list: Array<MessageListItem | { reject: unknown }>): Promise<TurnRig> {
  const rig = makeTurnRig({ responders: [streamOf(STREAMS.answered)], listMessages: script(...list) });
  rig.store.open(CONVERSATION_ID);
  await until(() => snap(rig).stored.phase !== "loading");
  return rig;
}

test("opening a conversation loads the newest page, pairs the messages and keeps their citations and language", async () => {
  const rig = await opened(messagePage(PAIR));
  assert.deepEqual(rig.listCalls, [{ conversationId: CONVERSATION_ID, limit: MESSAGES_PAGE_SIZE, before: undefined }]);
  const s = snap(rig);
  assert.equal(s.stored.phase, "ready");
  assert.equal(s.conversationId, CONVERSATION_ID);
  assert.equal(s.conversationStarted, true, "the scope is fixed for an opened chat");
  assert.equal(s.turns.length, 1);
  assert.equal(s.turns[0].question, "what is a prop");
  assert.equal(s.turns[0].turn.text, "A prop is an input [S1].");
  assert.equal(s.turns[0].turn.citations.length, 1);
  assert.equal(s.turns[0].turn.language, "en");
  assert.equal(s.turns[0].turn.phase, "done");
  assert.equal(s.stored.hasEarlier, false);
  assert.equal(created(rig), 0);
});

const created = (rig: TurnRig): number => rig.created.count;

test("the loading state is visible before the page arrives", async () => {
  let release: (value: MessageListItem) => void = () => undefined;
  const rig = makeTurnRig({ responders: [], listMessages: () => new Promise<MessageListItem>((resolve) => (release = resolve)) });
  rig.store.open(CONVERSATION_ID);
  assert.equal(snap(rig).stored.phase, "loading");
  release(messagePage(PAIR));
  await until(() => snap(rig).stored.phase === "ready");
});

test("earlier messages are loaded with the id of the first message shown, and put in front", async () => {
  const newest = [question(uid(3), "q2"), answer(uid(4), { content: "second answer" })];
  const older = [question(uid(1), "q1"), answer(uid(2), { content: "first answer" })];
  const rig = await opened(messagePage(newest, true), messagePage(older, false));
  assert.equal(snap(rig).stored.hasEarlier, true);
  rig.store.loadEarlier();
  assert.equal(snap(rig).stored.loadingEarlier, true);
  await until(() => !snap(rig).stored.loadingEarlier);
  assert.deepEqual(rig.listCalls[1], { conversationId: CONVERSATION_ID, limit: MESSAGES_PAGE_SIZE, before: uid(3) });
  assert.deepEqual(snap(rig).turns.map((t) => t.question), ["q1", "q2"]);
  assert.equal(snap(rig).stored.hasEarlier, false);
});

test("an answer whose question is on the older page is held back until the older page arrives", async () => {
  const newest = [answer(uid(2), { content: "answer without its question" }), question(uid(3), "q2"), answer(uid(4))];
  const older = [question(uid(1), "q1")];
  const rig = await opened(messagePage(newest, true), messagePage(older, false));
  assert.deepEqual(snap(rig).turns.map((t) => t.question), ["q2"]);
  rig.store.loadEarlier();
  await until(() => !snap(rig).stored.loadingEarlier);
  assert.deepEqual(snap(rig).turns.map((t) => t.question), ["q1", "q2"]);
  assert.equal(rig.listCalls[1].before, uid(2), "the cursor is the first loaded message, also a held-back one");
});

test("the number of loaded messages is capped; the cap is reported and no more is asked for", async () => {
  const full = (from: number): MessageItem[] =>
    Array.from({ length: MESSAGES_PAGE_SIZE / 2 }, (_, i) => [question(uid(from + i * 2), `q${from + i}`), answer(uid(from + i * 2 + 1))]).flat();
  const pages = Array.from({ length: MESSAGES_MAX_LOADED / MESSAGES_PAGE_SIZE }, (_, i) => messagePage(full(10_000 - i * 100), true));
  const rig = await opened(...pages);
  for (let i = 1; i < pages.length; i++) {
    rig.store.loadEarlier();
    await until(() => !snap(rig).stored.loadingEarlier);
  }
  assert.equal(snap(rig).turns.length, MESSAGES_MAX_LOADED / 2);
  assert.equal(snap(rig).stored.capped, true);
  assert.equal(snap(rig).stored.hasEarlier, false, "no button once the cap is reached");
  const calls = rig.listCalls.length;
  rig.store.loadEarlier();
  await settle();
  assert.equal(rig.listCalls.length, calls, "no request past the cap");
});

test("a failure of the earlier page keeps what is shown and offers it again", async () => {
  const rig = await opened(messagePage(PAIR, true), { reject: axiosError(503, "service_unavailable") }, messagePage([question(uid(0), "older")], false));
  rig.store.loadEarlier();
  await until(() => !snap(rig).stored.loadingEarlier);
  assert.equal(snap(rig).stored.earlierError?.code, "service_unavailable");
  assert.equal(snap(rig).turns.length, 1);
  assert.equal(snap(rig).stored.hasEarlier, true);
  rig.store.loadEarlier();
  await until(() => !snap(rig).stored.loadingEarlier);
  assert.equal(snap(rig).stored.earlierError, null);
  assert.equal(snap(rig).turns.length, 2);
});

test("404 and 403 give the same neutral not-found state, with nothing to tell them apart", async () => {
  const a = await opened({ reject: axiosError(404, "not_found") });
  const b = await opened({ reject: axiosError(403, "permission_denied") });
  const c = await opened({ reject: axiosError(404) });
  for (const rig of [a, b, c]) {
    assert.equal(snap(rig).stored.phase, "not_found");
    assert.equal(snap(rig).stored.error, null, "no error code that could reveal which one it was");
    assert.equal(snap(rig).turns.length, 0);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(snap(a).stored)), JSON.parse(JSON.stringify(snap(b).stored)));
});

test("a failure that may pass is an error with Try again, and Try again loads the chat", async () => {
  const rig = await opened({ reject: axiosError(503, "service_unavailable") }, messagePage(PAIR));
  assert.equal(snap(rig).stored.phase, "error");
  assert.equal(snap(rig).stored.error?.code, "service_unavailable");
  rig.store.retryOpen();
  await until(() => snap(rig).stored.phase === "ready");
  assert.equal(snap(rig).turns.length, 1);
});

test("a network failure while loading is an error, not a not-found", async () => {
  const rig = await opened({ reject: { isAxiosError: true, name: "AxiosError", message: SENTINEL } });
  assert.equal(snap(rig).stored.phase, "error");
  assert.equal(snap(rig).stored.error?.code, "network_error");
});

test("the server's text and the request never reach the snapshot", async () => {
  const rig = await opened({ reject: axiosError(500, "internal_error") });
  const json = JSON.stringify(snap(rig));
  assert.ok(!json.includes(SENTINEL));
  assert.ok(!json.includes(SERVER_MESSAGE_SENTINEL));
  assert.ok(!json.includes("Bearer"));
});

test("an id that is not a uuid is a not-found state and no request is made", async () => {
  const rig = makeTurnRig({ responders: [], listMessages: script(messagePage(PAIR)) });
  rig.store.open("../../etc/passwd");
  assert.equal(snap(rig).stored.phase, "not_found");
  await settle();
  assert.equal(rig.listCalls.length, 0);
});

test("a pending answer is looked for by the existing poller, and shows when it is stored", async () => {
  const pending = answer(uid(2), { outcome: "pending", content: "", citations: [] });
  const stored = answer(uid(2), { content: "The finished answer [S1]." });
  const rig = await opened(messagePage([question(uid(1), "q"), pending]), messagePage([question(uid(1), "q"), stored]));
  assert.equal(snap(rig).polling, true);
  assert.equal(snap(rig).turns[0].turn.text, "");
  await rig.time.advance(3_000);
  await until(() => !snap(rig).polling);
  assert.equal(snap(rig).turns[0].turn.text, "The finished answer [S1].");
  assert.equal(snap(rig).turns[0].turn.phase, "done");
});

test("stored refusal, truncated, interrupted, fallback and schedule rows show the same notices as live turns", async () => {
  const rows: MessageItem[] = [];
  const outcomes: Array<[string, Partial<MessageItem>]> = [
    ["refused_by_model", {}],
    ["truncated", {}],
    ["interrupted", { partial: true }],
    ["fallback_retrieval_only", {}],
    ["schedule_answered", { route: "schedule", citations: [] }],
    ["some_future_outcome", {}],
  ];
  outcomes.forEach(([outcome, over], i) => rows.push(question(uid(100 + i * 2), `q${i}`), answer(uid(101 + i * 2), { outcome, ...over })));
  const rig = await opened(messagePage(rows));
  assert.deepEqual(
    snap(rig).turns.map((t) => t.notice),
    ["refused", "truncated", "interrupted", "passages_only", "schedule", "unknown_outcome"],
  );
});

test("a stored row that failed shows no answer text", async () => {
  const rig = await opened(messagePage([question(uid(1)), answer(uid(2), { outcome: "error", content: SENTINEL, citations: [] })]));
  assert.ok(!JSON.stringify(snap(rig).turns).includes(SENTINEL));
});

test("a question of an opened chat uses the normal send path in the SAME conversation and creates none", async () => {
  const rig = await opened(messagePage(PAIR));
  rig.store.send("a follow up", SCOPE);
  await untilIdle(rig);
  assert.equal(rig.created.count, 0);
  assert.equal(rig.fetch.calls.length, 1);
  assert.match(rig.fetch.calls[0].url, new RegExp(`/chat/conversations/${CONVERSATION_ID}/messages$`));
  assert.equal(snap(rig).turns.length, 2);
  assert.equal(snap(rig).turns[1].turn.phase, "done");
  assert.equal(snap(rig).turns[1].question, "a follow up");
});

test("sending is refused while the stored chat is still loading", async () => {
  const rig = makeTurnRig({ responders: [streamOf(STREAMS.answered)], listMessages: () => new Promise<MessageListItem>(() => undefined) });
  rig.store.open(CONVERSATION_ID);
  rig.store.send("too early", SCOPE);
  await settle();
  assert.equal(rig.fetch.calls.length, 0);
  assert.equal(snap(rig).turns.length, 0);
});

test("New chat aborts a running turn, forgets the conversation and the scope lock, and shows nothing", async () => {
  const rig = makeTurnRig({ responders: [(call) => new Promise((_, reject) => call.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))] });
  rig.store.send("a question", SCOPE);
  await until(() => rig.fetch.calls.length === 1);
  assert.equal(snap(rig).state.phase, "connecting");
  rig.store.newChat();
  const s = snap(rig);
  assert.equal(s.turns.length, 0);
  assert.equal(s.conversationStarted, false);
  assert.equal(s.conversationId, null);
  assert.equal(s.stored.phase, "none");
  assert.equal(rig.fetch.calls[0].signal?.aborted, true);
});

test("a reset (logout, another user) drops the opened chat, and a late page is ignored", async () => {
  let release: (value: MessageListItem) => void = () => undefined;
  const rig = makeTurnRig({ responders: [], listMessages: () => new Promise<MessageListItem>((resolve) => (release = resolve)) });
  rig.store.open(CONVERSATION_ID);
  rig.store.reset();
  release(messagePage(PAIR));
  await settle();
  await settle();
  assert.equal(snap(rig).turns.length, 0);
  assert.equal(snap(rig).conversationId, null);
  assert.equal(snap(rig).stored.phase, "none");
});

test("a page that arrives for a conversation that was left is ignored", async () => {
  const other = "7a94fb23-8299-4628-a686-20fbb42514ce";
  const releases: Array<(value: MessageListItem) => void> = [];
  const rig = makeTurnRig({ responders: [], listMessages: () => new Promise<MessageListItem>((resolve) => releases.push(resolve)) });
  rig.store.open(CONVERSATION_ID);
  rig.store.open(other);
  releases[0](messagePage([question(uid(1), "from the first chat"), answer(uid(2))]));
  await settle();
  assert.equal(snap(rig).turns.length, 0, "the first chat's page must not show");
  releases[1](messagePage([question(uid(3), "from the second chat"), answer(uid(4))]));
  await until(() => snap(rig).stored.phase === "ready");
  assert.deepEqual(snap(rig).turns.map((t) => t.question), ["from the second chat"]);
  assert.equal(snap(rig).conversationId, other);
});

test("a second user's store is a different object and starts with nothing", async () => {
  const first = await opened(messagePage(PAIR));
  const second = makeTurnRig({ responders: [] });
  assert.equal(snap(first).turns.length, 1);
  assert.equal(snap(second).turns.length, 0);
  assert.equal(snap(second).conversationId, null);
  assert.equal(snap(second).stored.phase, "none");
});

test("nothing is logged", () => {
  assert.deepEqual(spy.calls, []);
});

void META;

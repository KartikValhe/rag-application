// Step 6b-10, housekeeping: one table of default waits, the daily limit without a countdown, the "later" text above one hour,
// and no server `error.message` in the turn state (B140). node:test over the real store and a manual clock.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CHAT_ERROR_TABLE, mapChatErrorCode } from "../errors/chatErrors.ts";
import { DEFAULT_WAIT_SECONDS, waitSecondsFor, hasCountdown } from "../limits/waitPolicy.ts";
import { DISPLAY_CAP_SECONDS, LATER_ABOVE_SECONDS, displayOf, nextTickMs, startCountdown } from "../limits/countdown.ts";
import { decideRetry } from "../stream/retryDecision.ts";
import { initialTurnState, turnReducer } from "../turn/reducer.ts";
import { presentTurn, endFromError } from "../turn/presentTurn.ts";
import { en } from "../i18n/en.ts";
import { mr } from "../i18n/mr.ts";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts.ts";
import { detail, jsonResponse } from "./streamHarness.ts";
import { makeTurnRig, SCOPE, until } from "./turnRig.ts";
import { SERVER_MESSAGE_SENTINEL, wire } from "./chatStreams.ts";

const chatDir = path.resolve(import.meta.dirname ?? ".", "..");

test("one table of default waits: the countdown and the retry table agree for every code that waits", () => {
  const waiting = Object.keys(CHAT_ERROR_TABLE).filter((code) => decideRetry({ kind: "http_error", error: mapChatErrorCode(code) }).send === "after_wait");
  assert.ok(waiting.length >= 8, "the codes that wait were found");
  for (const code of waiting) {
    assert.ok(Object.prototype.hasOwnProperty.call(DEFAULT_WAIT_SECONDS, code), `${code} has an entry in the one table`);
    const error = mapChatErrorCode(code); // no retry_after_seconds: the default is what counts
    assert.equal(decideRetry({ kind: "http_error", error }).waitSeconds, waitSecondsFor(error), code);
  }
  for (const code of Object.keys(DEFAULT_WAIT_SECONDS)) assert.ok(waiting.includes(code), `${code} is in the table and waits`);
  // The values themselves (B150): 503 and 500 are no longer 30 s in one place and 60 s and 15 s in the other.
  assert.equal(decideRetry({ kind: "http_error", error: mapChatErrorCode("service_unavailable") }).waitSeconds, 60);
  assert.equal(decideRetry({ kind: "http_error", error: mapChatErrorCode("internal_error") }).waitSeconds, 15);
});

test("a number from the server still wins over the table, in both places", () => {
  const error = { ...mapChatErrorCode("chat_rate_limit_exceeded"), retryAfterSeconds: 47 };
  assert.equal(waitSecondsFor(error), 47);
  assert.equal(decideRetry({ kind: "http_error", error }).waitSeconds, 47);
});

test("the retry RULES did not change: the same codes wait, edit, show the stored row or do nothing", () => {
  const rule = (code: string) => decideRetry({ kind: "http_error", error: mapChatErrorCode(code) });
  assert.equal(rule("chat_daily_limit_reached").send, "after_wait", "the rule table is untouched; the screen simply starts no countdown for it");
  assert.equal(rule("invalid_message").send, "after_edit");
  assert.equal(rule("duplicate_request").send, "no");
  assert.equal(rule("not_found").send, "no");
});

test("above one hour the countdown says 'later', between two minutes and an hour it says 'a few minutes'", () => {
  assert.equal(LATER_ABOVE_SECONDS, 3600);
  assert.equal(DISPLAY_CAP_SECONDS, 120);
  const at = (seconds: number) => displayOf(startCountdown(0, seconds), 0).kind;
  assert.equal(at(90), "seconds");
  assert.equal(at(121), "minutes");
  assert.equal(at(3600), "minutes");
  assert.equal(at(3601), "later");
  assert.equal(at(86_400), "later");
  // The text changes when 3,600 s are left: the timer lands on that moment (never later than a minute, never a busy loop).
  const c = startCountdown(0, 7200);
  assert.equal(nextTickMs(c, 0), 60_000);
  const near = startCountdown(0, 3601);
  assert.equal(nextTickMs(near, 0), 1000);
  assert.equal(displayOf(near, 1000).kind, "minutes");
});

test("the 'later' text exists in both languages", () => {
  assert.match(en["limit.later"], /later/i);
  assert.ok(mr["limit.later"].length > 3);
  assert.notEqual(mr["limit.later"], en["limit.later"]);
  assert.ok(!/\{n\}/.test(en["limit.later"]));
});

test("the daily limit has its own text, in both languages, without a number and without 'a few minutes'", () => {
  const text = CHAT_ERROR_TEXTS.chat_daily_limit_reached;
  assert.match(text.en, /today/i);
  assert.match(text.en, /later/i);
  assert.ok(!/\{n\}|minute|second/i.test(text.en));
  assert.ok(text.mr.length > 10 && text.mr !== text.en);
  assert.ok(!/\{n\}/.test(text.mr));
});

test("a daily limit starts no countdown and offers no Try again; any other long wait does count down", async () => {
  const daily = makeTurnRig({ responders: [() => jsonResponse(429, detail("chat_daily_limit_reached", SERVER_MESSAGE_SENTINEL, { retry_after_seconds: 50_000 }))] });
  daily.store.send("q", SCOPE);
  await until(() => daily.store.getSnapshot().state.phase === "error");
  const s = daily.store.getSnapshot();
  assert.equal(s.wait, null, "no countdown");
  assert.equal(daily.time.pending(), 0, "no timer either");
  assert.equal(s.presentation.problem?.code, "chat_daily_limit_reached");
  assert.equal(s.presentation.offers.retry, false);
  daily.store.retry(SCOPE);
  assert.equal(daily.fetch.calls.length, 1, "Try again sends nothing");

  const other = makeTurnRig({ responders: [() => jsonResponse(429, detail("chat_rate_limit_exceeded", SERVER_MESSAGE_SENTINEL, { retry_after_seconds: 5000 }))] });
  other.store.send("q", SCOPE);
  await until(() => other.store.getSnapshot().state.phase === "error");
  const wait = other.store.getSnapshot().wait;
  assert.equal(wait?.phase, "counting");
  assert.equal(wait?.display.kind, "later");
  assert.equal(hasCountdown("chat_rate_limit_exceeded"), true);
  assert.equal(hasCountdown("chat_daily_limit_reached"), false);
});

test("presentTurn never offers Try again for the daily limit, but still does for the other waits", () => {
  const failed = (code: string) => turnReducer(turnReducer(initialTurnState, { type: "send", clientRequestId: "r" }), { type: "failed", code });
  const daily = mapChatErrorCode("chat_daily_limit_reached");
  assert.equal(presentTurn(failed("chat_daily_limit_reached"), endFromError(daily)).offers.retry, false);
  assert.equal(presentTurn(failed("chat_daily_limit_reached"), null).offers.retry, false);
  assert.equal(presentTurn(failed("chat_rate_limit_exceeded"), endFromError(mapChatErrorCode("chat_rate_limit_exceeded"))).offers.retry, true);
});

test("the turn state has no server message field: the reducer and its types dropped it (B140)", () => {
  assert.equal("errorMessage" in initialTurnState, false);
  const started = turnReducer(initialTurnState, { type: "send", clientRequestId: "r" });
  const meta = turnReducer(started, { type: "event", event: { name: "meta", data: { message_id: "m", user_message_id: "u", route: "rag", language: "en" } } as never });
  const failed = turnReducer(meta, { type: "event", event: { name: "error", data: { code: "stream_interrupted", message: SERVER_MESSAGE_SENTINEL, partial: false } } as never });
  assert.equal(failed.errorCode, "stream_interrupted");
  assert.ok(!JSON.stringify(failed).includes(SERVER_MESSAGE_SENTINEL), "the server's text is not kept anywhere in the state");
  for (const file of ["turn/types.ts", "turn/reducer.ts", "controller/chatTurnStore.ts", "controller/storedTurn.ts"]) {
    assert.ok(!/errorMessage/.test(fs.readFileSync(path.join(chatDir, file), "utf-8")), `${file} still mentions errorMessage`);
  }
});

test("a server message in a stream error never reaches the store's snapshot", async () => {
  const rig = makeTurnRig({ responders: [(call) => new Response(`${wire.meta()}${wire.error("stream_interrupted", true)}`, { status: 200, headers: { "content-type": "text/event-stream" }, ...(call.signal ? {} : {}) })] });
  rig.store.send("q", SCOPE);
  await until(() => rig.store.getSnapshot().state.phase === "error");
  assert.ok(!JSON.stringify(rig.store.getSnapshot()).includes(SERVER_MESSAGE_SENTINEL));
});

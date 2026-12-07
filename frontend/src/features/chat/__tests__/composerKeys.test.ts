import test from "node:test";
import assert from "node:assert/strict";
import { decideEnter, questionStatus, canSendQuestion, showCounter, stopTapIgnored, STOP_GUARD_MS, type EnterKeyInfo } from "../page/composerKeys.ts";

// Step 6b-6: the pure rules of the composer. The component only wires them to events.

const key = (over: Partial<EnterKeyInfo> = {}): EnterKeyInfo => ({
  key: "Enter",
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  isComposing: false,
  keyCode: 13,
  ...over,
});
const desktop = { touch: false, composing: false };
const touch = { touch: true, composing: false };

test("hardware keyboard: Enter sends, Shift+Enter is a newline (the default action)", () => {
  assert.equal(decideEnter(key(), desktop), "send");
  assert.equal(decideEnter(key({ shiftKey: true }), desktop), "default");
});

test("touch device: Enter is a newline, never a send", () => {
  assert.equal(decideEnter(key(), touch), "default");
  assert.equal(decideEnter(key({ shiftKey: true }), touch), "default");
});

test("IME composition: Enter never sends, whichever signal says so", () => {
  assert.equal(decideEnter(key({ isComposing: true }), desktop), "default", "isComposing on the event");
  assert.equal(decideEnter(key(), { touch: false, composing: true }), "default", "composition events seen by the component");
  assert.equal(decideEnter(key({ keyCode: 229 }), desktop), "default", "keyCode 229 (Safari reports it after compositionend)");
  assert.equal(decideEnter(key({ isComposing: true, keyCode: 229 }), { touch: false, composing: true }), "default");
});

test("other keys and modifier combinations never send", () => {
  assert.equal(decideEnter(key({ key: "a", keyCode: 65 }), desktop), "default");
  assert.equal(decideEnter(key({ key: " ", keyCode: 32 }), desktop), "default");
  assert.equal(decideEnter(key({ ctrlKey: true }), desktop), "default");
  assert.equal(decideEnter(key({ altKey: true }), desktop), "default");
  assert.equal(decideEnter(key({ metaKey: true }), desktop), "default");
});

test("question status: empty, blank, normal, exactly 500, 501", () => {
  assert.deepEqual(
    { empty: questionStatus("").empty, count: questionStatus("").count, prepared: questionStatus("").prepared },
    { empty: true, count: 0, prepared: null },
  );
  assert.equal(questionStatus("   \n\t ").empty, true);
  const ok = questionStatus("  what   is\n a prop  ");
  assert.equal(ok.prepared, "what is a prop");
  assert.equal(ok.count, 14);
  assert.equal(ok.empty, false);
  assert.equal(ok.tooLong, false);
  assert.equal(ok.limit, 500);
  assert.equal(questionStatus("a".repeat(500)).tooLong, false);
  assert.equal(questionStatus("a".repeat(500)).prepared, "a".repeat(500));
  const long = questionStatus("a".repeat(501));
  assert.equal(long.tooLong, true);
  assert.equal(long.count, 501);
  assert.equal(long.prepared, null);
  assert.equal(long.errorCode, "message_too_long");
  assert.equal(questionStatus("").errorCode, "invalid_message");
  assert.equal(ok.errorCode, null);
});

test("question status counts characters as a person does (code points, white space collapsed)", () => {
  assert.equal(questionStatus("😀".repeat(500)).tooLong, false);
  assert.equal(questionStatus("😀".repeat(501)).tooLong, true);
  assert.equal(questionStatus("प्रश्न   क्रमांक").count, "प्रश्न क्रमांक".length);
  assert.equal(questionStatus("a    b").count, 3);
});

test("send is allowed only for a valid question, when enabled, and not while a turn runs", () => {
  const ok = questionStatus("hello");
  assert.equal(canSendQuestion(ok, { busy: false, enabled: true }), true);
  assert.equal(canSendQuestion(ok, { busy: true, enabled: true }), false, "turn running");
  assert.equal(canSendQuestion(ok, { busy: false, enabled: false }), false, "not enabled (no scope or not connected)");
  assert.equal(canSendQuestion(questionStatus(""), { busy: false, enabled: true }), false, "empty");
  assert.equal(canSendQuestion(questionStatus("   "), { busy: false, enabled: true }), false, "blank");
  assert.equal(canSendQuestion(questionStatus("a".repeat(501)), { busy: false, enabled: true }), false, "too long");
});

// Step 6b-13: the character counter shows only when the text is at or above 80% of the limit, or over it.
test("the counter is hidden below 80% of the limit and shown at 80% and above (and over the limit)", () => {
  assert.equal(showCounter(questionStatus("")), false);
  assert.equal(showCounter(questionStatus("hello")), false);
  assert.equal(showCounter(questionStatus("a".repeat(399))), false, "399 of 500 is below 80%");
  assert.equal(showCounter(questionStatus("a".repeat(400))), true, "400 of 500 is exactly 80%");
  assert.equal(showCounter(questionStatus("a".repeat(500))), true);
  assert.equal(showCounter(questionStatus("a".repeat(501))), true, "over the limit");
  // The count is the cleaned one, so white space does not bring the counter in early.
  assert.equal(showCounter(questionStatus(`${"a".repeat(100)}${" ".repeat(600)}b`)), false);
});

// Step 6b-12b: Stop takes the place of Send, so the second tap of a quick double tap on Send lands on Stop. A pointer tap in the first
// moment after a send stops nothing. The click count alone is not enough (a slow double tap, or a test tool, gives two first clicks).
test("a pointer tap on Stop within the guard time after a send is ignored; at and after the guard time it stops", () => {
  assert.equal(STOP_GUARD_MS, 400);
  assert.equal(stopTapIgnored({ detail: 1, sentAtMs: 1000, nowMs: 1001 }), true, "right after the send");
  assert.equal(stopTapIgnored({ detail: 1, sentAtMs: 1000, nowMs: 1000 + STOP_GUARD_MS - 1 }), true, "just inside the guard time");
  assert.equal(stopTapIgnored({ detail: 1, sentAtMs: 1000, nowMs: 1000 + STOP_GUARD_MS }), false, "at the guard time");
  assert.equal(stopTapIgnored({ detail: 1, sentAtMs: 1000, nowMs: 5000 }), false, "a deliberate Stop later");
});

test("the second click of a double click (detail 2 or more) never stops, as before", () => {
  assert.equal(stopTapIgnored({ detail: 2, sentAtMs: 1000, nowMs: 9000 }), true);
  assert.equal(stopTapIgnored({ detail: 3, sentAtMs: null, nowMs: 9000 }), true);
});

test("a keyboard press (detail 0) is never ignored, and neither is a Stop with no send of this box before it", () => {
  assert.equal(stopTapIgnored({ detail: 0, sentAtMs: 1000, nowMs: 1001 }), false, "keyboard right after a send");
  assert.equal(stopTapIgnored({ detail: 1, sentAtMs: null, nowMs: 1001 }), false, "a turn that did not start from this box (for example Try again)");
});

test("a clock that went backwards does not lock Stop for ever", () => {
  assert.equal(stopTapIgnored({ detail: 1, sentAtMs: 9000, nowMs: 1000 }), false);
});

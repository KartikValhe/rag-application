// Step 6b-10: the pure parts of history, stored chats and feedback. node:test, no DOM.
import test from "node:test";
import assert from "node:assert/strict";
import { HISTORY_MAX_ROWS, HISTORY_PAGE_SIZE, MESSAGES_MAX_LOADED, MESSAGES_PAGE_SIZE, formatChatDate, isConversationId, nextHistoryCursor } from "../history/historyData.ts";
import { pairMessages } from "../controller/storedPairs.ts";
import { FEEDBACK_COMMENT_MAX_CHARS, commentLength, feedbackAllowed } from "../feedback/feedbackRules.ts";
import { chatKeys } from "../page/chatKeys.ts";
import { initialTurnState } from "../turn/reducer.ts";
import { answer, question, uid } from "./historyFixtures.ts";

test("the page sizes and caps are fixed numbers within the contract", () => {
  assert.equal(HISTORY_PAGE_SIZE, 20);
  assert.equal(HISTORY_MAX_ROWS, 100);
  assert.equal(MESSAGES_PAGE_SIZE, 30);
  assert.equal(MESSAGES_MAX_LOADED, 300);
  for (const n of [HISTORY_PAGE_SIZE, MESSAGES_PAGE_SIZE]) assert.ok(n >= 1 && n <= 50, "contract: limit is 1 to 50");
  assert.equal(HISTORY_MAX_ROWS % HISTORY_PAGE_SIZE, 0);
  assert.equal(MESSAGES_MAX_LOADED % MESSAGES_PAGE_SIZE, 0);
});

test("the history cursor is dropped at the overall cap", () => {
  assert.equal(nextHistoryCursor("abc", 20), "abc");
  assert.equal(nextHistoryCursor("abc", HISTORY_MAX_ROWS - 1), "abc");
  assert.equal(nextHistoryCursor("abc", HISTORY_MAX_ROWS), null);
  assert.equal(nextHistoryCursor("abc", HISTORY_MAX_ROWS + 20), null);
  assert.equal(nextHistoryCursor(null, 5), null);
});

test("a conversation id must be a canonical uuid before any request is made", () => {
  assert.equal(isConversationId(uid(1)), true);
  assert.equal(isConversationId("6F84FB23-8299-4628-A686-20FBB42514CD"), true);
  for (const bad of ["", "abc", "../../etc/passwd", "6f84fb23-8299-4628-a686-20fbb42514c", `${uid(1)}x`, `${uid(1)}/messages`, "<script>", "6f84fb23829946-28a686-20fbb42514cd", undefined, null, 5, {}]) {
    assert.equal(isConversationId(bad), false, String(bad));
  }
});

test("the date uses the UI language and Latin digits in both languages", () => {
  const iso = "2026-11-29T13:16:12.897229Z";
  const en = formatChatDate(iso, "en", "UTC");
  const mr = formatChatDate(iso, "mr", "UTC");
  assert.match(en, /2026/);
  assert.match(en, /29/);
  assert.match(en, /Nov/);
  assert.match(mr, /2026/, "Latin digits in Marathi");
  assert.match(mr, /29/);
  assert.doesNotMatch(mr, /[०-९]/, "no Devanagari digits");
  assert.match(mr, /[ऀ-ॿ]/, "the month is written in Marathi");
  assert.notEqual(en, mr);
  assert.equal(formatChatDate("not a date", "en"), "");
  assert.equal(formatChatDate("", "mr"), "");
});

test("messages are paired into turns; an answer whose question is on an older page waits", () => {
  const rows = [question(uid(1), "q1"), answer(uid(2)), question(uid(3), "q2"), answer(uid(4))];
  const full = pairMessages(rows, false);
  assert.deepEqual(full.map((p) => [p.question?.content, p.answer?.id]), [["q1", uid(2)], ["q2", uid(4)]]);
  // The page starts with an answer: its question is still on the older page, so it is held back while more exists.
  const cut = pairMessages([answer(uid(2)), question(uid(3), "q2"), answer(uid(4))], true);
  assert.deepEqual(cut.map((p) => p.answer?.id), [uid(4)]);
  // With nothing older, the lone answer is shown without a question.
  const alone = pairMessages([answer(uid(2))], false);
  assert.equal(alone.length, 1);
  assert.equal(alone[0].question, null);
  // A question with no answer row is kept (the turn died before it was written).
  const unanswered = pairMessages([question(uid(1), "q1")], false);
  assert.equal(unanswered.length, 1);
  assert.equal(unanswered[0].answer, null);
});

test("feedback is offered on completed answers only, and never on schedule answers or errors", () => {
  const done = (outcome: string, over = {}) => ({ ...initialTurnState, phase: "done" as const, messageId: uid(9), outcome: outcome as never, route: "rag", ...over });
  for (const outcome of ["answered", "truncated", "not_found", "refused_by_model", "no_valid_citations", "fallback_retrieval_only", "budget_retrieval_only"]) {
    assert.equal(feedbackAllowed(done(outcome)), true, outcome);
  }
  for (const outcome of ["schedule_answered", "schedule_no_timetable", "clarify", "unknown", "interrupted", "cancelled", "error", "blocked_leak", "pending"]) {
    assert.equal(feedbackAllowed(done(outcome)), false, outcome);
  }
  assert.equal(feedbackAllowed(done("answered", { route: "schedule" })), false);
  assert.equal(feedbackAllowed(done("answered", { messageId: null })), false);
  for (const phase of ["idle", "connecting", "streaming", "error", "interrupted", "cancelled"] as const) {
    assert.equal(feedbackAllowed({ ...done("answered"), phase }), false, phase);
  }
});

test("the comment length counts characters as a person does, after cleaning", () => {
  assert.equal(FEEDBACK_COMMENT_MAX_CHARS, 500);
  assert.equal(commentLength("  a   b  "), 3);
  assert.equal(commentLength("\u{1F600}".repeat(500)), 500);
  assert.equal(commentLength("x".repeat(501)), 501);
  assert.equal(commentLength(""), 0);
});

test("every chat query key carries the user id, and a key cannot be built without one", () => {
  const user = "user-123";
  for (const key of [chatKeys.root(user), chatKeys.scopeClasses(user), chatKeys.conversations(user), chatKeys.conversation(user, uid(1))]) {
    assert.ok(key.includes(user), JSON.stringify(key));
    assert.equal(key[0], "chat");
    assert.equal(key[1], user);
  }
  assert.throws(() => chatKeys.conversations(""));
  assert.throws(() => chatKeys.conversation("", uid(1)));
  assert.throws(() => chatKeys.conversation(undefined as never, uid(1)));
  assert.notDeepEqual(chatKeys.conversations("a"), chatKeys.conversations("b"));
  assert.notDeepEqual(chatKeys.conversation("a", uid(1)), chatKeys.conversation("b", uid(1)));
});

/* eslint-disable no-console -- these tests replace console methods to prove that nothing is logged */
import test from "node:test";
import assert from "node:assert/strict";
import {
  ConversationSchema,
  ConversationListSchema,
  MessageListSchema,
  FeedbackSchema,
  validateChatResponse,
} from "../api/chatRestSchemas.ts";

const U1 = "6f84fb23-8299-4628-a686-20fbb42514cd";
const U2 = "d64c4fcf-6a6b-4e8d-81ed-a9005d53fb73";
const U3 = "a2213644-6662-4db9-8d0a-637096f300eb";

// Fields that must never reach the UI, planted at every level of every response.
const STAFF = { provider: "groq", model_key: "m-1", document_id: "doc-secret", file_name: "secret.pdf", score: 0.97, flagged: true };

const conversation = () => ({
  id: U1,
  class: { id: U2, name: "10-A", ...STAFF },
  subject: { id: U3, name: "Math", ...STAFF },
  title: "what is a prop",
  created_at: "2026-11-29T13:16:12.897229Z",
  last_message_at: "2026-11-29T13:16:14.952791Z",
  message_count: 2,
  ...STAFF,
});

const citation = () => ({
  label: "S1",
  document_title: "Intro",
  location_kind: "page",
  page_start: 3,
  page_end: 3,
  heading_path: "A > B",
  snippet: "text",
  ...STAFF,
});

const message = () => ({
  id: U1,
  role: "assistant",
  content: "A prop [S1].",
  created_at: "2026-11-29T13:16:14.171541Z",
  route: "rag",
  outcome: "answered",
  language: "en",
  citations: [citation()],
  feedback: { rating: "up", comment: null, updated_at: "2026-11-29T13:16:16Z", ...STAFF },
  partial: false,
  ...STAFF,
});

function assertNoStaffFields(value: unknown) {
  const json = JSON.stringify(value);
  for (const key of Object.keys(STAFF)) assert.ok(!json.includes(`"${key}"`), `${key} leaked`);
  for (const v of ["groq", "m-1", "doc-secret", "secret.pdf"]) assert.ok(!json.includes(v), `${v} leaked`);
}

test("conversation: unknown and staff-only fields are stripped at every level", () => {
  const r = validateChatResponse(ConversationSchema, conversation(), "conversation");
  assert.ok(r.ok);
  assert.equal(r.data.class.name, "10-A");
  assert.equal(r.data.subject?.name, "Math");
  assertNoStaffFields(r.data);
});

test("conversation list: stripped inside items", () => {
  const r = validateChatResponse(ConversationListSchema, { items: [conversation()], next_cursor: null, ...STAFF }, "conversation_list");
  assert.ok(r.ok);
  assert.equal(r.data.items.length, 1);
  assertNoStaffFields(r.data);
});

test("message list: stripped in messages, citations and feedback", () => {
  const r = validateChatResponse(MessageListSchema, { items: [message()], has_more: false, ...STAFF }, "message_list");
  assert.ok(r.ok);
  assert.equal(r.data.items[0].citations[0].label, "S1");
  assert.equal(r.data.items[0].feedback?.rating, "up");
  assertNoStaffFields(r.data);
});

test("feedback: stripped", () => {
  const r = validateChatResponse(FeedbackSchema, { rating: "down", comment: "x", updated_at: "2026-11-29T13:16:16Z", ...STAFF }, "feedback");
  assert.ok(r.ok);
  assertNoStaffFields(r.data);
});

test("a question row (null route, outcome, language, feedback) is valid", () => {
  const q = { ...message(), role: "user", route: null, outcome: null, language: null, citations: [], feedback: null };
  const r = validateChatResponse(MessageListSchema, { items: [q], has_more: true }, "message_list");
  assert.ok(r.ok);
});

test("a bad response is a result value with no payload text and no logging", () => {
  const CANARY = "CANARY-9f3a-student-question";
  const logged: unknown[][] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  console.log = console.error = console.warn = console.info = (...a: unknown[]) => void logged.push(a);
  try {
    const bad = { ...conversation(), id: 12345, title: 99, message_count: CANARY, class: CANARY };
    const r = validateChatResponse(ConversationSchema, bad, "conversation");
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.error.code, "schema_mismatch");
      assert.equal(r.error.what, "conversation");
      assert.ok(!JSON.stringify(r).includes(CANARY));
    }
    const r2 = validateChatResponse(ConversationSchema, CANARY, "conversation");
    assert.equal(r2.ok, false);
    assert.ok(!JSON.stringify(r2).includes(CANARY));
  } finally {
    Object.assign(console, orig);
  }
  assert.deepEqual(logged, []);
});

test("an unknown rating or role is a mismatch, not a crash", () => {
  assert.equal(validateChatResponse(FeedbackSchema, { rating: "meh", comment: null, updated_at: "x" }, "feedback").ok, false);
  const m = { ...message(), role: "system" };
  assert.equal(validateChatResponse(MessageListSchema, { items: [m], has_more: false }, "message_list").ok, false);
});

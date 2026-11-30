import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import axios, { type InternalAxiosRequestConfig, type AxiosResponse } from "axios";
import {
  createChatApi,
  prepareQuestion,
  questionLength,
  buildMessageBody,
  QUESTION_MAX_CHARS,
  FEEDBACK_COMMENT_MAX_CHARS,
} from "../api/chatApi.ts";
import { ChatInputError } from "../api/chatClientErrors.ts";
import { SCHEMA_MISMATCH_NAME } from "../../../api/errorMessages.ts";

// Same trick as documentsApi.test.ts: the real client uses import.meta.env, so read its default baseURL.
const clientSource = readFileSync(new URL("../../../api/client.ts", import.meta.url), "utf8");
const BASE_URL = /baseURL:\s*import\.meta\.env\.VITE_API_URL\s*\|\|\s*"([^"]+)"/.exec(clientSource)?.[1] ?? "";

const U1 = "6f84fb23-8299-4628-a686-20fbb42514cd";
const U2 = "d64c4fcf-6a6b-4e8d-81ed-a9005d53fb73";
const U3 = "a2213644-6662-4db9-8d0a-637096f300eb";
const REQ = "0b6d3f0e-4a47-4e53-9d8f-6c4d7f2d9b11";

interface Call {
  method: string;
  url: string;
  fullUri: string;
  body: unknown;
}

function mock(handler: (c: InternalAxiosRequestConfig) => { status?: number; data: unknown }) {
  const calls: Call[] = [];
  const client = axios.create({
    baseURL: BASE_URL,
    adapter: async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
      calls.push({
        method: (config.method ?? "").toUpperCase(),
        url: config.url ?? "",
        fullUri: axios.getUri(config),
        body: typeof config.data === "string" && config.data ? JSON.parse(config.data) : undefined,
      });
      const r = handler(config);
      return { data: r.data, status: r.status ?? 200, statusText: "OK", headers: {}, config };
    },
  });
  return { client, calls };
}

const conv = {
  id: U1,
  class: { id: U2, name: "10-A" },
  subject: { id: U3, name: "Math" },
  title: null,
  created_at: "2026-11-29T13:16:12Z",
  last_message_at: "2026-11-29T13:16:12Z",
  message_count: 0,
};
const msgPage = { items: [], has_more: false };
const fb = { rating: "up", comment: "ok", updated_at: "2026-11-29T13:16:16Z" };

test("base URL was read from client.ts", () => assert.ok(BASE_URL.length > 0));

test("createConversation: POST /chat/conversations with class_id and subject_id", async () => {
  const { client, calls } = mock(() => ({ status: 201, data: conv }));
  const r = await createChatApi(client).createConversation({ class_id: U2, subject_id: U3 });
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].fullUri, `${BASE_URL}/chat/conversations`);
  assert.deepEqual(calls[0].body, { class_id: U2, subject_id: U3 });
  assert.equal(r.id, U1);
});

test("createConversation: a missing, null or malformed subject or class is refused locally", async () => {
  const { client, calls } = mock(() => ({ data: conv }));
  const api = createChatApi(client);
  // @ts-expect-error the subject is required in v1: null is not offered by the type
  await assert.rejects(api.createConversation({ class_id: U2, subject_id: null }), ChatInputError);
  // @ts-expect-error the subject is required in v1
  await assert.rejects(api.createConversation({ class_id: U2 }), ChatInputError);
  await assert.rejects(api.createConversation({ class_id: "x", subject_id: U3 }), ChatInputError);
  await assert.rejects(api.createConversation({ class_id: U2, subject_id: "../x" }), ChatInputError);
  assert.equal(calls.length, 0);
});

test("listConversations: GET with class_id, cursor and limit as query", async () => {
  const { client, calls } = mock(() => ({ data: { items: [conv], next_cursor: "abc" } }));
  const r = await createChatApi(client).listConversations({ class_id: U2, cursor: "abc", limit: 20 });
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url, "/chat/conversations");
  assert.equal(calls[0].fullUri, `${BASE_URL}/chat/conversations?class_id=${U2}&cursor=abc&limit=20`);
  assert.equal(r.next_cursor, "abc");
  const { client: c2, calls: calls2 } = mock(() => ({ data: { items: [], next_cursor: null } }));
  await createChatApi(c2).listConversations();
  assert.equal(calls2[0].fullUri, `${BASE_URL}/chat/conversations`);
});

test("listConversations: limit outside 1-50 is refused locally", async () => {
  const { client, calls } = mock(() => ({ data: { items: [], next_cursor: null } }));
  const api = createChatApi(client);
  for (const limit of [0, 51, -1, 1.5, Number.NaN]) await assert.rejects(api.listConversations({ limit }), ChatInputError);
  assert.equal(calls.length, 0);
});

test("getConversation: GET /chat/conversations/{id}", async () => {
  const { client, calls } = mock(() => ({ data: conv }));
  await createChatApi(client).getConversation(U1);
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].fullUri, `${BASE_URL}/chat/conversations/${U1}`);
});

test("deleteConversation: DELETE, 204, returns nothing", async () => {
  const { client, calls } = mock(() => ({ status: 204, data: "" }));
  const r = await createChatApi(client).deleteConversation(U1);
  assert.equal(calls[0].method, "DELETE");
  assert.equal(calls[0].fullUri, `${BASE_URL}/chat/conversations/${U1}`);
  assert.equal(r, undefined);
});

test("listMessages: GET .../messages with before and limit", async () => {
  const { client, calls } = mock(() => ({ data: msgPage }));
  const r = await createChatApi(client).listMessages(U1, { before: U3, limit: 30 });
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].fullUri, `${BASE_URL}/chat/conversations/${U1}/messages?before=${U3}&limit=30`);
  assert.equal(r.has_more, false);
  const { client: c2, calls: calls2 } = mock(() => ({ data: msgPage }));
  await createChatApi(c2).listMessages(U1);
  assert.equal(calls2[0].fullUri, `${BASE_URL}/chat/conversations/${U1}/messages`);
});

test("listMessages: bad ids and limits are refused locally", async () => {
  const { client, calls } = mock(() => ({ data: msgPage }));
  const api = createChatApi(client);
  await assert.rejects(api.listMessages("not-a-uuid"), ChatInputError);
  await assert.rejects(api.listMessages(U1, { before: "x" }), ChatInputError);
  await assert.rejects(api.listMessages(U1, { limit: 51 }), ChatInputError);
  assert.equal(calls.length, 0);
});

test("putFeedback: PUT /chat/messages/{id}/feedback with rating and comment", async () => {
  const { client, calls } = mock(() => ({ data: fb }));
  const r = await createChatApi(client).putFeedback(U1, { rating: "up", comment: "  ok  " });
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].fullUri, `${BASE_URL}/chat/messages/${U1}/feedback`);
  assert.deepEqual(calls[0].body, { rating: "up", comment: "ok" });
  assert.equal(r.rating, "up");
});

test("putFeedback: empty comment is sent as null; 500 is allowed, 501 is refused locally", async () => {
  const { client, calls } = mock(() => ({ data: fb }));
  const api = createChatApi(client);
  await api.putFeedback(U1, { rating: "down", comment: "   " });
  assert.deepEqual(calls[0].body, { rating: "down", comment: null });
  await api.putFeedback(U1, { rating: "down" });
  assert.deepEqual(calls[1].body, { rating: "down", comment: null });
  await api.putFeedback(U1, { rating: "down", comment: "a".repeat(FEEDBACK_COMMENT_MAX_CHARS) });
  assert.equal(calls.length, 3);
  await assert.rejects(
    api.putFeedback(U1, { rating: "down", comment: "a".repeat(FEEDBACK_COMMENT_MAX_CHARS + 1) }),
    (e: unknown) => e instanceof ChatInputError && e.code === "comment_too_long",
  );
  // @ts-expect-error only "up" and "down" exist
  await assert.rejects(api.putFeedback(U1, { rating: "meh" }), ChatInputError);
  assert.equal(calls.length, 3);
});

test("deleteFeedback: DELETE /chat/messages/{id}/feedback", async () => {
  const { client, calls } = mock(() => ({ status: 204, data: "" }));
  const r = await createChatApi(client).deleteFeedback(U1);
  assert.equal(calls[0].method, "DELETE");
  assert.equal(calls[0].fullUri, `${BASE_URL}/chat/messages/${U1}/feedback`);
  assert.equal(r, undefined);
});

test("a bad response is a typed schema error with no payload text", async () => {
  const CANARY = "CANARY-payload-text-77";
  const { client } = mock(() => ({ data: { ...conv, id: CANARY, message_count: CANARY } }));
  await assert.rejects(createChatApi(client).getConversation(U1), (e: unknown) => {
    assert.ok(e instanceof Error);
    assert.equal(e.name, SCHEMA_MISMATCH_NAME);
    assert.ok(!e.message.includes(CANARY));
    assert.ok(!JSON.stringify({ n: e.name, m: e.message, s: e.stack ?? "" }).includes(CANARY));
    return true;
  });
  const { client: c2 } = mock(() => ({ data: CANARY }));
  await assert.rejects(
    createChatApi(c2).listMessages(U1),
    (e: unknown) => e instanceof Error && e.name === SCHEMA_MISMATCH_NAME && !e.message.includes(CANARY),
  );
  const { client: c3 } = mock(() => ({ data: "" }));
  await assert.rejects(createChatApi(c3).putFeedback(U1, { rating: "up" }), (e: unknown) => e instanceof Error && e.name === SCHEMA_MISMATCH_NAME);
});

test("prepareQuestion: trims, collapses white space, refuses empty and over 500 characters", () => {
  assert.equal(prepareQuestion("  what   is\n a prop  "), "what is a prop");
  assert.throws(() => prepareQuestion("   \n\t "), (e: unknown) => e instanceof ChatInputError && e.code === "invalid_message");
  assert.throws(() => prepareQuestion(""), ChatInputError);
  assert.equal(prepareQuestion("a".repeat(QUESTION_MAX_CHARS)).length, 500);
  assert.throws(
    () => prepareQuestion("a".repeat(QUESTION_MAX_CHARS + 1)),
    (e: unknown) => e instanceof ChatInputError && e.code === "message_too_long",
  );
  // The limit counts the trimmed text.
  assert.equal(prepareQuestion(" ".repeat(300) + "abc" + " ".repeat(300)), "abc");
  // Characters, not UTF-16 units: 500 emoji are 1000 units but 500 characters.
  assert.equal([...prepareQuestion("\u{1F600}".repeat(500))].length, 500);
  // Devanagari text counts by character too (250 x 2 code points = 500).
  assert.doesNotThrow(() => prepareQuestion("प्".repeat(250)));
});

test("buildMessageBody: content cleaned, client_request_id must be a uuid", () => {
  assert.deepEqual(buildMessageBody("  hi there ", REQ), { content: "hi there", client_request_id: REQ });
  assert.throws(() => buildMessageBody("hi", "nope"), ChatInputError);
  assert.throws(() => buildMessageBody("", REQ), ChatInputError);
});

test("ChatInputError carries a code and no input text", () => {
  const CANARY = "CANARY-question-text";
  try {
    prepareQuestion(CANARY.repeat(100));
    assert.fail("should throw");
  } catch (e) {
    assert.ok(e instanceof ChatInputError);
    assert.ok(!e.message.includes(CANARY));
    assert.ok(!JSON.stringify({ m: e.message, c: e.code }).includes(CANARY));
  }
});

// Step 6b-6: the composer's counter uses the same count as the rule in prepareQuestion (one place).
test("questionLength: characters of the cleaned question, as prepareQuestion counts them", () => {
  assert.equal(questionLength(""), 0);
  assert.equal(questionLength("   \n\t "), 0);
  assert.equal(questionLength("  what   is\n a prop  "), "what is a prop".length);
  assert.equal(questionLength("😀".repeat(3)), 3);
  assert.equal(questionLength("a".repeat(501)), 501);
  for (const text of ["", "x", "a".repeat(500)]) if (text) assert.equal(questionLength(text), prepareQuestion(text).length);
});

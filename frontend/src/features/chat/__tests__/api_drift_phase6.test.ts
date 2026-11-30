import test from "node:test";
import assert from "node:assert/strict";
import {
  collectDrift,
  docRoutes,
  docHttpErrors,
  docStreamErrors,
  docExamples,
  docLimits,
  readDoc,
  section,
  undeclaredKeys,
  recordClientCalls,
  ROUTES_NOT_USED_BY_CLIENT,
} from "./apiDriftPhase6.ts";
import { ConversationSchema } from "../api/chatRestSchemas.ts";

// Drift guard for docs/api/phase6.md. The doc is the contract; this test fails when the doc and the
// client disagree (routes, HTTP and stream error codes, example shapes, limits), in either direction.

test("the doc is found and read, and the extractors find real content (not vacuous)", () => {
  const doc = readDoc();
  assert.ok(doc.length > 10_000, "the doc is not empty");
  assert.ok(docRoutes(doc).length >= 10, "at least 10 routes");
  assert.ok(docHttpErrors(doc).length >= 20, "at least 20 HTTP codes");
  assert.ok(docStreamErrors(doc).length >= 7, "at least 7 stream codes");
  assert.ok(Object.keys(docExamples(doc)).length >= 8, "at least 8 examples");
  const limits = docLimits(doc);
  assert.equal(limits.questionChars, 500);
  assert.equal(limits.commentChars, 500);
});

test("the client and docs/api/phase6.md agree", async () => {
  const drift = await collectDrift(readDoc());
  assert.deepEqual(drift, [], `drift found:\n${drift.join("\n")}`);
});

test("the recorder really calls every route it claims to", async () => {
  const rec = await recordClientCalls();
  const expected = [
    "POST /chat/conversations",
    "GET /chat/conversations",
    "GET /chat/conversations/{}",
    "DELETE /chat/conversations/{}",
    "GET /chat/conversations/{}/messages",
    "PUT /chat/messages/{}/feedback",
    "DELETE /chat/messages/{}/feedback",
  ];
  assert.deepEqual([...rec.routes].sort(), [...expected].sort());
  for (const k of Object.keys(ROUTES_NOT_USED_BY_CLIENT)) assert.ok(!rec.routes.includes(k));
});

// ----- self tests: the guard must fail when the doc changes -----

const MINI = [
  "## 2. Routes",
  "| Route | Permission |",
  "|---|---|",
  "| `GET /api/v1/chat/things/{thing_id}` | `chat:use` |",
  "### 5.1 Before the stream",
  "| Code | HTTP | Where | Message | Extra fields |",
  "|---|---|---|---|---|",
  "| `slow_down` | 429 | message | text | `retry_after_seconds` |",
  "| `oops` | 500 | message | text | |",
  "### 5.2 Inside the stream",
  "| Code | partial | Meaning | message |",
  "|---|---|---|---|",
  "| `cut_off` | `true` | x | y |",
  "## 6. Limits",
  "| Limit | Default | Code |",
  "|---|---|---|",
  "| Characters of a question (after cleaning) | 500 (4,000 schema ceiling) | `message_too_long` |",
  "| Characters of a feedback comment (after cleaning) | 700 | `comment_too_long` |",
  "<!-- example: ConversationResponse -->",
  "```json",
  '{"id": "x", "brand_new_field": 1}',
  "```",
].join("\n");

test("self test: the extractors read a small doc correctly", () => {
  assert.deepEqual(docRoutes(MINI), ["GET /chat/things/{}"]);
  assert.deepEqual(docHttpErrors(MINI), [
    { code: "slow_down", http: 429, retry: true },
    { code: "oops", http: 500, retry: false },
  ]);
  assert.deepEqual(docStreamErrors(MINI), ["cut_off"]);
  assert.deepEqual(docLimits(MINI), { questionChars: 500, commentChars: 700 });
  assert.deepEqual(Object.keys(docExamples(MINI)), ["ConversationResponse"]);
});

test("self test: a doc with no sections makes the guard fail loudly instead of passing", async () => {
  assert.throws(() => section("# nothing here", /^## 2\./), /doc layout changed/);
  await assert.rejects(collectDrift(""), /doc layout changed/);
  await assert.rejects(collectDrift("# Title only\n"), /doc layout changed/);
});

test("self test: a changed doc is reported as drift", async () => {
  const doc = readDoc();
  // A new HTTP code, a changed status, a dropped stream code, a changed limit and a new route.
  const changed = doc
    .replace("| `chat_busy` | 429 |", "| `chat_busy` | 503 |")
    .replace("| `invalid_cursor` | 422 |", "| `invalid_cursor_v2` | 422 |")
    .replace("| `search_timeout` | `false` |", "| `search_timeout_v2` | `false` |")
    .replace("| Characters of a question (after cleaning) | 500", "| Characters of a question (after cleaning) | 600")
    .replace("| `DELETE /api/v1/chat/messages/{message_id}/feedback` |", "| `POST /api/v1/chat/messages/{message_id}/feedback` |");
  assert.notEqual(changed, doc);
  const drift = (await collectDrift(changed)).join("\n");
  assert.match(drift, /"chat_busy": doc says 503/);
  assert.match(drift, /"invalid_cursor_v2" is unknown/);
  assert.match(drift, /"invalid_cursor" is not in doc section 5\.1/);
  assert.match(drift, /"search_timeout_v2" is unknown/);
  assert.match(drift, /"search_timeout" is not in doc section 5\.2/);
  assert.match(drift, /question limit: doc 600/);
  assert.match(drift, /"POST \/chat\/messages\/\{\}\/feedback" is not called/);
  assert.match(drift, /client calls "DELETE \/chat\/messages\/\{\}\/feedback"/);
});

test("self test: a new field in a documented example is reported", () => {
  assert.deepEqual(undeclaredKeys(ConversationSchema as never, { id: "x", class: { id: "c", name: "n", extra: 1 }, brand_new: 2 }).sort(), ["brand_new", "class.extra"]);
});

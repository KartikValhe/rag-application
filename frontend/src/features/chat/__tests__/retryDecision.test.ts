import test from "node:test";
import assert from "node:assert/strict";
import { mapChatHttpError, mapChatStreamError, type ChatErrorInfo } from "../errors/chatErrors.ts";
import { ChatInputError } from "../api/chatClientErrors.ts";
import { decideRetry, decisionForResult, PENDING_POLL_SECONDS, type RetryDecision, type RetrySituation } from "../stream/retryDecision.ts";
import type { StreamResult } from "../stream/streamClient.ts";

// Idempotency matrix of docs/phase6b-0-report.md 2.1, checked against docs/api/phase6.md sections 6 to 9.
// The expected values below are written out by hand, not read from the implementation's table.

const http = (status: number, code?: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): ChatErrorInfo =>
  mapChatHttpError({ response: { status, data: code ? { detail: { code, message: "x", ...extra } } : undefined, headers } });

const MESSAGE_ID = "ad9f4ae1-5c3a-4dcf-b9dc-1f41bbd96800";

interface Row {
  name: string;
  situation: RetrySituation;
  expect: RetryDecision;
}

const rows: Row[] = [
  // Connection died before any response: the same id (the server answers, or a 409 with the stored row).
  { name: "connection lost before any response", situation: { kind: "connection_lost_before_response" }, expect: { send: "yes", clientRequestId: "reuse", waitSeconds: 0, reloadHistory: false } },
  // Double click, second tab: the same id (the server never starts a second answer).
  { name: "double click or second tab", situation: { kind: "duplicate_click_or_second_tab" }, expect: { send: "yes", clientRequestId: "reuse", waitSeconds: 0, reloadHistory: false } },
  // 429: nothing was stored, the same id after the countdown. The number comes from the error.
  { name: "429 rate limit, 50 s", situation: { kind: "http_error", error: http(429, "chat_rate_limit_exceeded", { retry_after_seconds: 50 }) }, expect: { send: "after_wait", clientRequestId: "reuse", waitSeconds: 50, reloadHistory: false } },
  { name: "429 daily limit", situation: { kind: "http_error", error: http(429, "chat_daily_limit_reached", { retry_after_seconds: 7200 }) }, expect: { send: "after_wait", clientRequestId: "reuse", waitSeconds: 7200, reloadHistory: false } },
  { name: "429 stream in progress, header only", situation: { kind: "http_error", error: http(429, "chat_stream_in_progress", {}, { "retry-after": "12" }) }, expect: { send: "after_wait", clientRequestId: "reuse", waitSeconds: 12, reloadHistory: false } },
  { name: "429 busy, no number anywhere: default 30 s", situation: { kind: "http_error", error: http(429, "chat_busy") }, expect: { send: "after_wait", clientRequestId: "reuse", waitSeconds: 30, reloadHistory: false } },
  { name: "429 of an unknown code", situation: { kind: "http_error", error: http(429) }, expect: { send: "after_wait", clientRequestId: "reuse", waitSeconds: 30, reloadHistory: false } },
  // 503 and 500 before the stream: the same id after a pause. The default pause is the one table of limits/waitPolicy.ts (6b-10, B150).
  { name: "503 service_unavailable", situation: { kind: "http_error", error: http(503, "service_unavailable") }, expect: { send: "after_wait", clientRequestId: "reuse", waitSeconds: 60, reloadHistory: false } },
  { name: "500 internal_error", situation: { kind: "http_error", error: http(500, "internal_error") }, expect: { send: "after_wait", clientRequestId: "reuse", waitSeconds: 15, reloadHistory: false } },
  { name: "503 chat_disabled: switched off, nothing to resend", situation: { kind: "http_error", error: http(503, "chat_disabled") }, expect: { send: "no", clientRequestId: "not_applicable", waitSeconds: 0, reloadHistory: false } },
  // 422 and 413: the text must change. A different question needs a NEW id (contract section 7).
  { name: "422 invalid_message", situation: { kind: "http_error", error: http(422, "invalid_message") }, expect: { send: "after_edit", clientRequestId: "new", waitSeconds: 0, reloadHistory: false } },
  { name: "422 message_too_long", situation: { kind: "http_error", error: http(422, "message_too_long") }, expect: { send: "after_edit", clientRequestId: "new", waitSeconds: 0, reloadHistory: false } },
  { name: "422 FastAPI schema error", situation: { kind: "http_error", error: http(422) }, expect: { send: "after_edit", clientRequestId: "new", waitSeconds: 0, reloadHistory: false } },
  { name: "413 file_too_large", situation: { kind: "http_error", error: http(413, "file_too_large") }, expect: { send: "after_edit", clientRequestId: "new", waitSeconds: 0, reloadHistory: false } },
  { name: "a local input refusal", situation: { kind: "http_error", error: mapChatHttpError(new ChatInputError("message_too_long")) }, expect: { send: "after_edit", clientRequestId: "new", waitSeconds: 0, reloadHistory: false } },
  // 409: send nothing, reload the stored row; poll while it is pending.
  { name: "409 duplicate_request, answered", situation: { kind: "http_error", error: http(409, "duplicate_request", { message_id: MESSAGE_ID, outcome: "answered" }) }, expect: { send: "no", clientRequestId: "not_applicable", waitSeconds: 0, reloadHistory: true } },
  { name: "409 duplicate_request, pending: wait, then reload", situation: { kind: "http_error", error: http(409, "duplicate_request", { message_id: MESSAGE_ID, outcome: "pending" }) }, expect: { send: "no", clientRequestId: "not_applicable", waitSeconds: PENDING_POLL_SECONDS, reloadHistory: true } },
  { name: "409 duplicate_request without usable fields still reloads", situation: { kind: "http_error", error: http(409, "duplicate_request") }, expect: { send: "no", clientRequestId: "not_applicable", waitSeconds: 0, reloadHistory: true } },
  // 404, 403: nothing to resend.
  { name: "404 not_found", situation: { kind: "http_error", error: http(404, "not_found") }, expect: { send: "no", clientRequestId: "not_applicable", waitSeconds: 0, reloadHistory: false } },
  { name: "403 permission_denied", situation: { kind: "http_error", error: http(403, "permission_denied") }, expect: { send: "no", clientRequestId: "not_applicable", waitSeconds: 0, reloadHistory: false } },
  // Abort, then a resend of the same request: the same id is kept, the server answers 409 with the stored partial.
  { name: "abort followed by a resend", situation: { kind: "abort_then_resend" }, expect: { send: "yes", clientRequestId: "reuse", waitSeconds: 0, reloadHistory: true } },
  // "Ask again": always a new id. The stored row is the truth after interrupted, cancelled and a stream error.
  { name: "ask again after interrupted", situation: { kind: "ask_again", after: "interrupted" }, expect: { send: "yes", clientRequestId: "new", waitSeconds: 0, reloadHistory: true } },
  { name: "ask again after cancelled", situation: { kind: "ask_again", after: "cancelled" }, expect: { send: "yes", clientRequestId: "new", waitSeconds: 0, reloadHistory: true } },
  { name: "ask again after a stream error", situation: { kind: "ask_again", after: "stream_error" }, expect: { send: "yes", clientRequestId: "new", waitSeconds: 0, reloadHistory: true } },
  { name: "ask again after a refusal", situation: { kind: "ask_again", after: "refusal" }, expect: { send: "yes", clientRequestId: "new", waitSeconds: 0, reloadHistory: false } },
  // 401 before the stream: refresh once and resend with the same id; after that, no more.
  { name: "401, refresh not tried yet", situation: { kind: "unauthorized", refreshAttempted: false }, expect: { send: "yes", clientRequestId: "reuse", waitSeconds: 0, reloadHistory: false } },
  { name: "401 after a refresh", situation: { kind: "unauthorized", refreshAttempted: true }, expect: { send: "no", clientRequestId: "not_applicable", waitSeconds: 0, reloadHistory: false } },
  { name: "a 401 code that reaches the table", situation: { kind: "http_error", error: http(401, "invalid_token") }, expect: { send: "no", clientRequestId: "not_applicable", waitSeconds: 0, reloadHistory: false } },
];

for (const row of rows) {
  test(`retry decision: ${row.name}`, () => {
    assert.deepEqual(decideRetry(row.situation), row.expect);
  });
}

test("the same id is reused only for a request the server never stored; a different question always gets a new one", () => {
  for (const row of rows) {
    if (row.expect.clientRequestId === "reuse") {
      // Allowed only when nothing was stored, or when the answer is a 409 that shows the stored row.
      assert.ok(["yes", "after_wait"].includes(row.expect.send), row.name);
    }
    if (row.expect.send === "after_edit" || row.situation.kind === "ask_again") {
      assert.equal(row.expect.clientRequestId, "new", row.name);
    }
    if (row.expect.send === "no") assert.equal(row.expect.clientRequestId, "not_applicable", row.name);
    if (row.expect.send !== "after_wait") {
      // A wait is only for a countdown or a pending poll.
      if (row.expect.waitSeconds > 0) assert.equal(row.expect.send, "no", row.name);
    }
  }
});

test("a 409 never resends and never asks for a new id", () => {
  const d = decideRetry({ kind: "http_error", error: http(409, "duplicate_request", { message_id: MESSAGE_ID, outcome: "answered" }) });
  assert.equal(d.send, "no");
  assert.notEqual(d.clientRequestId, "new");
  assert.equal(d.reloadHistory, true);
});

test("every stream error code maps to ask-again handling through decisionForResult", () => {
  for (const code of ["schedule_unavailable", "answer_unavailable", "stream_interrupted", "internal_error", "search_unavailable", "search_busy", "search_timeout"]) {
    const result: StreamResult = { kind: "server_error", error: mapChatStreamError(code), partial: code === "stream_interrupted", clientRequestId: "x", requestId: null };
    assert.deepEqual(decisionForResult(result), { send: "yes", clientRequestId: "new", waitSeconds: 0, reloadHistory: true }, code);
  }
});

test("decisionForResult maps every result kind", () => {
  const base = { clientRequestId: "x", requestId: null };
  const expectNew: RetryDecision = { send: "yes", clientRequestId: "new", waitSeconds: 0, reloadHistory: true };
  const refusalAgain: RetryDecision = { send: "yes", clientRequestId: "new", waitSeconds: 0, reloadHistory: false };
  const nothing: RetryDecision = { send: "no", clientRequestId: "not_applicable", waitSeconds: 0, reloadHistory: false };
  const sameId: RetryDecision = { send: "yes", clientRequestId: "reuse", waitSeconds: 0, reloadHistory: false };
  const edit: RetryDecision = { send: "after_edit", clientRequestId: "new", waitSeconds: 0, reloadHistory: false };
  const wait8: RetryDecision = { send: "after_wait", clientRequestId: "reuse", waitSeconds: 8, reloadHistory: false };
  const cases: Array<[StreamResult, RetryDecision | null]> = [
    [{ ...base, kind: "finished", outcome: "answered", partial: false }, null],
    [{ ...base, kind: "finished", outcome: "schedule_answered", partial: false }, null],
    [{ ...base, kind: "finished", outcome: "truncated", partial: false }, null],
    [{ ...base, kind: "finished", outcome: "not_found", partial: false }, refusalAgain],
    [{ ...base, kind: "finished", outcome: "refused_by_model", partial: false }, refusalAgain],
    [{ ...base, kind: "finished", outcome: "no_valid_citations", partial: false }, refusalAgain],
    [{ ...base, kind: "http_error", status: 429, error: http(429, "chat_busy", { retry_after_seconds: 8 }) }, wait8],
    [{ ...base, kind: "auth_expired" }, nothing],
    [{ ...base, kind: "interrupted", reason: "ended" }, expectNew],
    [{ ...base, kind: "interrupted", reason: "stalled" }, expectNew],
    [{ ...base, kind: "interrupted", reason: "timeout" }, expectNew],
    [{ ...base, kind: "interrupted", reason: "network" }, expectNew],
    [{ ...base, kind: "network_error" }, sameId],
    [{ ...base, kind: "cancelled" }, expectNew],
    [{ ...base, kind: "protocol_error", code: "bad_json" }, expectNew],
    [{ ...base, kind: "invalid_input", error: mapChatHttpError(new ChatInputError("invalid_message")) }, edit],
  ];
  for (const [result, expected] of cases) {
    assert.deepEqual(decisionForResult(result), expected, `${result.kind} ${"outcome" in result ? result.outcome : ""}`);
  }
});

test("decideRetry returns a fresh object each call (a caller cannot change the table)", () => {
  const a = decideRetry({ kind: "connection_lost_before_response" });
  a.waitSeconds = 999;
  assert.equal(decideRetry({ kind: "connection_lost_before_response" }).waitSeconds, 0);
});

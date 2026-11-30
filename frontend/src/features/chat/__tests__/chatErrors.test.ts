/* eslint-disable no-console -- these tests replace console methods to prove that nothing is logged */
import test from "node:test";
import assert from "node:assert/strict";
import {
  mapChatHttpError,
  mapChatStreamError,
  mapChatErrorCode,
  fillRetrySlot,
  CHAT_ERROR_TABLE,
  DEFAULT_RETRY_AFTER_SECONDS,
  MAX_RETRY_AFTER_SECONDS,
  type ChatErrorInfo,
} from "../errors/chatErrors.ts";
import { CHAT_ERROR_TEXTS, MARATHI_NEEDS_NATIVE_REVIEW } from "../errors/chatErrorTexts.ts";
import { ChatInputError, ChatSchemaError } from "../api/chatClientErrors.ts";

// Every HTTP code of docs/api/phase6.md section 5.1, with its status and the extra fields it carries.
const HTTP_CASES: Array<[string, number]> = [
  ["permission_denied", 403],
  ["not_found", 404],
  ["missing_token", 401],
  ["invalid_token", 401],
  ["file_too_large", 413],
  ["invalid_message", 422],
  ["message_too_long", 422],
  ["duplicate_request", 409],
  ["chat_rate_limit_exceeded", 429],
  ["chat_daily_limit_reached", 429],
  ["chat_stream_in_progress", 429],
  ["chat_busy", 429],
  ["conversation_rate_limit_exceeded", 429],
  ["internal_error", 500],
  ["chat_disabled", 503],
  ["service_unavailable", 503],
  ["invalid_cursor", 422],
  ["comment_too_long", 422],
  ["invalid_setting", 422],
  ["provider_not_allowed", 422],
  ["token_budget_invalid", 422],
  ["token_budget_above_platform_ceiling", 422],
];
// Section 5.2.
const STREAM_CASES = [
  "schedule_unavailable",
  "answer_unavailable",
  "stream_interrupted",
  "internal_error",
  "search_unavailable",
  "search_busy",
  "search_timeout",
];
const RETRY_CODES = [
  "chat_rate_limit_exceeded",
  "chat_daily_limit_reached",
  "chat_stream_in_progress",
  "chat_busy",
  "conversation_rate_limit_exceeded",
];

const CANARY = "CANARY-server-text-4c1e";
const DEVANAGARI = /[ऀ-ॿ]/;

interface FakeOpts {
  status?: number;
  detail?: unknown;
  headers?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}
function httpError({ status = 400, detail, headers = {}, extra = {} }: FakeOpts) {
  return {
    isAxiosError: true,
    name: "AxiosError",
    message: `Request failed: ${CANARY}`,
    config: { data: JSON.stringify({ content: CANARY }), url: `/chat/${CANARY}` },
    response: { status, data: { detail, ...extra }, headers },
  };
}
const body = (code: string, extra: Record<string, unknown> = {}) => ({ code, message: `${CANARY} ${code}`, ...extra });

function withSpiedConsole<T>(fn: () => T): { result: T; logged: unknown[][] } {
  const logged: unknown[][] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
  console.log = console.error = console.warn = console.info = console.debug = (...a: unknown[]) => void logged.push(a);
  try {
    return { result: fn(), logged };
  } finally {
    Object.assign(console, orig);
  }
}

test("table: every HTTP code maps to itself, with English and Marathi text", () => {
  for (const [code, status] of HTTP_CASES) {
    const extra = status === 429 ? { retry_after_seconds: 12 } : code === "duplicate_request" ? { message_id: "5112f46e-8efa-4636-a75e-bd5a347d2152", outcome: "answered" } : {};
    const info = mapChatHttpError(httpError({ status, detail: body(code, extra) }));
    assert.equal(info.code, code, code);
    assert.ok(info.kind && info.action, code);
    assert.ok(info.text.en.length > 5, code);
    assert.ok(DEVANAGARI.test(info.text.mr), `${code} Marathi text`);
    assert.ok(!JSON.stringify(info).includes(CANARY), `${code} leaked server text`);
  }
});

test("table: every stream code maps to itself, with English and Marathi text", () => {
  for (const code of STREAM_CASES) {
    const info = mapChatStreamError(code);
    assert.equal(info.code, code);
    assert.ok(info.text.en.length > 5);
    assert.ok(DEVANAGARI.test(info.text.mr));
  }
  assert.equal(mapChatStreamError("stream_interrupted").action, "ask_again");
});

test("429 variants carry retryAfterSeconds and the others do not", () => {
  for (const [code, status] of HTTP_CASES) {
    const info = mapChatHttpError(httpError({ status, detail: body(code, status === 429 ? { retry_after_seconds: 33 } : {}) }));
    if (RETRY_CODES.includes(code)) assert.equal(info.retryAfterSeconds, 33, code);
    else assert.equal("retryAfterSeconds" in info, false, code);
  }
});

test("retry seconds: body first, header second, default last", () => {
  const retry = (detail: Record<string, unknown>, headers: Record<string, unknown> = {}) =>
    mapChatHttpError(httpError({ status: 429, detail: body("chat_rate_limit_exceeded", detail), headers })).retryAfterSeconds;
  assert.equal(retry({ retry_after_seconds: 7 }, { "retry-after": "99" }), 7, "body wins over header");
  assert.equal(retry({}, { "retry-after": "20" }), 20, "missing body uses the header");
  assert.equal(retry({ retry_after_seconds: -5 }, { "retry-after": "20" }), 20, "negative body uses the header");
  assert.equal(retry({ retry_after_seconds: 0 }, { "Retry-After": "21" }), 21, "zero body uses the header (capitalised name)");
  assert.equal(retry({ retry_after_seconds: "50" }, { "retry-after": "22" }), 22, "non-number body uses the header");
  assert.equal(retry({ retry_after_seconds: null }, { "retry-after": "23" }), 23);
  assert.equal(retry({}, {}), DEFAULT_RETRY_AFTER_SECONDS, "nothing: default");
  assert.equal(retry({ retry_after_seconds: -1 }, { "retry-after": "-3" }), DEFAULT_RETRY_AFTER_SECONDS, "both negative: default");
  assert.equal(retry({}, { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" }), DEFAULT_RETRY_AFTER_SECONDS, "a date header is not used");
  assert.equal(retry({}, { "retry-after": "0" }), DEFAULT_RETRY_AFTER_SECONDS, "zero header: default");
  assert.equal(retry({ retry_after_seconds: 1e9 }), MAX_RETRY_AFTER_SECONDS, "huge value is capped");
  assert.equal(retry({ retry_after_seconds: 7.2 }), 8, "rounded up to whole seconds");
  // An AxiosHeaders-like object with a get() method.
  const withGet = { get: (n: string) => (n.toLowerCase() === "retry-after" ? "31" : undefined) };
  assert.equal(retry({}, withGet as unknown as Record<string, unknown>), 31);
  assert.ok(DEFAULT_RETRY_AFTER_SECONDS > 0 && DEFAULT_RETRY_AFTER_SECONDS <= MAX_RETRY_AFTER_SECONDS);
});

test("404 is one generic answer, with or without a code", () => {
  const a = mapChatHttpError(httpError({ status: 404, detail: body("not_found") }));
  const b = mapChatHttpError(httpError({ status: 404, detail: "Not Found" }));
  assert.equal(a.code, "not_found");
  assert.deepEqual(a, b);
  assert.equal(a.action, "leave_conversation");
});

test("409 duplicate_request exposes the stored message id and outcome, validated", () => {
  const ok = mapChatHttpError(httpError({ status: 409, detail: body("duplicate_request", { message_id: "5112f46e-8efa-4636-a75e-bd5a347d2152", outcome: "pending" }) }));
  assert.deepEqual(ok.duplicate, { messageId: "5112f46e-8efa-4636-a75e-bd5a347d2152", outcome: "pending" });
  assert.equal(ok.action, "reload_history");
  const bad = mapChatHttpError(httpError({ status: 409, detail: body("duplicate_request", { message_id: `${CANARY}/../x`, outcome: CANARY }) }));
  assert.equal(bad.code, "duplicate_request");
  assert.equal(bad.duplicate, undefined);
  assert.ok(!JSON.stringify(bad).includes(CANARY));
  const unknownOutcome = mapChatHttpError(httpError({ status: 409, detail: body("duplicate_request", { message_id: "5112f46e-8efa-4636-a75e-bd5a347d2152", outcome: "brand_new" }) }));
  assert.equal(unknownOutcome.duplicate?.outcome, "unknown");
});

test("422 without a code (FastAPI schema error) is the generic invalid request", () => {
  const info = mapChatHttpError(httpError({ status: 422, detail: [{ loc: ["body", "content"], msg: CANARY, type: "x" }] }));
  assert.equal(info.code, "invalid_request");
  assert.ok(!JSON.stringify(info).includes(CANARY));
});

test("unknown codes map to a generic error and never echo the server's code", () => {
  const unknown = mapChatHttpError(httpError({ status: 418, detail: body("totally_new_code_xyz") }));
  assert.equal(unknown.code, "unknown_error");
  assert.ok(!JSON.stringify(unknown).includes("totally_new_code_xyz"));
  assert.equal(mapChatHttpError(httpError({ status: 429, detail: body("new_limit") })).code, "rate_limited");
  assert.equal(mapChatHttpError(httpError({ status: 429, detail: body("new_limit") })).retryAfterSeconds, DEFAULT_RETRY_AFTER_SECONDS);
  assert.equal(mapChatHttpError(httpError({ status: 503, detail: body("new_unavail") })).code, "service_unavailable");
  assert.equal(mapChatHttpError(httpError({ status: 502, detail: "Bad Gateway" })).code, "service_unavailable");
  assert.equal(mapChatHttpError(httpError({ status: 500, detail: body("new_boom") })).code, "internal_error");
  assert.equal(mapChatHttpError(httpError({ status: 401, detail: "x" })).action, "sign_in");
  assert.equal(mapChatHttpError(httpError({ status: 403, detail: "x" })).code, "permission_denied");
  assert.equal(mapChatStreamError("brand_new").code, "unknown_error");
  assert.equal(mapChatStreamError(undefined).code, "unknown_error");
  assert.equal(mapChatStreamError(42).code, "unknown_error");
  for (const hostile of ["__proto__", "constructor", "toString", "hasOwnProperty", "", " ", "A".repeat(500)]) {
    assert.equal(mapChatHttpError(httpError({ status: 400, detail: body(hostile) })).code, "unknown_error", hostile);
    assert.equal(mapChatStreamError(hostile).code, "unknown_error", hostile);
  }
});

test("network failures, cancels, schema errors and local input errors", () => {
  const net = { isAxiosError: true, name: "AxiosError", code: "ERR_NETWORK", message: `Network Error ${CANARY}`, request: {}, config: { data: CANARY } };
  assert.equal(mapChatHttpError(net).code, "network_error");
  assert.equal(mapChatHttpError({ ...net, code: "ECONNABORTED" }).code, "network_error");
  assert.equal(mapChatHttpError({ ...net, code: "ERR_CANCELED", name: "CanceledError" }).code, "request_cancelled");
  assert.equal(mapChatHttpError(new ChatSchemaError("conversation")).code, "unexpected_response");
  const schemaByName = Object.assign(new Error(CANARY), { name: "SchemaMismatchError" });
  assert.equal(mapChatHttpError(schemaByName).code, "unexpected_response");
  assert.equal(mapChatHttpError(new ChatInputError("message_too_long")).code, "message_too_long");
  assert.equal(mapChatHttpError(new ChatInputError("invalid_message")).action, "edit_input");
  assert.equal(mapChatHttpError(new ChatInputError("comment_too_long")).code, "comment_too_long");
  for (const junk of [null, undefined, "boom", 7, {}, [], new Error(CANARY), { response: null }]) {
    const info = mapChatHttpError(junk);
    assert.equal(info.code, "unknown_error");
    assert.ok(!JSON.stringify(info).includes(CANARY));
  }
});

test("canary: the server's message, body and request text never reach the output or the console", () => {
  const { result, logged } = withSpiedConsole(() => {
    const outs: ChatErrorInfo[] = [];
    for (const [code, status] of HTTP_CASES) {
      outs.push(
        mapChatHttpError(
          httpError({
            status,
            detail: body(code, { retry_after_seconds: 5, message_id: CANARY, outcome: CANARY, hint: CANARY }),
            headers: { "retry-after": CANARY, "x-note": CANARY },
            extra: { note: CANARY },
          }),
        ),
      );
    }
    for (const code of STREAM_CASES) outs.push(mapChatStreamError(code));
    outs.push(mapChatHttpError(httpError({ status: 500, detail: CANARY })));
    return outs;
  });
  assert.equal(JSON.stringify(result).includes(CANARY), false);
  assert.deepEqual(logged, []);
});

test("the mapper does not throw on getters that throw or circular data", () => {
  const evil = {
    isAxiosError: true,
    get response(): never {
      throw new Error(CANARY);
    },
  };
  const { result } = withSpiedConsole(() => mapChatHttpError(evil));
  assert.equal(result.code, "unknown_error");
  const circular: Record<string, unknown> = { isAxiosError: true, response: { status: 429, data: {}, headers: {} } };
  (circular.response as Record<string, unknown>).data = circular;
  assert.doesNotThrow(() => mapChatHttpError(circular));
});

test("texts: both languages for every code, same {n} slots, slots only where a number is needed", () => {
  const codes = Object.keys(CHAT_ERROR_TABLE).sort();
  assert.deepEqual(Object.keys(CHAT_ERROR_TEXTS).sort(), codes, "texts and table cover the same codes");
  assert.ok(codes.length >= 29);
  for (const code of codes) {
    const t = CHAT_ERROR_TEXTS[code];
    const slots = (s: string) => [...s.matchAll(/\{[^}]*\}/g)].map((m) => m[0]).sort();
    assert.deepEqual(slots(t.en), slots(t.mr), `${code} slots differ between languages`);
    for (const s of slots(t.en)) assert.equal(s, "{n}", `${code} unknown slot`);
    if (slots(t.en).length > 0) assert.ok(CHAT_ERROR_TABLE[code].retry, `${code} has a slot but no retry seconds`);
    assert.ok(t.en.length >= 8 && t.en.length <= 140, `${code} en length`);
    assert.ok(t.mr.length >= 8 && t.mr.length <= 160, `${code} mr length`);
    assert.ok(DEVANAGARI.test(t.mr), `${code} mr is Devanagari`);
    assert.ok(!/[<>]/.test(t.en + t.mr), `${code} has markup characters`);
  }
  assert.equal(MARATHI_NEEDS_NATIVE_REVIEW, true);
});

test("retry codes in the table are exactly the five 429 codes plus the generic one", () => {
  const retry = Object.entries(CHAT_ERROR_TABLE).filter(([, m]) => m.retry).map(([c]) => c).sort();
  assert.deepEqual(retry, [...RETRY_CODES, "rate_limited"].sort());
});

test("fillRetrySlot replaces every {n}", () => {
  assert.equal(fillRetrySlot("wait {n} s, then {n}", 5), "wait 5 s, then 5");
  assert.equal(fillRetrySlot("no slot", 5), "no slot");
});

// Step 6b-6: the page keeps only a CODE in its turn state (the reducer stores codes), and shows the table text for it.
test("mapChatErrorCode: a code of the table gives its row (http, stream and our own), anything else the generic row, never echoed", () => {
  for (const code of ["chat_disabled", "stream_interrupted", "internal_error", "network_error", "unexpected_response", "rate_limited"]) {
    const info = mapChatErrorCode(code);
    assert.equal(info.code, code);
    assert.deepEqual(info.text, { en: CHAT_ERROR_TEXTS[code].en, mr: CHAT_ERROR_TEXTS[code].mr });
  }
  const SENTINEL = "SENTINEL-CODE-TEXT";
  for (const bad of ["stalled", `weird_${SENTINEL}`, "", "Chat_Disabled", "__proto__", "constructor", "toString", 5, null, undefined, {}, ["chat_disabled"]]) {
    const info = mapChatErrorCode(bad);
    assert.equal(info.code, "unknown_error", String(bad));
    assert.ok(!JSON.stringify(info).includes(SENTINEL));
  }
});

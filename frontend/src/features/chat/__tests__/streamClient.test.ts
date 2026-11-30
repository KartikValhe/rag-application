import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSseParser } from "../sse/parseSse.ts";
import { installConsoleSpy, recordedStreams, sse, splitAtEveryOffset, toBytes as wireBytes } from "./chunking.ts";
import {
  BODY_CANARY,
  MESSAGE_URL,
  NEW_TOKEN_CANARY,
  OTHER_REQUEST_ID,
  QUESTION_CANARY,
  REQUEST_ID,
  TOKEN_CANARY,
  controlledBody,
  detail,
  eventNames,
  jsonResponse,
  makeRig,
  openStream,
  settle,
  settles,
  streamResponse,
  type Rig,
} from "./streamHarness.ts";
import { HARD_CAP_MS, MAX_ERROR_BODY_BYTES, STALL_MS } from "../stream/streamClient.ts";

const streams = recordedStreams();
const META = { message_id: "68d57458-1a36-4854-a971-6e3b805168b9", user_message_id: "f764aa9f-7526-400c-aed6-65e32c0abcd7", route: "rag", language: "en" };
const DONE = { outcome: "answered", partial: false, usage: { prompt_tokens: 1, completion_tokens: 2, estimated: false }, latency_ms: { first_token: 5, total: 9 } };
const simpleStream = sse("meta", META) + sse("token", { text: "Hello" }) + sse("done", DONE);

const ok = (...wire: string[]) => (call: { signal: AbortSignal | null }) => streamResponse(wire, undefined, call.signal);

function noConsole<T>(fn: () => Promise<T>): () => Promise<T> {
  return async () => {
    const spy = installConsoleSpy();
    try {
      return await fn();
    } finally {
      spy.restore();
      assert.deepEqual(spy.calls, [], "the stream client must not print anything");
    }
  };
}

// ── the request ──────────────────────────────────────────────────────────────────────────────────────

test("the request has the right method, URL, headers, body, credentials and signal", async () => {
  const rig = makeRig({ responders: [ok(simpleStream)] });
  const handle = rig.start({ text: "  What is   a prop\n in React?  " });
  assert.equal(handle.clientRequestId, REQUEST_ID);
  const result = await handle.result;
  assert.equal(result.kind, "finished");
  assert.equal(rig.fetch.calls.length, 1);
  const call = rig.fetch.calls[0];
  assert.equal(call.url, MESSAGE_URL);
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.credentials, "include");
  assert.equal(call.headers["authorization"], `Bearer ${TOKEN_CANARY}`);
  assert.equal(call.headers["x-tenant-slug"], "acme");
  assert.equal(call.headers["content-type"], "application/json");
  assert.equal(call.headers["accept"], "text/event-stream");
  assert.equal(call.headers["x-requested-with"], "XMLHttpRequest");
  assert.deepEqual(JSON.parse(call.body), { content: "What is a prop in React?", client_request_id: REQUEST_ID });
  assert.ok(call.signal instanceof AbortSignal);
});

test("no Authorization header is sent when there is no token (the 401 path then refreshes)", async () => {
  const rig = makeRig({ token: null, responders: [() => jsonResponse(401, detail("missing_token", "Authentication required.")), ok(simpleStream)] });
  const result = await rig.start().result;
  assert.equal(result.kind, "finished");
  assert.equal(rig.fetch.calls[0].headers["authorization"], undefined);
  assert.equal(rig.fetch.calls[1].headers["authorization"], `Bearer ${NEW_TOKEN_CANARY}`);
});

test("a given client_request_id is used as is; otherwise the injected source supplies one", async () => {
  const given = makeRig({ responders: [ok(simpleStream)] });
  const h1 = given.start({ clientRequestId: OTHER_REQUEST_ID });
  assert.equal(h1.clientRequestId, OTHER_REQUEST_ID);
  const r1 = await h1.result;
  assert.equal(r1.clientRequestId, OTHER_REQUEST_ID);
  assert.equal(JSON.parse(given.fetch.calls[0].body).client_request_id, OTHER_REQUEST_ID);

  const made = makeRig({ responders: [ok(simpleStream)], idSource: () => OTHER_REQUEST_ID });
  const r2 = await made.start().result;
  assert.equal(r2.clientRequestId, OTHER_REQUEST_ID);
});

test("a local input problem never reaches fetch and resolves as invalid_input", async () => {
  const cases: Array<[Partial<Parameters<Rig["start"]>[0]>, string]> = [
    [{ text: "   " }, "invalid_message"],
    [{ text: "x".repeat(501) }, "message_too_long"],
    [{ conversationId: "../../admin" }, "invalid_request"],
    [{ clientRequestId: "not-a-uuid" }, "invalid_request"],
  ];
  for (const [params, code] of cases) {
    const rig = makeRig({ responders: [] });
    const result = await rig.start(params).result;
    assert.equal(result.kind, "invalid_input");
    if (result.kind === "invalid_input") assert.equal(result.error.code, code);
    assert.equal(rig.fetch.calls.length, 0);
  }
});

// ── a full stream ────────────────────────────────────────────────────────────────────────────────────

test(
  "the recorded answered stream finishes; actions arrive in order; the request id is kept",
  noConsole(async () => {
    const rig = makeRig({ responders: [ok(streams.answered)] });
    const result = await rig.start().result;
    assert.deepEqual(eventNames(rig.actions), ["meta", "token", "token", "token", "token", "citations", "done"]);
    assert.equal(result.kind, "finished");
    if (result.kind === "finished") {
      assert.equal(result.outcome, "answered");
      assert.equal(result.partial, false);
    }
    assert.equal(result.requestId, "req-abc-123");
    assert.equal(rig.scheduler.pending(), 0, "no timer is left running");
  }),
);

function actionsFor(wire: string, chunks: Uint8Array[]): Promise<{ names: string[]; json: string; kind: string }> {
  const rig = makeRig({ responders: [(call) => streamResponse(chunks, undefined, call.signal)] });
  return rig.start().result.then((r) => ({ names: eventNames(rig.actions), json: JSON.stringify(rig.actions), kind: r.kind + wire.length }));
}

test("a stream split at every byte offset gives the same actions as one chunk (answered, replace, error)", async () => {
  for (const name of ["answered", "replace", "error"]) {
    const wire = streams[name];
    const base = await actionsFor(wire, [wireBytes(wire)]);
    for (const [a, b] of splitAtEveryOffset(wire)) {
      const got = await actionsFor(wire, [a, b]);
      assert.equal(got.json, base.json, `${name}: split at ${a.length}`);
    }
  }
});

test("a Marathi answer split at every byte offset, inside Devanagari characters too, keeps its text", async () => {
  const text = "प्रॉप्स म्हणजे इनपुट [S1] आणि स्टेट स्थानिक आहे.";
  const wire = sse("meta", { ...META, language: "mr" }) + sse("token", { text: text.slice(0, 12) }) + sse("token", { text: text.slice(12) }) + sse("done", DONE);
  const rig0 = makeRig({ responders: [(call) => streamResponse([wireBytes(wire)], undefined, call.signal)] });
  await rig0.start().result;
  const base = JSON.stringify(rig0.actions);
  assert.ok(base.includes(text.slice(12)));
  let cutsInsideCharacter = 0;
  const bytes = wireBytes(wire);
  for (const [a, b] of splitAtEveryOffset(wire)) {
    const rig = makeRig({ responders: [(call) => streamResponse([a, b], undefined, call.signal)] });
    const result = await rig.start().result;
    assert.equal(result.kind, "finished");
    assert.equal(JSON.stringify(rig.actions), base, `split at ${a.length}`);
    // A split is inside a character when the byte after the cut is a UTF-8 continuation byte (10xxxxxx).
    if ((bytes[a.length] & 0xc0) === 0x80) cutsInsideCharacter += 1;
  }
  assert.ok(cutsInsideCharacter > 20, "the test really cut inside multi-byte characters");
});

test("replace: the retracted text and the refusal both arrive as actions, then the result is finished with the final outcome", async () => {
  const rig = makeRig({ responders: [ok(streams.replace)] });
  const result = await rig.start().result;
  assert.deepEqual(eventNames(rig.actions), ["meta", "token", "token", "replace", "done"]);
  assert.equal(result.kind, "finished");
  if (result.kind === "finished") assert.equal(result.outcome, "no_valid_citations");
});

test("a stream with replace and no token before it finishes", async () => {
  const wire = sse("meta", META) + sse("replace", { text: "refusal", outcome: "not_found" }) + sse("done", { ...DONE, outcome: "not_found" });
  const rig = makeRig({ responders: [ok(wire)] });
  const result = await rig.start().result;
  assert.equal(result.kind, "finished");
  assert.deepEqual(eventNames(rig.actions), ["meta", "replace", "done"]);
});

test("error after meta with partial true: server_error carries the mapped code and partial; the server message is not used", async () => {
  const rig = makeRig({ responders: [ok(streams.error)] });
  const result = await rig.start().result;
  assert.equal(result.kind, "server_error");
  if (result.kind === "server_error") {
    assert.equal(result.error.code, "stream_interrupted");
    assert.equal(result.partial, true);
    assert.ok(!JSON.stringify(result).includes("The answer was interrupted"), "no server text in the result");
  }
  assert.equal(eventNames(rig.actions).at(-1), "error");
});

test("error after meta with partial false", async () => {
  const wire = sse("meta", META) + sse("error", { code: "schedule_unavailable", message: "BODY " + BODY_CANARY, partial: false });
  const rig = makeRig({ responders: [ok(wire)] });
  const result = await rig.start().result;
  assert.equal(result.kind, "server_error");
  if (result.kind === "server_error") {
    assert.equal(result.error.code, "schedule_unavailable");
    assert.equal(result.partial, false);
  }
  assert.ok(!JSON.stringify(result).includes(BODY_CANARY));
});

test("an unknown stream error code becomes the generic code and is not echoed", async () => {
  const wire = sse("meta", META) + sse("error", { code: "weird_new_code_zzz", message: "m", partial: false });
  const result = await makeRig({ responders: [ok(wire)] }).start().result;
  assert.equal(result.kind, "server_error");
  if (result.kind === "server_error") assert.equal(result.error.code, "unknown_error");
  assert.ok(!JSON.stringify(result).includes("weird_new_code_zzz"));
});

test("the stream stops being read at done: later bytes are not parsed or delivered", async () => {
  const rig = makeRig({ responders: [ok(simpleStream + sse("token", { text: "AFTER DONE" }))] });
  const result = await rig.start().result;
  assert.equal(result.kind, "finished");
  assert.ok(!JSON.stringify(rig.actions).includes("AFTER DONE"));
});

test("a stream that ends with neither done nor error is interrupted (ended)", async () => {
  const rig = makeRig({ responders: [ok(sse("meta", META) + sse("token", { text: "par" }))] });
  const result = await rig.start().result;
  assert.equal(result.kind, "interrupted");
  if (result.kind === "interrupted") assert.equal(result.reason, "ended");
  assert.equal(rig.scheduler.pending(), 0);
});

test("a read failure in the middle of the stream is interrupted (network)", async () => {
  const rig = makeRig({
    responders: [
      (call) => {
        const { response, body } = openStream(call.signal);
        body.push(sse("meta", META));
        setImmediate(() => body.fail());
        return response;
      },
    ],
  });
  const result = await rig.start().result;
  assert.equal(result.kind, "interrupted");
  if (result.kind === "interrupted") assert.equal(result.reason, "network");
});

test("a bad JSON event is a protocol error: the action is delivered, the stream is cancelled, nothing of the data is kept", async () => {
  let body: ReturnType<typeof controlledBody> | undefined;
  const rig = makeRig({
    responders: [
      (call) => {
        const opened = openStream(call.signal);
        body = opened.body;
        body.push(sse("meta", META) + `event: token\ndata: {broken ${BODY_CANARY}\n\n` + sse("token", { text: "later" }));
        return opened.response;
      },
    ],
  });
  const result = await rig.start().result;
  assert.equal(result.kind, "protocol_error");
  if (result.kind === "protocol_error") assert.equal(result.code, "bad_json");
  assert.deepEqual(eventNames(rig.actions), ["meta", "protocolError"]);
  assert.ok(!JSON.stringify([result, rig.actions]).includes(BODY_CANARY));
  assert.equal(body?.cancelled, true);
});

test("an event that fails its schema is a protocol error", async () => {
  const rig = makeRig({ responders: [ok(sse("meta", META) + sse("token", { text: 5 }))] });
  const result = await rig.start().result;
  assert.equal(result.kind, "protocol_error");
  if (result.kind === "protocol_error") assert.equal(result.code, "schema_mismatch");
});

test("a throwing onAction ends the turn as protocol_error (callback_failed) without keeping its message", async () => {
  const rig = makeRig({
    responders: [ok(simpleStream)],
    onAction: () => {
      throw new Error(`boom ${BODY_CANARY}`);
    },
  });
  const result = await rig.start().result;
  assert.equal(result.kind, "protocol_error");
  if (result.kind === "protocol_error") assert.equal(result.code, "callback_failed");
  assert.ok(!JSON.stringify(result).includes(BODY_CANARY));
  assert.equal(rig.actions.length, 1, "no action after the failing one");
});

test("many tokens in one chunk are delivered with no timer created per token", async () => {
  let wire = sse("meta", META);
  for (let i = 0; i < 300; i++) wire += sse("token", { text: `t${i} ` });
  wire += sse("done", DONE);
  const rig = makeRig({ responders: [ok(wire)] });
  const result = await rig.start().result;
  assert.equal(result.kind, "finished");
  assert.equal(rig.actions.length, 302);
  assert.ok(rig.scheduler.created <= 6, `timers created: ${rig.scheduler.created}`);
});

// ── 401: refresh once, retry once ────────────────────────────────────────────────────────────────────

test("401 before the stream: refresh once, retry once with the same client_request_id and the new token, then success", async () => {
  const rig = makeRig({
    responders: [() => jsonResponse(401, detail("invalid_token", "Token expired.")), ok(simpleStream)],
  });
  const result = await rig.start().result;
  assert.equal(result.kind, "finished");
  assert.equal(rig.refreshCalls.count, 1);
  assert.equal(rig.fetch.calls.length, 2);
  assert.equal(rig.fetch.calls[0].headers["authorization"], `Bearer ${TOKEN_CANARY}`);
  assert.equal(rig.fetch.calls[1].headers["authorization"], `Bearer ${NEW_TOKEN_CANARY}`);
  assert.equal(JSON.parse(rig.fetch.calls[0].body).client_request_id, REQUEST_ID);
  assert.equal(JSON.parse(rig.fetch.calls[1].body).client_request_id, REQUEST_ID, "same id: nothing was stored by the 401");
  assert.equal(rig.fetch.calls[1].body, rig.fetch.calls[0].body);
});

test("a second 401 ends as auth_expired: one refresh, two requests, no third", async () => {
  const rig = makeRig({
    responders: [() => jsonResponse(401, detail("invalid_token", "x")), () => jsonResponse(401, detail("invalid_token", "x"))],
  });
  const result = await rig.start().result;
  assert.equal(result.kind, "auth_expired");
  assert.equal(rig.refreshCalls.count, 1);
  assert.equal(rig.fetch.calls.length, 2);
});

test("a failed refresh ends as auth_expired with no retry; the raw error and its Bearer token are never kept", async () => {
  const spy = installConsoleSpy();
  try {
    const rawError = Object.assign(new Error(`Request failed with status code 401 ${TOKEN_CANARY}`), {
      isAxiosError: true,
      config: { headers: { Authorization: `Bearer ${TOKEN_CANARY}` } },
      response: { status: 401, data: { detail: BODY_CANARY } },
    });
    const rig = makeRig({ responders: [() => jsonResponse(401, detail("invalid_token", "x"))], refresh: () => Promise.reject(rawError) });
    const result = await rig.start().result;
    assert.equal(result.kind, "auth_expired");
    assert.equal(rig.fetch.calls.length, 1, "no retry after a failed refresh");
    assert.equal(rig.refreshCalls.count, 1);
    const dump = JSON.stringify([result, rig.actions]) + String(Object.values(result));
    assert.ok(!dump.includes(TOKEN_CANARY));
    assert.ok(!dump.includes(BODY_CANARY));
  } finally {
    spy.restore();
  }
  assert.deepEqual(spy.calls, []);
});

test("a refresh that returns no usable token ends as auth_expired", async () => {
  const rig = makeRig({ responders: [() => jsonResponse(401, detail("invalid_token", "x"))], refresh: () => Promise.resolve("") });
  const result = await rig.start().result;
  assert.equal(result.kind, "auth_expired");
  assert.equal(rig.fetch.calls.length, 1);
});

test("two parallel turns each call the injected refresh once and each retries once: no loop", async () => {
  const rig = makeRig({
    responders: [
      () => jsonResponse(401, detail("invalid_token", "x")),
      () => jsonResponse(401, detail("invalid_token", "x")),
      ok(simpleStream),
      ok(simpleStream),
    ],
  });
  const [a, b] = await Promise.all([rig.start({ clientRequestId: REQUEST_ID }).result, rig.start({ clientRequestId: OTHER_REQUEST_ID }).result]);
  assert.equal(a.kind, "finished");
  assert.equal(b.kind, "finished");
  assert.equal(rig.refreshCalls.count, 2, "one call per turn; the real single flight lives in client.ts (6b-3a)");
  assert.equal(rig.fetch.calls.length, 4);
});

test("the stall timer does not run while a refresh is pending; the hard cap still does", async () => {
  let release!: (token: string) => void;
  const rig = makeRig({
    responders: [() => jsonResponse(401, detail("invalid_token", "x")), ok(simpleStream)],
    refresh: () => new Promise<string>((resolve) => (release = resolve)),
  });
  const handle = rig.start();
  await settle();
  await rig.scheduler.advance(STALL_MS + 5_000); // longer than the stall limit
  release(NEW_TOKEN_CANARY);
  const result = await settles(handle.result);
  assert.equal(result.kind, "finished");

  const slow = makeRig({
    responders: [() => jsonResponse(401, detail("invalid_token", "x"))],
    refresh: () => new Promise<string>(() => undefined),
  });
  const h2 = slow.start();
  await settle();
  await slow.scheduler.advance(HARD_CAP_MS);
  const r2 = await settles(h2.result);
  assert.equal(r2.kind, "interrupted");
  if (r2.kind === "interrupted") assert.equal(r2.reason, "timeout");
});

// ── HTTP errors before the stream ────────────────────────────────────────────────────────────────────

test("429: retry_after_seconds in the body wins over the header", async () => {
  const rig = makeRig({
    responders: [() => jsonResponse(429, detail("chat_rate_limit_exceeded", "x", { retry_after_seconds: 17 }), { "retry-after": "9" })],
  });
  const result = await rig.start().result;
  assert.equal(result.kind, "http_error");
  if (result.kind === "http_error") {
    assert.equal(result.status, 429);
    assert.equal(result.error.code, "chat_rate_limit_exceeded");
    assert.equal(result.error.retryAfterSeconds, 17);
  }
});

test("429: with no number in the body the Retry-After header is used", async () => {
  const rig = makeRig({ responders: [() => jsonResponse(429, detail("chat_busy", "x"), { "retry-after": "9" })] });
  const result = await rig.start().result;
  assert.equal(result.kind, "http_error");
  if (result.kind === "http_error") assert.equal(result.error.retryAfterSeconds, 9);
});

test("429: with neither, the default of 30 seconds", async () => {
  const rig = makeRig({ responders: [() => jsonResponse(429, detail("chat_daily_limit_reached", "x"))] });
  const result = await rig.start().result;
  assert.equal(result.kind, "http_error");
  if (result.kind === "http_error") assert.equal(result.error.retryAfterSeconds, 30);
});

test("409 duplicate_request carries message_id and outcome", async () => {
  const messageId = "ad9f4ae1-5c3a-4dcf-b9dc-1f41bbd96800";
  const rig = makeRig({ responders: [() => jsonResponse(409, detail("duplicate_request", "x", { message_id: messageId, outcome: "pending" }))] });
  const result = await rig.start().result;
  assert.equal(result.kind, "http_error");
  if (result.kind === "http_error") {
    assert.equal(result.status, 409);
    assert.equal(result.error.code, "duplicate_request");
    assert.deepEqual(result.error.duplicate, { messageId, outcome: "pending" });
  }
});

test("413, 422 (both shapes), 404 and 503 are mapped by the chat error mapper", async () => {
  const cases: Array<[number, unknown, string]> = [
    [413, detail("file_too_large", "x"), "file_too_large"],
    [422, detail("invalid_message", "x"), "invalid_message"],
    [422, detail("message_too_long", "x"), "message_too_long"],
    [422, { detail: [{ loc: ["body", "content"], msg: "too long", type: "string_too_long" }] }, "invalid_request"],
    [404, detail("not_found", "x"), "not_found"],
    [503, detail("service_unavailable", "x"), "service_unavailable"],
    [503, detail("chat_disabled", "x"), "chat_disabled"],
    [500, detail("internal_error", "x"), "internal_error"],
  ];
  for (const [status, body, code] of cases) {
    const result = await makeRig({ responders: [() => jsonResponse(status, body)] }).start().result;
    assert.equal(result.kind, "http_error", `${status} ${code}`);
    if (result.kind === "http_error") {
      assert.equal(result.status, status);
      assert.equal(result.error.code, code);
    }
  }
});

test("a non-JSON error body maps by status only and its text is not kept", async () => {
  const rig = makeRig({ responders: [() => new Response(`<html><body>${BODY_CANARY}</body></html>`, { status: 502, headers: { "content-type": "text/html" } })] });
  const result = await rig.start().result;
  assert.equal(result.kind, "http_error");
  if (result.kind === "http_error") assert.equal(result.error.code, "service_unavailable");
  assert.ok(!JSON.stringify(result).includes(BODY_CANARY));
});

test("an error body that is JSON but claims an invented code is mapped by status; the server message is not kept", async () => {
  const rig = makeRig({ responders: [() => jsonResponse(429, detail("totally_new_limit", BODY_CANARY, { retry_after_seconds: 4 }))] });
  const result = await rig.start().result;
  assert.equal(result.kind, "http_error");
  if (result.kind === "http_error") assert.equal(result.error.code, "rate_limited");
  assert.ok(!JSON.stringify(result).includes(BODY_CANARY));
  assert.ok(!JSON.stringify(result).includes("totally_new_limit"));
});

test("an error body is read only up to a small cap, then the reader is cancelled", async () => {
  let body: ReturnType<typeof controlledBody> | undefined;
  const rig = makeRig({
    responders: [
      (call) => {
        body = controlledBody(call.signal);
        const chunk = new Uint8Array(MAX_ERROR_BODY_BYTES);
        chunk.fill(32);
        body.push(chunk);
        body.push(chunk);
        body.push(chunk);
        return new Response(body.stream, { status: 503, headers: { "content-type": "application/json" } });
      },
    ],
  });
  const result = await settles(rig.start().result);
  assert.equal(result.kind, "http_error");
  if (result.kind === "http_error") assert.equal(result.error.code, "service_unavailable");
  assert.equal(body?.cancelled, true);
});

test("the X-Request-ID of an error response is kept when it looks like an id, otherwise dropped", async () => {
  const good = await makeRig({ responders: [() => jsonResponse(404, detail("not_found", "x"), { "x-request-id": "abc-123_DEF.9" })] }).start().result;
  assert.equal(good.requestId, "abc-123_DEF.9");
  const bad = await makeRig({ responders: [() => jsonResponse(404, detail("not_found", "x"), { "x-request-id": "has spaces <b>" })] }).start().result;
  assert.equal(bad.requestId, null);
  const none = await makeRig({ responders: [() => jsonResponse(404, detail("not_found", "x"))] }).start().result;
  assert.equal(none.requestId, null);
});

// ── protocol and network failures ────────────────────────────────────────────────────────────────────

test("a 200 that is not an event stream (a proxy page) is a protocol error and is never parsed as events", async () => {
  const cases: Array<Record<string, string>> = [{ "content-type": "text/html" }, { "content-type": "application/json" }, {}];
  for (const headers of cases) {
    const rig = makeRig({ responders: [(call) => streamResponse([simpleStream], headers, call.signal)] });
    const result = await rig.start().result;
    assert.equal(result.kind, "protocol_error", JSON.stringify(headers));
    if (result.kind === "protocol_error") assert.equal(result.code, "bad_content_type");
    assert.deepEqual(rig.actions, [], "valid-looking events in the wrong content type are ignored");
  }
});

test("a content type that merely mentions event-stream later in the value is not accepted", async () => {
  const rig = makeRig({ responders: [(call) => streamResponse([simpleStream], { "content-type": "text/html; note=text/event-stream" }, call.signal)] });
  const result = await rig.start().result;
  assert.equal(result.kind, "protocol_error");
});

test("a 200 event-stream with no body is a protocol error (no_body), not a hang", async () => {
  const rig = makeRig({ responders: [() => new Response(null, { status: 200, headers: { "content-type": "text/event-stream" } })] });
  const result = await rig.start().result;
  assert.equal(result.kind, "protocol_error");
  if (result.kind === "protocol_error") assert.equal(result.code, "no_body");
});

test("a 2xx other than 200 is not read as a stream", async () => {
  const rig = makeRig({ responders: [() => new Response(null, { status: 204 })] });
  const result = await rig.start().result;
  assert.equal(result.kind, "protocol_error");
});

test("a network error before any response is network_error and keeps nothing of the error", async () => {
  const rig = makeRig({
    responders: [
      () => {
        throw new TypeError(`fetch failed ${TOKEN_CANARY} ${QUESTION_CANARY}`);
      },
    ],
  });
  const result = await rig.start({ text: QUESTION_CANARY }).result;
  assert.equal(result.kind, "network_error");
  assert.ok(!JSON.stringify(result).includes(TOKEN_CANARY));
  assert.ok(!JSON.stringify(result).includes(QUESTION_CANARY));
});

// ── abort ────────────────────────────────────────────────────────────────────────────────────────────

test("abort before the response: cancelled, the signal is aborted, no action", async () => {
  const rig = makeRig({ responders: [() => new Promise<Response>(() => undefined)] });
  const handle = rig.start();
  await settle();
  handle.abort();
  const result = await handle.result;
  assert.equal(result.kind, "cancelled");
  assert.equal(rig.fetch.calls[0].signal?.aborted, true);
  assert.deepEqual(rig.actions, []);
  assert.equal(rig.scheduler.pending(), 0);
});

test("abort right after start, before fetch has even answered, still cancels", async () => {
  const rig = makeRig({ responders: [ok(simpleStream)] });
  const handle = rig.start();
  handle.abort();
  const result = await handle.result;
  assert.equal(result.kind, "cancelled");
  assert.deepEqual(rig.actions, []);
});

test("abort in the middle of the stream: cancelled; bytes pushed later are never delivered; the reader is cancelled", async () => {
  let body: ReturnType<typeof controlledBody> | undefined;
  const rig = makeRig({
    responders: [
      (call) => {
        const opened = openStream(call.signal);
        body = opened.body;
        body.push(sse("meta", META) + sse("token", { text: "one" }));
        return opened.response;
      },
    ],
  });
  const handle = rig.start();
  await settle();
  await settle();
  assert.deepEqual(eventNames(rig.actions), ["meta", "token"]);
  handle.abort();
  body?.push(sse("token", { text: "two" }) + sse("done", DONE));
  await settle();
  const result = await handle.result;
  assert.equal(result.kind, "cancelled");
  assert.deepEqual(eventNames(rig.actions), ["meta", "token"], "nothing after the abort");
  assert.equal(body?.cancelled, true);
});

test("abort called from inside onAction stops the rest of an already buffered chunk", async () => {
  let handle: ReturnType<Rig["start"]> | undefined;
  const rig = makeRig({
    responders: [ok(sse("meta", META) + sse("token", { text: "a" }) + sse("token", { text: "b" }) + sse("token", { text: "c" }) + sse("done", DONE))],
    onAction: (action) => {
      if (action.type === "event" && action.event.name === "token") handle?.abort();
    },
  });
  handle = rig.start();
  const result = await handle.result;
  assert.equal(result.kind, "cancelled");
  assert.deepEqual(eventNames(rig.actions), ["meta", "token"], "the second and third token and done were never delivered");
});

test("abort after done keeps the finished result and delivers nothing more", async () => {
  const rig = makeRig({ responders: [ok(simpleStream)] });
  const handle = rig.start();
  const result = await handle.result;
  const before = rig.actions.length;
  handle.abort();
  await settle();
  assert.equal(result.kind, "finished");
  assert.equal((await handle.result).kind, "finished");
  assert.equal(rig.actions.length, before);
});

test("abort twice is harmless", async () => {
  const rig = makeRig({ responders: [() => new Promise<Response>(() => undefined)] });
  const handle = rig.start();
  handle.abort();
  handle.abort();
  assert.equal((await handle.result).kind, "cancelled");
});

test("abort during the refresh stops the retry", async () => {
  let release!: (token: string) => void;
  const rig = makeRig({
    responders: [() => jsonResponse(401, detail("invalid_token", "x")), ok(simpleStream)],
    refresh: () => new Promise<string>((resolve) => (release = resolve)),
  });
  const handle = rig.start();
  await settle();
  handle.abort();
  release(NEW_TOKEN_CANARY);
  const result = await handle.result;
  assert.equal(result.kind, "cancelled");
  assert.equal(rig.fetch.calls.length, 1, "no retry after the abort");
  assert.deepEqual(rig.actions, []);
});

// ── watchdogs ────────────────────────────────────────────────────────────────────────────────────────

test("no byte for 30 seconds aborts the request and ends as interrupted (stalled)", async () => {
  let body: ReturnType<typeof controlledBody> | undefined;
  const rig = makeRig({
    responders: [
      (call) => {
        const opened = openStream(call.signal);
        body = opened.body;
        body.push(sse("meta", META));
        return opened.response;
      },
    ],
  });
  const handle = rig.start();
  await settle();
  await rig.scheduler.advance(STALL_MS - 1);
  assert.equal(rig.fetch.calls[0].signal?.aborted, false, "not yet");
  await rig.scheduler.advance(1);
  const result = await settles(handle.result);
  assert.equal(result.kind, "interrupted");
  if (result.kind === "interrupted") assert.equal(result.reason, "stalled");
  assert.equal(rig.fetch.calls[0].signal?.aborted, true);
  assert.equal(body?.cancelled, true);
  assert.equal(rig.scheduler.pending(), 0);
});

test("the stall timer also covers waiting for the response", async () => {
  const rig = makeRig({ responders: [() => new Promise<Response>(() => undefined)] });
  const handle = rig.start();
  await settle();
  await rig.scheduler.advance(STALL_MS);
  const result = await settles(handle.result);
  assert.equal(result.kind, "interrupted");
  if (result.kind === "interrupted") assert.equal(result.reason, "stalled");
});

test("a ping counts as a byte: it restarts the stall timer", async () => {
  let body: ReturnType<typeof controlledBody> | undefined;
  const rig = makeRig({
    responders: [
      (call) => {
        const opened = openStream(call.signal);
        body = opened.body;
        body.push(sse("meta", META));
        return opened.response;
      },
    ],
  });
  const handle = rig.start();
  await settle();
  await rig.scheduler.advance(20_000);
  body?.push(": ping\n\n");
  await settle();
  await rig.scheduler.advance(20_000); // 40 s in total, but only 20 s since the last byte
  assert.equal(rig.fetch.calls[0].signal?.aborted, false);
  body?.push(sse("done", DONE));
  const result = await settles(handle.result);
  assert.equal(result.kind, "finished");
});

test("a hard cap of 70 seconds from the start ends the turn as interrupted (timeout), even while pings keep arriving", async () => {
  let body: ReturnType<typeof controlledBody> | undefined;
  const rig = makeRig({
    responders: [
      (call) => {
        const opened = openStream(call.signal);
        body = opened.body;
        body.push(sse("meta", META));
        return opened.response;
      },
    ],
  });
  const handle = rig.start();
  await settle();
  for (let t = 0; t < HARD_CAP_MS - 10_000; t += 10_000) {
    await rig.scheduler.advance(10_000);
    body?.push(": ping\n\n");
    await settle();
  }
  assert.equal(rig.fetch.calls[0].signal?.aborted, false, "not yet at 60 s");
  await rig.scheduler.advance(10_000);
  const result = await settles(handle.result);
  assert.equal(result.kind, "interrupted");
  if (result.kind === "interrupted") assert.equal(result.reason, "timeout");
  assert.equal(rig.fetch.calls[0].signal?.aborted, true);
});

test("the limits are the ones of the plan: 30 s without a byte, 70 s in all", () => {
  assert.equal(STALL_MS, 30_000);
  assert.equal(HARD_CAP_MS, 70_000);
  assert.equal(MAX_ERROR_BODY_BYTES, 16 * 1024);
});

test("a watchdog that fires after the stream has finished does nothing (timers are cleared)", async () => {
  const rig = makeRig({ responders: [ok(simpleStream)] });
  const result = await rig.start().result;
  assert.equal(result.kind, "finished");
  assert.equal(rig.scheduler.pending(), 0);
  const calls = rig.fetch.calls.length;
  await rig.scheduler.advance(HARD_CAP_MS * 2);
  assert.equal(rig.fetch.calls.length, calls);
  assert.equal(rig.actions.at(-1)?.type, "event");
});

// ── privacy ──────────────────────────────────────────────────────────────────────────────────────────

test(
  "canary token, canary question and canary body text never appear in any result, error or console output",
  noConsole(async () => {
    const scenarios: Array<() => Promise<unknown[]>> = [];
    const run = async (rig: Rig, text = QUESTION_CANARY) => {
      const result = await rig.start({ text }).result;
      return [result, rig.actions];
    };
    scenarios.push(() => run(makeRig({ responders: [ok(simpleStream)] })));
    scenarios.push(() => run(makeRig({ responders: [() => jsonResponse(422, detail("invalid_message", BODY_CANARY))] })));
    scenarios.push(() => run(makeRig({ responders: [() => jsonResponse(429, detail("chat_busy", BODY_CANARY, { retry_after_seconds: 3 }))] })));
    scenarios.push(() => run(makeRig({ responders: [() => new Response(BODY_CANARY, { status: 500 })] })));
    scenarios.push(() => run(makeRig({ responders: [() => jsonResponse(401, detail("invalid_token", BODY_CANARY)), () => jsonResponse(401, detail("invalid_token", BODY_CANARY))] })));
    scenarios.push(() =>
      run(
        makeRig({
          responders: [() => jsonResponse(401, detail("invalid_token", "x"))],
          refresh: () => Promise.reject(Object.assign(new Error(TOKEN_CANARY), { config: { headers: { Authorization: `Bearer ${TOKEN_CANARY}` } } })),
        }),
      ),
    );
    scenarios.push(() =>
      run(
        makeRig({
          responders: [
            () => {
              throw new Error(`${TOKEN_CANARY} ${QUESTION_CANARY}`);
            },
          ],
        }),
      ),
    );
    scenarios.push(() => run(makeRig({ responders: [ok(sse("meta", META) + sse("error", { code: "internal_error", message: BODY_CANARY, partial: false }))] })));
    for (const scenario of scenarios) {
      const [result, actions] = (await scenario()) as [unknown, unknown];
      const dump = JSON.stringify([result, actions]);
      assert.ok(!dump.includes(QUESTION_CANARY), "question in a result");
      assert.ok(!dump.includes(NEW_TOKEN_CANARY), "token in a result");
      assert.ok(!dump.includes("CANARY.token.OLD"), "token in a result");
      // The reducer actions are the caller's input and carry the event as sent (an error event has its message);
      // the RESULT must hold no server text.
      assert.ok(!JSON.stringify(result).includes(BODY_CANARY), "server text in a result");
    }
  }),
);

test("the question appears only in the request body", async () => {
  const rig = makeRig({ responders: [ok(simpleStream)] });
  const result = await rig.start({ text: QUESTION_CANARY }).result;
  const call = rig.fetch.calls[0];
  assert.ok(call.body.includes(QUESTION_CANARY));
  assert.ok(!call.url.includes("canary"));
  assert.ok(!Object.values(call.headers).some((v) => v.includes(QUESTION_CANARY)));
  assert.ok(!JSON.stringify(result).includes(QUESTION_CANARY));
});

// ── source discipline of the file itself ─────────────────────────────────────────────────────────────

test("streamClient.ts and retryDecision.ts need no browser global, no env and no alias, and import only relative .ts files", () => {
  const dir = path.resolve(import.meta.dirname ?? ".", "../stream");
  for (const file of ["streamClient.ts", "retryDecision.ts"]) {
    const text = fs.readFileSync(path.join(dir, file), "utf-8");
    assert.ok(!/import\.meta/.test(text), `${file} uses import.meta`);
    assert.ok(!/\bwindow\b/.test(text), `${file} uses window`);
    assert.ok(!/\bdocument\b/.test(text), `${file} uses document`);
    assert.ok(!/from\s+["']@\//.test(text), `${file} uses the @/ alias`);
    assert.ok(!/globalThis\.fetch|\bfetch\(/.test(text.replace(/deps\.fetch\(/g, "")), `${file} calls a global fetch directly`);
    for (const m of text.matchAll(/from\s+["']([^"']+)["']/g)) {
      assert.ok(m[1].startsWith(".") && m[1].endsWith(".ts"), `${file} imports ${m[1]}`);
    }
  }
});

test("parseSse is the parser in use: the saved answered stream parses to the same events through it and through the client", async () => {
  const parser = createSseParser();
  const items = parser.push(wireBytes(streams.answered));
  const rig = makeRig({ responders: [ok(streams.answered)] });
  await rig.start().result;
  assert.equal(items.length, rig.actions.length);
});

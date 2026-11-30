import test from "node:test";
import assert from "node:assert/strict";
import { KNOWN_OUTCOMES, normalizeLanguage, normalizeOutcome, validateSseEvent } from "../api/chatSchemas.ts";
import { installConsoleSpy } from "./chunking.ts";

const META = { message_id: "68d57458-1a36-4854-a971-6e3b805168b9", user_message_id: "f764aa9f-7526-400c-aed6-65e32c0abcd7", route: "rag", language: "en" };
const CITATION = {
  label: "S1",
  document_title: "Intro to React",
  location_kind: "page",
  page_start: 3,
  page_end: 3,
  heading_path: "Components > Props",
  snippet: "A prop is an input.",
};
const DONE = {
  outcome: "answered",
  partial: false,
  usage: { prompt_tokens: 900, completion_tokens: 120, estimated: false },
  latency_ms: { first_token: 1593, total: 1593 },
};

const VALID: Array<[string, unknown]> = [
  ["meta", META],
  ["token", { text: "hi" }],
  ["token", { text: "" }],
  ["replace", { text: "refusal", outcome: "no_valid_citations" }],
  ["citations", { items: [CITATION] }],
  ["citations", { items: [] }],
  ["citations", { items: [{ ...CITATION, location_kind: "section", page_start: null, page_end: null, heading_path: null }] }],
  ["error", { code: "stream_interrupted", message: "The answer was interrupted.", partial: true }],
  ["done", DONE],
];

test("every documented event shape validates", () => {
  for (const [name, data] of VALID) {
    const r = validateSseEvent(name, data);
    assert.ok(r.ok, `${name} ${JSON.stringify(data)}`);
    if (r.ok) assert.equal(r.event.name, name);
  }
});

test("unknown extra fields are tolerated and dropped", () => {
  const r = validateSseEvent("meta", { ...META, future_field: { a: 1 } });
  assert.ok(r.ok);
  if (r.ok && r.event.name === "meta") assert.ok(!("future_field" in r.event.data));
  assert.ok(validateSseEvent("done", { ...DONE, usage: { ...DONE.usage, cached: 3 }, extra: 1 }).ok);
  assert.ok(validateSseEvent("citations", { items: [{ ...CITATION, score: 0.9 }], more: 1 }).ok);
});

test("wrong or missing fields are rejected as a schema mismatch", () => {
  const BAD: Array<[string, unknown]> = [
    ["meta", { ...META, message_id: 5 }],
    ["meta", { user_message_id: "x", route: "rag", language: "en" }],
    ["token", { text: 5 }],
    ["token", {}],
    ["token", null],
    ["token", "text"],
    ["replace", { text: "x" }],
    ["citations", { items: "no" }],
    ["citations", { items: [{ ...CITATION, label: undefined }] }],
    ["error", { code: "x", message: "y" }],
    ["done", { outcome: "answered", partial: false }],
    ["done", { ...DONE, usage: { prompt_tokens: "1" } }],
    ["surprise", {}],
  ];
  for (const [name, data] of BAD) {
    const r = validateSseEvent(name, data);
    assert.ok(!r.ok, `${name} ${JSON.stringify(data)}`);
    if (!r.ok) assert.deepEqual(r.error, { code: "schema_mismatch", event: name === "surprise" ? "unknown" : name });
  }
});

test("the validator never logs and its error carries no payload text", () => {
  const canary = "CANARY-77c1-private-answer";
  const spy = installConsoleSpy();
  const results = [
    validateSseEvent("token", { text: 123, canary }),
    validateSseEvent("meta", { message_id: canary, user_message_id: 7, route: canary, language: canary }),
    validateSseEvent("done", { outcome: canary, partial: canary }),
    validateSseEvent(canary, { text: canary }),
    validateSseEvent("citations", { items: [{ label: canary }] }),
    validateSseEvent("error", { code: canary, message: canary, partial: canary }),
  ];
  spy.restore();
  assert.equal(spy.calls.length, 0);
  for (const r of results) {
    assert.ok(!r.ok);
    if (!r.ok) assert.deepEqual(Object.keys(r.error).sort(), ["code", "event"]);
    assert.ok(!JSON.stringify(r).includes(canary), "no payload text, not even an unknown event name");
  }
});

test("outcome stays a string; the helper maps it to the known set or unknown", () => {
  for (const o of KNOWN_OUTCOMES) assert.equal(normalizeOutcome(o), o);
  for (const o of ["answered", "truncated", "fallback_retrieval_only", "budget_retrieval_only", "schedule_answered", "cancelled", "interrupted"]) {
    assert.ok((KNOWN_OUTCOMES as readonly string[]).includes(o));
  }
  for (const o of ["", "ANSWERED", "new_outcome", "__proto__", "constructor", "toString"]) assert.equal(normalizeOutcome(o), "unknown");
  const r = validateSseEvent("done", { ...DONE, outcome: "some_future_outcome" });
  assert.ok(r.ok);
  if (r.ok && r.event.name === "done") assert.equal(r.event.data.outcome, "some_future_outcome");
});

test("language helper: en, mr, hi, else unknown", () => {
  assert.equal(normalizeLanguage("en"), "en");
  assert.equal(normalizeLanguage("mr"), "mr");
  assert.equal(normalizeLanguage("hi"), "hi");
  for (const l of ["unknown", "fr", "EN", "", "__proto__"]) assert.equal(normalizeLanguage(l), "unknown");
});

import test from "node:test";
import assert from "node:assert/strict";
import { chatKeys } from "../page/chatKeys.ts";
import { loadScopeClasses, ChatQueryError } from "../page/scopeData.ts";
import { chatPathForClass, readPreselectedClass, CHAT_PATH } from "../page/chatPaths.ts";

// Step 6b-6: query keys carry the user id; the class query turns every error into a mapped one before React sees it;
// the class preselect link is built and read in one place.

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

test("chat query keys carry the user id, and differ per user", () => {
  assert.deepEqual(chatKeys.root("u1"), ["chat", "u1"]);
  assert.deepEqual(chatKeys.scopeClasses("u1"), ["chat", "u1", "scope-classes"]);
  assert.notDeepEqual(chatKeys.scopeClasses("u1"), chatKeys.scopeClasses("u2"));
  assert.ok(chatKeys.scopeClasses("u1").includes("u1"));
});

test("a chat query key cannot be built without a user id", () => {
  for (const bad of ["", undefined, null, 5, {}]) {
    assert.throws(() => chatKeys.scopeClasses(bad as never), /user id/);
    assert.throws(() => chatKeys.root(bad as never), /user id/);
  }
});

test("class list: valid data passes, unknown fields are dropped", async () => {
  const out = await loadScopeClasses(async () => [
    { id: UUID_A, name: "Class 10A", kind: "standard", secret: "x", subjects: [{ id: UUID_B, name: "Maths", code: "M1", extra: 1 }] },
  ]);
  assert.deepEqual(out, [{ id: UUID_A, name: "Class 10A", subjects: [{ id: UUID_B, name: "Maths" }] }]);
});

test("class list: data of the wrong shape becomes a mapped error with no payload text", async () => {
  const SENTINEL = "SENTINEL-PAYLOAD-TEXT";
  await assert.rejects(
    () => loadScopeClasses(async () => ({ not: SENTINEL })),
    (err: unknown) => {
      assert.ok(err instanceof ChatQueryError);
      assert.equal(err.info.code, "unexpected_response");
      assert.ok(!JSON.stringify(err.info).includes(SENTINEL));
      assert.ok(!String(err.message).includes(SENTINEL));
      return true;
    },
  );
});

test("class list: an axios-like error is mapped; server text, question text and headers never survive", async () => {
  const SENTINEL = "SENTINEL-SERVER-TEXT";
  const QUESTION = "SENTINEL-QUESTION-TEXT";
  const axiosLike = {
    isAxiosError: true,
    message: SENTINEL,
    config: { data: JSON.stringify({ content: QUESTION }), headers: { Authorization: "Bearer SENTINEL-TOKEN" } },
    response: { status: 503, data: { detail: { code: "chat_disabled", message: SENTINEL } }, headers: {} },
  };
  await assert.rejects(
    () => loadScopeClasses(async () => Promise.reject(axiosLike)),
    (err: unknown) => {
      assert.ok(err instanceof ChatQueryError);
      assert.equal(err.info.code, "chat_disabled");
      const everything = JSON.stringify({ info: err.info, message: err.message, name: err.name, own: Object.getOwnPropertyNames(err).map((k) => String((err as never)[k])) });
      for (const s of [SENTINEL, QUESTION, "SENTINEL-TOKEN"]) assert.ok(!everything.includes(s), s);
      assert.ok(!("cause" in err) || (err as { cause?: unknown }).cause === undefined, "the raw error is not kept as a cause");
      return true;
    },
  );
});

test("class list: a network error and a thrown non-error are mapped too", async () => {
  await assert.rejects(() => loadScopeClasses(async () => Promise.reject({ isAxiosError: true, message: "Network Error" })), (e: unknown) => e instanceof ChatQueryError && (e as ChatQueryError).info.code === "network_error");
  await assert.rejects(() => loadScopeClasses(async () => Promise.reject("a string")), (e: unknown) => e instanceof ChatQueryError && (e as ChatQueryError).info.code === "unknown_error");
});

test("chat path for a class and reading it back", () => {
  assert.equal(CHAT_PATH, "/chat");
  assert.equal(chatPathForClass(UUID_A), `/chat?class=${UUID_A}`);
  assert.equal(readPreselectedClass(`?class=${UUID_A}`), UUID_A);
  assert.equal(readPreselectedClass(`?x=1&class=${UUID_A}`), UUID_A);
  assert.equal(readPreselectedClass(""), null);
  assert.equal(readPreselectedClass("?class="), null);
  assert.equal(readPreselectedClass("?other=1"), null);
  assert.equal(readPreselectedClass(`?class=${"a".repeat(200)}`), null, "an overlong value is ignored");
  assert.equal(readPreselectedClass("?class=<script>"), null, "only id-like characters");
});

test("a class id is encoded into the link, never trusted raw", () => {
  assert.equal(chatPathForClass("a b&c"), "/chat?class=a%20b%26c");
});

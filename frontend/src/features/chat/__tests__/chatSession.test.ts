// Step 6b-7: the chat session end (logout or a different user). Every registered controller is reset and the maths cache is cleared.
import test from "node:test";
import assert from "node:assert/strict";
import { createChatSession } from "../session/chatSessionCore.ts";

test("ending the session resets every registered controller and clears the maths cache", () => {
  const log: string[] = [];
  const session = createChatSession(() => log.push("math"));
  session.onEnd(() => log.push("a"));
  session.onEnd(() => log.push("b"));
  session.end();
  assert.deepEqual(log.sort(), ["a", "b", "math"]);
});

test("an unregistered controller is not reset again", () => {
  const log: string[] = [];
  const session = createChatSession(() => undefined);
  const off = session.onEnd(() => log.push("a"));
  off();
  session.end();
  assert.deepEqual(log, []);
});

test("a controller that throws does not stop the others or the maths clear", () => {
  const log: string[] = [];
  const session = createChatSession(() => log.push("math"));
  session.onEnd(() => {
    throw new Error("boom with a question text");
  });
  session.onEnd(() => log.push("b"));
  assert.doesNotThrow(() => session.end());
  assert.deepEqual(log.sort(), ["b", "math"]);
});

test("ending twice is harmless, and a later controller is still reset by the next end", () => {
  const log: string[] = [];
  const session = createChatSession(() => log.push("math"));
  session.end();
  session.onEnd(() => log.push("late"));
  session.end();
  assert.deepEqual(log, ["math", "late", "math"], "controllers are reset first, then the maths cache is cleared");
});

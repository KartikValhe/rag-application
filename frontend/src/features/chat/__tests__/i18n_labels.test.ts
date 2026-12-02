import test from "node:test";
import assert from "node:assert/strict";
import { LABEL_WHERE, LABEL_KEYS, type LabelKey, type LabelTable } from "../i18n/labelKeys.ts";
import { en } from "../i18n/en.ts";
import { mr } from "../i18n/mr.ts";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts.ts";

// Labels of the chat screens in English and Marathi (step 6b-4). Keys are shared by one type; this file checks the
// same rules at runtime, because a type check alone does not protect a cast or a JSON import.

const slotsOf = (text: string): string[] => (text.match(/\{[^{}]*\}/g) ?? []).sort();

test("type level: a missing or an extra key is a compile error", () => {
  // @ts-expect-error a table with a missing key must not compile
  const missing: LabelTable = { "composer.send": "Send" };
  // @ts-expect-error a table with an unknown key must not compile
  const extra: LabelTable = { ...en, "not.a.key": "x" };
  void missing;
  void extra;
  const key: LabelKey = "composer.send";
  assert.equal(en[key], "Send");
});

test("en, mr and the where-used table have exactly the same keys", () => {
  const sorted = (o: object) => Object.keys(o).sort();
  assert.deepEqual(sorted(en), sorted(LABEL_WHERE));
  assert.deepEqual(sorted(mr), sorted(LABEL_WHERE));
  assert.deepEqual([...LABEL_KEYS].sort(), sorted(LABEL_WHERE));
});

test("every key has a one-line where-used comment", () => {
  for (const key of LABEL_KEYS) {
    const where = LABEL_WHERE[key];
    assert.ok(typeof where === "string" && where.trim().length > 5, `${key}: where-used is empty`);
    assert.ok(!/[\r\n|]/.test(where), `${key}: where-used must be one line without a pipe`);
  }
});

test("no label is empty or blank, in either language", () => {
  for (const key of LABEL_KEYS) {
    assert.ok(en[key].trim().length > 0, `en ${key} is empty`);
    assert.ok(mr[key].trim().length > 0, `mr ${key} is empty`);
  }
});

test("slots are identical in en and mr, and {n} is the only slot", () => {
  for (const key of LABEL_KEYS) {
    assert.deepEqual(slotsOf(mr[key]), slotsOf(en[key]), `${key}: slots differ`);
    for (const slot of slotsOf(en[key])) assert.equal(slot, "{n}", `${key}: unknown slot ${slot}`);
  }
  assert.ok(LABEL_KEYS.some((k) => en[k].includes("{n}")), "at least one label has the slot");
});

test("slots are identical in en and mr for every row of chatErrorTexts", () => {
  const codes = Object.keys(CHAT_ERROR_TEXTS);
  assert.ok(codes.length > 20);
  for (const code of codes) {
    const row = CHAT_ERROR_TEXTS[code];
    assert.deepEqual(slotsOf(row.mr), slotsOf(row.en), `${code}: slots differ`);
  }
});

test("labels carry no markup", () => {
  for (const key of LABEL_KEYS) {
    assert.ok(!/[<>]/.test(en[key]) && !/[<>]/.test(mr[key]), `${key} contains markup characters`);
  }
});

test("Marathi labels are Devanagari: no Latin letters except the allowed few", () => {
  // 6b-14: no key is allowed Latin letters any more (the English language name moved to the language list).
  for (const key of LABEL_KEYS) {
    assert.ok(!/[A-Za-z]/.test(mr[key].split("{n}").join("")), `mr ${key} has Latin letters: ${mr[key]}`);
    if (!/^[\s{}n/0-9]+$/.test(mr[key])) assert.ok(/[ऀ-ॿ]/.test(mr[key]), `mr ${key} has no Devanagari`);
  }
});

test("the screens of 6b-6 to 6b-10 have their keys", () => {
  const areas = new Set(LABEL_KEYS.map((k) => k.split(".")[0]));
  for (const area of ["scope", "composer", "chat", "history", "delete", "feedback", "sources", "notice", "limit", "stream", "state", "error", "aria"]) {
    assert.ok(areas.has(area), `missing area ${area}`);
  }
  assert.equal(en["composer.counter"], "{n} / 500");
  assert.equal(mr["composer.counter"], "{n} / 500");
});

// Step 6b-9, housekeeping (B143): sources.open and sources.close were never used. They are gone, with their Marathi.
test("sources.open and sources.close are gone from the key list, the where-used notes and both tables", () => {
  for (const key of ["sources.open", "sources.close"]) {
    assert.ok(!(LABEL_KEYS as string[]).includes(key), `${key} is still a key`);
    assert.ok(!Object.prototype.hasOwnProperty.call(LABEL_WHERE, key), `${key} is still in the where-used list`);
    assert.ok(!Object.prototype.hasOwnProperty.call(en, key), `${key} is still in en`);
    assert.ok(!Object.prototype.hasOwnProperty.call(mr, key), `${key} is still in mr`);
  }
});

// Step 6b-13: status.working ("Working on your answer…") is replaced by status.thinking ("Thinking…"), the one running line of the status
// region. The old key is gone from the key list, the notes and both tables, with its Marathi.
test("status.working is gone and status.thinking, thinking.slow and menu.more are in both languages with notes", () => {
  const key = "status.working";
  assert.ok(!(LABEL_KEYS as string[]).includes(key), "still a key");
  assert.ok(!Object.prototype.hasOwnProperty.call(LABEL_WHERE, key), "still in the where-used list");
  assert.ok(!Object.prototype.hasOwnProperty.call(en, key), "still in en");
  assert.ok(!Object.prototype.hasOwnProperty.call(mr, key), "still in mr");
  for (const k of ["status.thinking", "thinking.slow", "menu.more"] as const) {
    assert.ok(LABEL_WHERE[k].includes("6b-13"), `${k} note names its step`);
    assert.ok(en[k].trim().length > 0 && mr[k].trim().length > 0 && en[k] !== mr[k], k);
  }
  assert.equal(en["status.thinking"], "Thinking…");
  assert.equal(en["thinking.slow"], "Still working on it…");
});

test("the 6b-9 labels have where-used notes and both languages", () => {
  for (const key of ["limit.retry", "limit.retryMinutes", "limit.ready", "poll.working"] as const) {
    assert.ok(LABEL_WHERE[key].includes("6b-9"), `${key} note names its step`);
    assert.ok(en[key].trim().length > 0 && mr[key].trim().length > 0, key);
  }
  assert.ok(en["limit.retry"].includes("{n}") && mr["limit.retry"].includes("{n}"));
  assert.ok(!en["limit.retryMinutes"].includes("{n}") && !mr["limit.retryMinutes"].includes("{n}"));
});

// Step 6b-14: the language names and the group label now live in the one language list (i18n/languageOptions.ts) and in the Settings page.
// The three keys of the old switch are gone from the key list and from both tables.
test("the language.* keys of the removed switch are gone", () => {
  for (const key of ["language.label", "language.en", "language.mr"]) {
    assert.ok(!(LABEL_KEYS as string[]).includes(key), `${key} is still a key`);
    assert.ok(!(key in en) && !(key in mr), `${key} is still in a table`);
  }
});

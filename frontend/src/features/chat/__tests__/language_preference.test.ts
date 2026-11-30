import test from "node:test";
import assert from "node:assert/strict";
import {
  LANGUAGE_STORAGE_KEY,
  readLanguagePreference,
  writeLanguagePreference,
  resolveUiLanguage,
  type LanguageStorage,
} from "../i18n/languagePreference.ts";

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const calls: Array<[string, string, string?]> = [];
  const storage: LanguageStorage = {
    getItem: (k) => { calls.push(["get", k]); return data.has(k) ? (data.get(k) as string) : null; },
    setItem: (k, v) => { calls.push(["set", k, v]); data.set(k, v); },
  };
  return { storage, data, calls };
}

test("the key is one fixed name", () => {
  assert.equal(LANGUAGE_STORAGE_KEY, "chat_ui_language");
});

test("read accepts only en and mr; hostile values are ignored", () => {
  const hostile = ["hi", "unknown", "", " mr", "mr ", "MR", "En", "mr-IN", "<script>alert(1)</script>", 'mr"><img src=x>', "null", "undefined", "0", '{"a":1}', "x".repeat(10000), "\u0000"];
  for (const value of hostile) {
    const { storage } = fakeStorage({ [LANGUAGE_STORAGE_KEY]: value });
    assert.equal(readLanguagePreference(storage, true), null, JSON.stringify(value).slice(0, 40));
  }
  assert.equal(readLanguagePreference(fakeStorage({ [LANGUAGE_STORAGE_KEY]: "mr" }).storage, true), "mr");
  assert.equal(readLanguagePreference(fakeStorage({ [LANGUAGE_STORAGE_KEY]: "en" }).storage, true), "en");
  assert.equal(readLanguagePreference(fakeStorage().storage, true), null);
});

test("read with the flag off is always en", () => {
  for (const value of ["mr", "en", "hi", "junk", undefined]) {
    const initial: Record<string, string> = value === undefined ? {} : { [LANGUAGE_STORAGE_KEY]: value };
    assert.equal(readLanguagePreference(fakeStorage(initial).storage, false), "en");
  }
  assert.equal(readLanguagePreference(null, false), "en");
  assert.equal(readLanguagePreference(null, true), null);
});

test("read touches only the one key, and a throwing or odd storage is harmless", () => {
  const { storage, calls } = fakeStorage({ other: "mr", [LANGUAGE_STORAGE_KEY]: "mr" });
  readLanguagePreference(storage, true);
  assert.deepEqual(calls, [["get", LANGUAGE_STORAGE_KEY]]);
  const throwing: LanguageStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
  assert.equal(readLanguagePreference(throwing, true), null);
  assert.equal(writeLanguagePreference(throwing, "mr", true), false);
  const odd = { getItem: () => 42, setItem: () => undefined } as unknown as LanguageStorage;
  assert.equal(readLanguagePreference(odd, true), null);
});

test("write stores only en or mr, under the one key", () => {
  const { storage, data, calls } = fakeStorage();
  assert.equal(writeLanguagePreference(storage, "mr", true), true);
  assert.equal(writeLanguagePreference(storage, "en", true), true);
  assert.deepEqual(calls, [["set", LANGUAGE_STORAGE_KEY, "mr"], ["set", LANGUAGE_STORAGE_KEY, "en"]]);
  assert.deepEqual([...data.keys()], [LANGUAGE_STORAGE_KEY]);
  for (const bad of ["hi", "unknown", "", "MR", "<b>", undefined, null, 1, {}, ["mr"]]) {
    assert.equal(writeLanguagePreference(storage, bad, true), false);
  }
  assert.equal(calls.length, 2);
  assert.equal(writeLanguagePreference(null, "mr", true), false);
});

test("write with the flag off stores nothing", () => {
  const { storage, calls } = fakeStorage();
  assert.equal(writeLanguagePreference(storage, "mr", false), false);
  assert.equal(writeLanguagePreference(storage, "en", false), false);
  assert.equal(calls.length, 0);
});

test("resolveUiLanguage: stored choice, then the browser language, then English; flag off is always en", () => {
  const stored = (v: string) => fakeStorage({ [LANGUAGE_STORAGE_KEY]: v }).storage;
  assert.equal(resolveUiLanguage(stored("mr"), "en-US", true), "mr");
  assert.equal(resolveUiLanguage(stored("en"), "mr-IN", true), "en");
  assert.equal(resolveUiLanguage(fakeStorage().storage, "mr-IN", true), "mr");
  assert.equal(resolveUiLanguage(fakeStorage().storage, "en-GB", true), "en");
  assert.equal(resolveUiLanguage(stored("hi"), "mr-IN", true), "mr");
  assert.equal(resolveUiLanguage(stored("mr"), "mr-IN", false), "en");
  assert.equal(resolveUiLanguage(null, "mr-IN", true), "mr");
  assert.equal(resolveUiLanguage(null, undefined, true), "en");
});

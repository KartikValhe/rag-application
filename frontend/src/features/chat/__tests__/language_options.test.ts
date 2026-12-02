import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LANGUAGE_OPTIONS, availableLanguages, isLanguageCode } from "../i18n/languageOptions.ts";
import { LANGUAGE_STORAGE_KEY, readLanguagePreference, resolveUiLanguage, writeLanguagePreference, type LanguageStorage } from "../i18n/languagePreference.ts";

// Step 6b-14: the languages the chat screen can be shown in are ONE list (code, native name, whether the Marathi build flag must be on).
// The settings radio group and the validation in languagePreference.ts both read it, so a language is added by adding one entry.

function fakeStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const storage: LanguageStorage = {
    getItem: (k) => (data.has(k) ? (data.get(k) as string) : null),
    setItem: (k, v) => void data.set(k, v),
  };
  return { storage, data };
}

test("the list is English and Marathi, each name in its own language; only Marathi needs the flag", () => {
  assert.deepEqual(
    LANGUAGE_OPTIONS.map((o) => [o.code, o.nativeName, o.requiresMarathiFlag]),
    [
      ["en", "English", false],
      ["mr", "मराठी", true],
    ],
  );
});

test("the list has no duplicate code and every code is a short lower-case code", () => {
  const codes = LANGUAGE_OPTIONS.map((o) => o.code);
  assert.equal(new Set(codes).size, codes.length);
  for (const code of codes) assert.match(code, /^[a-z]{2,3}$/);
});

test("with the flag off only English is available; with it on, every entry", () => {
  assert.deepEqual(availableLanguages(false).map((o) => o.code), ["en"]);
  assert.deepEqual(availableLanguages(true).map((o) => o.code), ["en", "mr"]);
});

test("isLanguageCode accepts exactly the codes of the list", () => {
  for (const o of LANGUAGE_OPTIONS) assert.equal(isLanguageCode(o.code), true);
  for (const bad of ["hi", "unknown", "", " mr", "MR", "mr-IN", "<b>", null, undefined, 1, {}, ["mr"]]) assert.equal(isLanguageCode(bad), false, String(bad));
});

test("one source: every code in the list is stored and read back by languagePreference.ts (flag on)", () => {
  for (const o of LANGUAGE_OPTIONS) {
    const { storage, data } = fakeStorage();
    assert.equal(writeLanguagePreference(storage, o.code, true), true, `write ${o.code}`);
    assert.equal(data.get(LANGUAGE_STORAGE_KEY), o.code);
    assert.equal(readLanguagePreference(storage, true), o.code, `read ${o.code}`);
    assert.equal(resolveUiLanguage(storage, "en-US", true), o.code, `resolve ${o.code}`);
  }
});

test("one source: a code that is not in the list is refused by write and ignored by read", () => {
  for (const bad of ["hi", "unknown", "", "EN", "mr ", "<script>", undefined, null, 5]) {
    const { storage, data } = fakeStorage();
    assert.equal(writeLanguagePreference(storage, bad, true), false, String(bad));
    assert.equal(data.size, 0);
    if (typeof bad === "string") assert.equal(readLanguagePreference(fakeStorage({ [LANGUAGE_STORAGE_KEY]: bad }).storage, true), null, bad);
  }
});

test("languagePreference.ts takes its accepted codes from the list, not from a second literal list", () => {
  const source = readFileSync(new URL("../i18n/languagePreference.ts", import.meta.url), "utf8");
  assert.match(source, /from "\.\/languageOptions/);
  assert.match(source, /isLanguageCode\(/);
  assert.doesNotMatch(source, /===\s*"en"\s*\|\|\s*raw\s*===\s*"mr"/);
});

test("languagePreference.ts stays the only file in features/chat that touches storage, with the one key", () => {
  assert.equal(LANGUAGE_STORAGE_KEY, "chat_ui_language");
  const list = readFileSync(new URL("../i18n/languageOptions.ts", import.meta.url), "utf8");
  assert.doesNotMatch(list, /localStorage|sessionStorage|getItem|setItem|console/);
});

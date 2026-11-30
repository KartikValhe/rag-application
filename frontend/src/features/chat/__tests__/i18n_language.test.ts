import test from "node:test";
import assert from "node:assert/strict";
import { langAttr, pickTextLanguage, defaultLanguageFromNavigator } from "../i18n/language.ts";
import { marathiUiEnabled } from "../i18n/marathiFlag.ts";
import { fillSlots, translate, pickErrorText, SLOT_FALLBACK } from "../i18n/format.ts";
import { fillRetrySlot } from "../errors/chatErrors.ts";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts.ts";
import { en } from "../i18n/en.ts";
import { mr } from "../i18n/mr.ts";

test("langAttr: en, mr and hi are kept; unknown and anything else omit the attribute", () => {
  const table: Array<[string | undefined | null, string | undefined]> = [
    ["en", "en"], ["mr", "mr"], ["hi", "hi"],
    ["unknown", undefined], [undefined, undefined], [null, undefined], ["", undefined],
    ["EN", undefined], ["en-US", undefined], ["xx", undefined], ['mr" onload="x', undefined],
  ];
  for (const [input, expected] of table) assert.equal(langAttr(input), expected, String(input));
});

test("marathiUiEnabled: on in dev, off in production, an explicit value wins", () => {
  const table: Array<[{ DEV?: boolean; VITE_CHAT_MARATHI_UI?: string } | undefined, boolean]> = [
    [{ DEV: true }, true],
    [{ DEV: false }, false],
    [{}, false],
    [undefined, false],
    [{ DEV: false, VITE_CHAT_MARATHI_UI: "true" }, true],
    [{ DEV: true, VITE_CHAT_MARATHI_UI: "false" }, false],
    [{ DEV: false, VITE_CHAT_MARATHI_UI: "yes" }, false],
    [{ DEV: false, VITE_CHAT_MARATHI_UI: "1" }, false],
    [{ DEV: true, VITE_CHAT_MARATHI_UI: "" }, true],
  ];
  for (const [env, expected] of table) assert.equal(marathiUiEnabled(env), expected, JSON.stringify(env));
});

test("pickTextLanguage: turn language, then UI language, then English (flag on and off)", () => {
  type Row = [unknown, "en" | "mr", boolean, "en" | "mr"];
  const rows: Row[] = [
    ["en", "mr", true, "en"],
    ["mr", "en", true, "mr"],
    ["mr", "mr", true, "mr"],
    ["hi", "mr", true, "mr"],
    ["hi", "en", true, "en"],
    ["unknown", "mr", true, "mr"],
    [undefined, "en", true, "en"],
    [{}, "mr", true, "mr"],
    // flag off: nothing is ever Marathi
    ["mr", "mr", false, "en"],
    ["mr", "en", false, "en"],
    ["en", "mr", false, "en"],
    ["hi", "mr", false, "en"],
    [undefined, "mr", false, "en"],
  ];
  for (const [turn, ui, flag, expected] of rows) assert.equal(pickTextLanguage(turn, ui, flag), expected, `${String(turn)} ${ui} ${flag}`);
  assert.equal(pickTextLanguage("mr", "xx" as never, true), "mr");
  assert.equal(pickTextLanguage("hi", "xx" as never, true), "en");
});

test("defaultLanguageFromNavigator: mr only when the flag is on", () => {
  const rows: Array<[unknown, boolean, string]> = [
    ["mr", true, "mr"], ["mr-IN", true, "mr"], ["MR-in", true, "mr"], ["en-US", true, "en"], ["hi-IN", true, "en"],
    ["mr-IN", false, "en"], [undefined, true, "en"], ["", true, "en"], ["mrx", true, "en"],
  ];
  for (const [nav, flag, expected] of rows) assert.equal(defaultLanguageFromNavigator(nav, flag), expected, `${String(nav)} ${flag}`);
});

test("fillSlots: same substitution as fillRetrySlot; a missing value is a visible fallback, never a crash", () => {
  assert.equal(fillSlots("Wait {n} seconds", { n: 5 }), "Wait 5 seconds");
  assert.equal(fillSlots("{n} and {n}", { n: 2 }), "2 and 2");
  assert.equal(fillSlots("No slot"), "No slot");
  assert.equal(fillSlots("Page {n}"), `Page ${SLOT_FALLBACK}`);
  assert.equal(fillSlots("Page {n}", {}), `Page ${SLOT_FALLBACK}`);
  assert.equal(fillSlots("Page {n}", { n: undefined as never }), `Page ${SLOT_FALLBACK}`);
  assert.equal(fillSlots("Page {n}", { n: Number.NaN }), `Page ${SLOT_FALLBACK}`);
  assert.equal(fillSlots("Page {n}", { n: Number.POSITIVE_INFINITY }), `Page ${SLOT_FALLBACK}`);
  assert.equal(fillSlots("Page {n}", { n: "<b>x</b>" }), "Page <b>x</b>"); // plain text; React escapes it
  assert.ok(SLOT_FALLBACK.length > 0 && !SLOT_FALLBACK.includes("{"));
  for (const row of Object.values(CHAT_ERROR_TEXTS)) {
    assert.equal(fillSlots(row.en, { n: 17 }), fillRetrySlot(row.en, 17));
    assert.equal(fillSlots(row.mr, { n: 17 }), fillRetrySlot(row.mr, 17));
  }
});

test("translate: Marathi only with the flag on", () => {
  assert.equal(translate("composer.send", "mr", true), mr["composer.send"]);
  assert.equal(translate("composer.send", "mr", false), en["composer.send"]);
  assert.equal(translate("composer.send", "en", true), en["composer.send"]);
  assert.equal(translate("sources.page", "mr", true, { n: 3 }), mr["sources.page"].replace("{n}", "3"));
  assert.equal(translate("sources.page", "en", true, { n: 3 }), "Page 3");
  assert.equal(translate("nope" as never, "en", true), "nope"); // an unknown key is visible, not a crash
});

test("pickErrorText: Marathi error texts only with the flag on", () => {
  const row = CHAT_ERROR_TEXTS.chat_busy;
  assert.equal(pickErrorText(row, "mr", true), row.mr);
  assert.equal(pickErrorText(row, "mr", false), row.en);
  assert.equal(pickErrorText(row, "en", true), row.en);
  assert.equal(pickErrorText(row, "hi" as never, true), row.en);
});

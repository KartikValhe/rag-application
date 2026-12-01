import test from "node:test";
import assert from "node:assert/strict";
import { formatLocation, type Translate } from "../sources/location.ts";
import { HEADING_SEPARATOR, locationOf } from "../sources/sourceModel.ts";
import { translate } from "../i18n/format.ts";
import { en } from "../i18n/en.ts";
import { mr } from "../i18n/mr.ts";
import { LABEL_KEYS } from "../i18n/labelKeys.ts";

// Step 6b-8: the location line of a source, as a table. The same function serves both languages through the label table.
const inEn: Translate = (key, params) => translate(key, "en", true, params);
const inMr: Translate = (key, params) => translate(key, "mr", true, params);
const flagOff: Translate = (key, params) => translate(key, "mr", false, params);

const line = (input: Record<string, unknown>, t: Translate): string => formatLocation(locationOf(input), t);

test("the location line, English", () => {
  const rows: Array<[string, Record<string, unknown>, string]> = [
    ["a page", { location_kind: "page", page_start: 3, page_end: 3 }, "Page 3"],
    ["a page, end missing", { location_kind: "page", page_start: 3, page_end: null }, "Page 3"],
    ["a page, only the end", { location_kind: "page", page_start: null, page_end: 4 }, "Page 4"],
    ["a page range", { location_kind: "page", page_start: 3, page_end: 5 }, "Pages 3 to 5"],
    ["a slide", { location_kind: "slide", page_start: 2, page_end: 2 }, "Slide 2"],
    ["a slide range", { location_kind: "slide", page_start: 2, page_end: 4 }, "Slides 2 to 4"],
    ["a section", { location_kind: "section", heading_path: "Components > Props" }, `Components${HEADING_SEPARATOR}Props`],
    ["a deep section", { location_kind: "section", heading_path: "A>B > C>D" }, ["A", "B", "C", "D"].join(HEADING_SEPARATOR)],
    ["a section with no path", { location_kind: "section", heading_path: "" }, "Section"],
    ["a page with no numbers", { location_kind: "page", page_start: null, page_end: null }, ""],
    ["an unknown kind", { location_kind: "chapter", page_start: 3, page_end: 3, heading_path: "A" }, ""],
    ["no kind", { page_start: 3 }, ""],
    ["a page number that is not a whole number", { location_kind: "page", page_start: 1.5 }, ""],
  ];
  for (const [name, input, expected] of rows) assert.equal(line(input, inEn), expected, name);
});

test("the location line, Marathi: the words are Marathi, the digits stay Western", () => {
  assert.equal(line({ location_kind: "page", page_start: 3, page_end: 3 }, inMr), "पान 3");
  assert.equal(line({ location_kind: "page", page_start: 3, page_end: 5 }, inMr), "पाने 3 ते 5");
  assert.equal(line({ location_kind: "slide", page_start: 2, page_end: 2 }, inMr), "स्लाइड 2");
  assert.equal(line({ location_kind: "slide", page_start: 2, page_end: 4 }, inMr), "स्लाइड 2 ते 4");
  assert.equal(line({ location_kind: "section", heading_path: "" }, inMr), "विभाग");
  for (const t of [inEn, inMr]) {
    const text = line({ location_kind: "page", page_start: 12, page_end: 34 }, t);
    assert.ok(!/[०-९]/.test(text), text);
    assert.ok(/12/.test(text) && /34/.test(text));
  }
});

test("with the Marathi flag off, every location word is English", () => {
  assert.equal(line({ location_kind: "page", page_start: 3, page_end: 5 }, flagOff), "Pages 3 to 5");
  assert.equal(line({ location_kind: "slide", page_start: 2, page_end: 2 }, flagOff), "Slide 2");
});

test("the section path is the author's text, not a label: it is the same in both languages", () => {
  const input = { location_kind: "section", heading_path: "Chapter 1 > Newton" };
  assert.equal(line(input, inEn), line(input, inMr));
});

test("the new labels exist in both languages with the same slots and Devanagari Marathi", () => {
  for (const key of ["sources.chip", "sources.pages", "sources.slides", "sources.rangeTo"] as const) {
    assert.ok(LABEL_KEYS.includes(key), key);
    assert.ok(en[key].length > 0 && mr[key].length > 0, key);
    assert.ok(/[ऀ-ॿ]/.test(mr[key]), `${key} must be Marathi`);
  }
  assert.equal(en["sources.chip"], "Source {n}");
  assert.ok(en["sources.pages"].includes("{n}") && mr["sources.pages"].includes("{n}"));
  assert.ok(!en["sources.rangeTo"].includes("{") && !mr["sources.rangeTo"].includes("{"));
});

test("a chip name is made of the label and the number only", () => {
  assert.equal(inEn("sources.chip", { n: 2 }), "Source 2");
  assert.equal(inMr("sources.chip", { n: 2 }), "स्रोत 2");
});

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { buildReviewTable, escapeCell } from "../print_chat_labels_lib.ts";
import { LABEL_KEYS, LABEL_WHERE } from "../../src/features/chat/i18n/labelKeys.ts";
import { en } from "../../src/features/chat/i18n/en.ts";
import { mr } from "../../src/features/chat/i18n/mr.ts";
import { CHAT_ERROR_TEXTS } from "../../src/features/chat/errors/chatErrorTexts.ts";

const frontendDir = path.resolve(import.meta.dirname ?? ".", "../..");

// Split a markdown row on pipes that are not escaped.
const cells = (row: string): string[] => row.replace(/^\| /, "").replace(/ \|$/, "").split(/(?<!\\) \| /);

test("escapeCell escapes the pipe and flattens line breaks", () => {
  assert.equal(escapeCell("a|b"), "a\\|b");
  assert.equal(escapeCell("a\nb\r\nc"), "a b c");
  assert.equal(escapeCell("plain"), "plain");
});

test("the table has a header and one row for every label key", () => {
  const lines = buildReviewTable().split("\n");
  assert.deepEqual(cells(lines[0]), ["Key", "English", "Marathi", "Where used"]);
  assert.match(lines[1], /^\|[\s:-]+\|[\s:-]+\|[\s:-]+\|[\s:-]+\|$/);
  for (const key of LABEL_KEYS) {
    const row = lines.find((l) => l.startsWith(`| ${key} |`));
    assert.ok(row, `row for ${key}`);
    assert.deepEqual(cells(row), [key, escapeCell(en[key]), escapeCell(mr[key]), escapeCell(LABEL_WHERE[key])]);
  }
});

test("the table also has one row for every code of chatErrorTexts", () => {
  const lines = buildReviewTable().split("\n");
  for (const [code, text] of Object.entries(CHAT_ERROR_TEXTS)) {
    const row = lines.find((l) => l.startsWith(`| chatError.${code} |`));
    assert.ok(row, `row for ${code}`);
    const c = cells(row);
    assert.equal(c[1], escapeCell(text.en));
    assert.equal(c[2], escapeCell(text.mr));
    assert.match(c[3], /chatErrorTexts/);
  }
  assert.equal(lines.length, 2 + LABEL_KEYS.length + Object.keys(CHAT_ERROR_TEXTS).length);
});

test("every row has exactly four cells (a pipe in a text cannot add a column)", () => {
  for (const line of buildReviewTable().split("\n")) {
    const unescaped = line.replace(/\\\|/g, "");
    assert.equal((unescaped.match(/\|/g) ?? []).length, 5, line);
  }
});

test("the script prints the table and nothing else", () => {
  const result = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "--experimental-strip-types", "scripts/print_chat_labels.ts"], { cwd: frontendDir, encoding: "utf-8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, `${buildReviewTable()}\n`);
});

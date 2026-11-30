import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Source guard for features/chat (same idea as student_isolation_source.test.ts in features/documents).
// It reads every non-test source file of the chat feature and rejects the patterns that would
// render untrusted text as HTML, log it, store it in the browser, or show staff-only fields.
//
// Browser storage is the one deliberate exception (step 6b-4): exactly one file may touch it, for exactly one key
// (the UI language code). Rules marked "storage" are skipped for that file, and scanStorageFile checks it instead.
// sessionStorage stays banned everywhere.

export const STORAGE_FILE = "i18n/languagePreference.ts";
export const STORAGE_KEY_VALUE = "chat_ui_language";

const currentDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const chatDir = path.resolve(currentDir, "..");

const RULES: Array<{ name: string; re: RegExp; storage?: boolean }> = [
  { name: "dangerouslySetInnerHTML", re: /dangerouslySetInnerHTML/ },
  { name: "innerHTML", re: /innerHTML/ },
  { name: "insertAdjacentHTML", re: /insertAdjacentHTML/ },
  { name: "outerHTML", re: /outerHTML/ },
  { name: "document.write", re: /document\s*\.\s*write/ },
  { name: "console", re: /\bconsole\b/ },
  { name: "localStorage", re: /\blocalStorage\b/, storage: true },
  { name: "sessionStorage", re: /\bsessionStorage\b/ },
  { name: "storage_method", re: /\.\s*(getItem|setItem|removeItem|clear|key)\s*\(/, storage: true },
  { name: "provider", re: /\bprovider\b/ },
  { name: "model_key", re: /\bmodel_key\b|\bmodelKey\b/ },
  { name: "document_id", re: /\bdocument_id\b|\bdocumentId\b/ },
  { name: "file_name", re: /\bfile_name\b|\bfileName\b/ },
];

// The one file that may touch storage: the key constant has one fixed value, and every storage call uses that constant.
function scanStorageFile(text: string): string[] {
  const found: string[] = [];
  const keyDefs = [...text.matchAll(/\bLANGUAGE_STORAGE_KEY\s*=\s*(["'`])([^"'`]*)/g)];
  if (keyDefs.length !== 1 || keyDefs[0][2] !== STORAGE_KEY_VALUE) found.push("storage_key");
  for (const call of text.matchAll(/\.\s*(getItem|setItem|removeItem|clear|key)\s*\(\s*([^,)]*)/g)) {
    const method = call[1];
    const arg = call[2].trim();
    if (method !== "getItem" && method !== "setItem") found.push("storage_key");
    else if (arg !== "LANGUAGE_STORAGE_KEY") found.push("storage_key");
  }
  return found;
}

// The answer parser (step 6b-5a) is pure: no React, no DOM, no network, no code from strings. These rules apply to every
// file under markdown/ on top of the rules above.
export const MARKDOWN_DIR = "markdown/";
const MARKDOWN_RULES: Array<{ name: string; re: RegExp }> = [
  { name: "eval", re: /\beval\s*\(/ },
  { name: "new_function", re: /\bnew\s+Function\b|\bFunction\s*\(/ },
  { name: "dynamic_import", re: /\bimport\s*\(/ },
  { name: "fetch", re: /\bfetch\b/ },
  { name: "network_api", re: /XMLHttpRequest|WebSocket|sendBeacon|EventSource|\bimportScripts\b/ },
  { name: "react", re: /(from|import)\s*["']react|require\s*\(\s*["']react|\bJSX\b/ },
  { name: "dom", re: /\b(document|window|navigator|location|globalThis)\s*\./ },
  { name: "html_string", re: /createElement|DOMParser|\.parseFromString|\.setAttribute|\.srcdoc/ },
];

export function scanSource(text: string, relFile = ""): string[] {
  const isStorageFile = relFile === STORAGE_FILE;
  const found = RULES.filter((r) => !(isStorageFile && r.storage) && r.re.test(text)).map((r) => r.name);
  if (isStorageFile) found.push(...scanStorageFile(text));
  if (relFile.startsWith(MARKDOWN_DIR)) found.push(...MARKDOWN_RULES.filter((r) => r.re.test(text)).map((r) => r.name));
  return [...new Set(found)];
}

function chatSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      out.push(...chatSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const relFiles = (): string[] => chatSourceFiles(chatDir).map((f) => path.relative(chatDir, f).replace(/\\/g, "/"));

test("the scanner catches every forbidden pattern (it is not vacuous)", () => {
  const samples: Array<[string, string]> = [
    ["dangerouslySetInnerHTML", "<div dangerouslySetInnerHTML={{__html: x}} />"],
    ["innerHTML", "el.innerHTML = x"],
    ["insertAdjacentHTML", "el.insertAdjacentHTML('beforeend', x)"],
    ["outerHTML", "el.outerHTML = x"],
    ["document.write", "document.write(x)"],
    ["console", "console.log(x)"],
    ["localStorage", "localStorage.setItem('q', x)"],
    ["sessionStorage", "sessionStorage.getItem('q')"],
    ["storage_method", "store.getItem('q')"],
    ["provider", "const provider = 1"],
    ["model_key", "x.model_key"],
    ["document_id", "c.document_id"],
    ["file_name", "c.file_name"],
  ];
  for (const [rule, code] of samples) assert.ok(scanSource(code).includes(rule), rule);
  assert.deepEqual(scanSource("const ok = document_title + providers_list_is_not_matched"), []);
});

test("markdown/ self-test: the pure-parser rules catch every banned pattern, and only inside markdown/", () => {
  const samples: Array<[string, string]> = [
    ["eval", "eval(code)"],
    ["new_function", "const f = new Function('return 1')"],
    ["new_function", "Function('return 1')()"],
    ["dynamic_import", "const m = await import('./x.ts')"],
    ["fetch", "await fetch(url)"],
    ["network_api", "new XMLHttpRequest()"],
    ["network_api", "navigator.sendBeacon(u)"],
    ["react", "import React from 'react'"],
    ["dom", "document.body"],
    ["dom", "window.location"],
    ["html_string", "document.createElement('a')"],
    ["innerHTML", "el.innerHTML = x"],
    ["console", "console.log(x)"],
    ["localStorage", "localStorage.getItem('a')"],
  ];
  for (const [rule, code] of samples) {
    assert.ok(scanSource(code, `${MARKDOWN_DIR}parse.ts`).includes(rule), rule);
    if (!["innerHTML", "console", "localStorage", "document_write"].includes(rule) && !(rule === "html_string")) {
      assert.ok(!scanSource(code, "stream/streamClient.ts").includes(rule), `${rule} must not be banned outside markdown/`);
    }
  }
  assert.deepEqual(scanSource("const text = a.slice(0, 3); // fetched later, evaluation, imports, windows", `${MARKDOWN_DIR}parse.ts`), []);
});

test("storage self-test: no other chat file may use storage, in any form", () => {
  const samples = [
    "localStorage.setItem('chat_ui_language', 'mr')",
    "window.localStorage.getItem('q')",
    "sessionStorage.getItem('chat_ui_language')",
    "storage.setItem('chat_ui_language', 'mr')",
    "const v = store.getItem(LANGUAGE_STORAGE_KEY)",
    "store.removeItem(k)",
  ];
  for (const code of samples) {
    assert.notDeepEqual(scanSource(code, "stream/streamClient.ts"), [], code);
    assert.notDeepEqual(scanSource(code, "i18n/languageStore.ts"), [], code);
  }
});

test("storage self-test: the one file may use storage for the one key only", () => {
  const good = [
    'export const LANGUAGE_STORAGE_KEY = "chat_ui_language";',
    "const raw = storage.getItem(LANGUAGE_STORAGE_KEY);",
    "storage.setItem(LANGUAGE_STORAGE_KEY, language);",
    "return globalThis.localStorage;",
  ].join("\n");
  assert.deepEqual(scanSource(good, STORAGE_FILE), []);
  const bad: Array<[string, string]> = [
    ["another key by literal", `${good}\nstorage.getItem("app_theme");`],
    ["another key by a variable", `${good}\nstorage.setItem(otherKey, "x");`],
    ["another key in a template", `${good}\nstorage.getItem(\`tenant_slug\`);`],
    ["removeItem", `${good}\nstorage.removeItem(LANGUAGE_STORAGE_KEY);`],
    ["clear", `${good}\nstorage.clear();`],
    ["key()", `${good}\nstorage.key(0);`],
    ["the key constant changed", good.replace("chat_ui_language", "app_theme")],
    ["a second key constant", `${good}\nconst LANGUAGE_STORAGE_KEY = "chat_ui_language";`],
    ["sessionStorage", `${good}\nsessionStorage.getItem(LANGUAGE_STORAGE_KEY);`],
    ["a forbidden pattern in the same file", `${good}\nel.innerHTML = x;`],
    ["console in the same file", `${good}\nconsole.log(x);`],
  ];
  for (const [name, code] of bad) assert.notDeepEqual(scanSource(code, STORAGE_FILE), [], name);
});

test("features/chat has source files and none uses a forbidden pattern", () => {
  const files = relFiles();
  for (const expected of ["sse/parseSse.ts", "api/chatSchemas.ts", "turn/reducer.ts", "turn/types.ts", STORAGE_FILE, "markdown/ast.ts", "markdown/parse.ts", "markdown/plainText.ts"]) {
    assert.ok(files.includes(expected), `${expected} must exist`);
  }
  for (const file of files) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.deepEqual(scanSource(content, file), [], `${file} uses a forbidden pattern`);
  }
});

test("every file under markdown/ is scanned with the pure-parser rules and passes", () => {
  const files = relFiles().filter((f) => f.startsWith(MARKDOWN_DIR));
  assert.ok(files.length >= 5, "the parser files must be found");
  assert.deepEqual(files.filter((f) => !f.endsWith(".ts")), [], "markdown/ holds plain .ts files only (no JSX)");
  for (const file of files) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.deepEqual(scanSource(content, file), [], `${file} breaks a pure-parser rule`);
    assert.deepEqual(importSpecifiers(content).filter((spec) => !spec.startsWith("./")), [], `${file} imports something other than a sibling file`);
  }
});

// Every module a file imports or re-exports: "import x from 'a'", "import 'a'", "export * from 'a'", "import type {...} from 'a'".
export function importSpecifiers(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\bimport\b[^;"']*["']([^"']+)["']/g)) out.push(m[1]);
  for (const m of text.matchAll(/\bexport\b[^;"']*\bfrom\s*["']([^"']+)["']/g)) out.push(m[1]);
  return out;
}

test("markdown/ self-test: only sibling imports are allowed, in every import form", () => {
  assert.deepEqual(importSpecifiers('import { a } from "./a.ts";\nimport type { B } from "./b.ts";\nexport type { C } from "./c.ts";'), ["./a.ts", "./b.ts", "./c.ts"]);
  assert.deepEqual(importSpecifiers('import "react";'), ["react"]);
  assert.deepEqual(importSpecifiers("import x from 'node:fs';"), ["node:fs"]);
  assert.deepEqual(importSpecifiers('import {\n  a,\n  b,\n} from "../api/chatSchemas.ts";'), ["../api/chatSchemas.ts"]);
  assert.deepEqual(importSpecifiers('export * from "zod";'), ["zod"]);
  assert.deepEqual(importSpecifiers("const important = 1; // not an import"), []);
});

// Source files and test data must not hold invisible characters: a raw bidi override or zero-width character in a
// file can hide what the code does. Tests write such characters with escapes.
const INVISIBLE_RANGES: Array<[number, number]> = [[0, 8], [11, 12], [14, 31], [127, 159], [0x200b, 0x200f], [0x2028, 0x2029], [0x202a, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff]];
export function invisibleCharAt(text: string): number {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (INVISIBLE_RANGES.some(([a, b]) => c >= a && c <= b)) return i;
  }
  return -1;
}

test("invisible characters self-test: control, zero-width and bidi characters are found, plain text and Devanagari are not", () => {
  for (const code of [0, 7, 0x7f, 0x85, 0x200b, 0x200d, 0x200f, 0x2028, 0x202e, 0x2066, 0xfeff]) assert.equal(invisibleCharAt(`ab${String.fromCharCode(code)}cd`), 2, code.toString(16));
  assert.equal(invisibleCharAt("plain text\n\t and क्ष Devanagari"), -1);
});

test("markdown/ sources and the markdown test files hold no raw invisible characters", () => {
  const files = relFiles().filter((f) => f.startsWith(MARKDOWN_DIR)).map((f) => path.join(chatDir, f));
  const testsDir = path.join(chatDir, "__tests__");
  for (const dir of [testsDir, path.join(testsDir, "fixtures")]) {
    for (const entry of fs.readdirSync(dir)) {
      if (/^markdown.*\.ts$/.test(entry) || (dir.endsWith("fixtures") && entry.endsWith(".ts"))) files.push(path.join(dir, entry));
    }
  }
  assert.ok(files.length >= 12, "the files must be found");
  for (const file of files) {
    const at = invisibleCharAt(fs.readFileSync(file, "utf-8"));
    assert.equal(at, -1, `${path.relative(chatDir, file)} holds a raw invisible character (write it as an escape)`);
  }
});

test("only i18n/languagePreference.ts mentions browser storage", () => {
  const users = relFiles().filter((f) => /\blocalStorage\b|\bsessionStorage\b/.test(fs.readFileSync(path.join(chatDir, f), "utf-8")));
  assert.deepEqual(users, [STORAGE_FILE]);
});

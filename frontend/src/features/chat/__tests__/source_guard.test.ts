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

export function scanSource(text: string, relFile = ""): string[] {
  const isStorageFile = relFile === STORAGE_FILE;
  const found = RULES.filter((r) => !(isStorageFile && r.storage) && r.re.test(text)).map((r) => r.name);
  if (isStorageFile) found.push(...scanStorageFile(text));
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
  for (const expected of ["sse/parseSse.ts", "api/chatSchemas.ts", "turn/reducer.ts", "turn/types.ts", STORAGE_FILE]) {
    assert.ok(files.includes(expected), `${expected} must exist`);
  }
  for (const file of files) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.deepEqual(scanSource(content, file), [], `${file} uses a forbidden pattern`);
  }
});

test("only i18n/languagePreference.ts mentions browser storage", () => {
  const users = relFiles().filter((f) => /\blocalStorage\b|\bsessionStorage\b/.test(fs.readFileSync(path.join(chatDir, f), "utf-8")));
  assert.deepEqual(users, [STORAGE_FILE]);
});

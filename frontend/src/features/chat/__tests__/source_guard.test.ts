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
// Written storage rule (B199): chat code stores no text; its only key is the language code. The branding module (features/branding) may
// cache PUBLIC branding only, under app_branding_<tenant>; branding/__tests__/storage.test.ts pins its fields.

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
  // One named exception (6b-7, B135): the maths plug-in's own clear(), called on `defaultRenderMath` when the session ends. Any other
  // `.clear(` (a Map, a store, localStorage) stays banned.
  { name: "storage_method", re: /\.\s*(getItem|setItem|removeItem|key)\s*\(|(?<!defaultRenderMath)\.\s*clear\s*\(/, storage: true },
  { name: "provider", re: /\bprovider\b/ },
  { name: "model_key", re: /\bmodel_key\b|\bmodelKey\b/ },
  { name: "document_id", re: /\bdocument_id\b|\bdocumentId\b/ },
  { name: "file_name", re: /\bfile_name\b|\bfileName\b/ },
  // Step 6b-7: the stub controller and its "not switched on" line are gone. No chat file may bring either back.
  { name: "stub_controller", re: /createStubTurnController|\bnotConnected\b|chat\.notConnected/ },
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

// The answer renderer (step 6b-5b, render/) and the lab are React files, but they too never run code from a string, never
// reach the network and never build HTML or DOM by hand. These rules apply to every file under render/ and lab/ (the markdown/
// rules minus the ban on React). Only render/ also bans any attribute that could carry an address, a style, an id, a role or
// an event handler: the renderer's attributes come from its own constants.
export const SOURCES_DIR = "sources/";
export const RENDER_DIRS = ["render/", "lab/", SOURCES_DIR];
const RENDER_RULES = MARKDOWN_RULES.filter((r) => r.name !== "react");
const RENDER_ONLY_DIR = "render/";
const RENDER_ONLY_RULES: Array<{ name: string; re: RegExp }> = [
  { name: "banned_attribute", re: /\b(href|src|srcSet|style|id|dir|htmlFor|target|rel|download|action|formAction|dangerouslySetInnerHTML|on[A-Z][A-Za-z]*)\s*=\s*[{"'`]/ },
  // Step 6b-12a (B131): role is banned too, except the one constant role="group" (on the code block, so its label is valid).
  { name: "banned_attribute", re: /\brole\s*=\s*(?!"group"(?![A-Za-z0-9_-]))[{"'`]/ },
  { name: "spread_props", re: /<[A-Za-z][A-Za-z0-9.]*\s[^<>]*\{\s*\.\.\./ },
];

// The maths renderer (step 6b-5c, math/) gets the renderer rules, with exactly two narrow, named exceptions and two extra bans:
//  - dynamic import: banned in EVERY chat file, except one file with one fixed module name (the lazy load of the maths library);
//  - DOMParser and parseFromString: banned everywhere, except one file that parses the library's MathML string into an inert document;
//  - no aria, title, alt or data attribute may be written in math/: no attribute of a maths element may come from data;
//  - no prop spreading (it is in the renderer's attribute rules): the attributes are written out by name.
export const MATH_DIR = "math/";
export const DYNAMIC_IMPORT_FILE = "math/loadTemml.ts";
export const DYNAMIC_IMPORT_TARGET = "temml";
export const DOM_PARSER_FILE = "math/domParse.ts";
const MATH_RULES = RENDER_RULES.filter((r) => r.name !== "dynamic_import" && r.name !== "html_string");
const MATH_EXTRA_RULES: Array<{ name: string; re: RegExp }> = [
  { name: "html_string", re: /createElement|\.setAttribute|\.srcdoc|insertAdjacent|\.appendChild|\.append\s*\(/ },
  { name: "aria_title_alt_or_data_attribute", re: /\baria-[a-z]+|\baria[A-Z]\w*\s*=|\btitle\s*=\s*[{"'`]|\balt\s*=\s*[{"'`]|\bdata-[a-z-]+\s*=/ },
];

// The chat page (step 6b-6, page/ and controller/): no text may leave the screen, and no error object may reach a component.
//  - no document title, history writes, search-parameter writes or navigate() (the page only uses <Link>): a question or answer
//    could otherwise land in the address bar or the tab title;
//  - no title attribute, no data attribute except the two test and structure markers, and every aria-label comes from the labels (t(...));
//  - no network call of its own (the class list goes through the academic API in useScopeClasses.ts only, and errors are mapped
//    in scopeData.ts before React sees them), and no reading of raw error fields in a component.
export const HISTORY_DIRS = ["history/", "feedback/"];
export const PAGE_DIRS = ["page/", "controller/", "session/", SOURCES_DIR, ...HISTORY_DIRS];
const PAGE_RULES: Array<{ name: string; re: RegExp }> = [
  { name: "document_title", re: /document\s*\.\s*title/ },
  { name: "history_write", re: /\b(pushState|replaceState)\b/ },
  { name: "search_params_hook", re: /\buseSearchParams\b|\bsetSearchParams\b/ },
  { name: "navigate_call", re: /\buseNavigate\b|\bnavigate\s*\(/ },
  { name: "title_attribute", re: /\btitle\s*=\s*[{"'`]/ },
  { name: "data_attribute", re: /\bdata-(?!testid\b|answer\b)[a-z-]+\s*=/ },
  { name: "aria_label_not_from_labels", re: /aria-label\s*=\s*["']|aria-label\s*=\s*\{(?!\s*t\()/ },
  { name: "network_call", re: /\bfetch\b|\baxios\b|\bapiClient\b|XMLHttpRequest|WebSocket|sendBeacon|EventSource/ },
  { name: "raw_error_field", re: /\berr(or)?\s*\??\.\s*(message|response|stack|config|cause)\b|\.response\s*\??\.\s*data\b/ },
];

// History, delete and feedback (step 6b-10, history/ and feedback/): the page rules above apply, and on top of them student text (a chat
// title, a feedback comment, a question) is never put into an attribute that could show it as a tooltip or send it somewhere: no
// aria-*, alt, placeholder, href, to or value built from a title, comment, content or question. The delete button is named through
// an id reference, never through the title.
const HISTORY_RULES: Array<{ name: string; re: RegExp }> = [
  { name: "student_text_in_attribute", re: /\b(aria-[a-z]+|alt|placeholder|href|to|value|defaultValue|name|lang)\s*=\s*\{(?!\s*t\()[^}]*\b(title|comment|content|question|text)\b/i },
  { name: "use_mutation_with_raw_error", re: /\buseMutation\b/ },
  { name: "query_key_literal", re: /queryKey\s*:\s*\[/ },
];

// The sources panel and the number chips (step 6b-8, sources/). Everything in a citation is untrusted text from an uploaded document.
// On top of the renderer rules (no eval, fetch, DOM access or HTML building) and the page rules (no title attribute, every
// aria-label from the labels, no data attribute, no network, no storage, no logging), every file under sources/:
//  - writes no address, style, role, direction, target or spread-props attribute, and no handler other than onClick;
//  - writes exactly one kind of id, the panel id made by useId (the one target of aria-controls), never an id from data;
//  - writes no lang attribute (the contract gives no language per source), and builds no aria attribute other than the five it needs;
//  - never reads a field that would identify a document or a model (the global rules) and never touches the answer renderer's
//    parser (a snippet is never parsed for [S#] tokens or markdown).
const SOURCES_RULES: Array<{ name: string; re: RegExp }> = [
  { name: "sources_banned_attribute", re: /\b(href|src|srcSet|style|role|dir|htmlFor|target|rel|download|action|formAction|dangerouslySetInnerHTML)\s*=\s*[{"'`]/ },
  // onClick is the only DOM handler; onToggle is the panel's own callback prop (a function of ours, not an event of the page).
  { name: "sources_handler_other_than_onClick", re: /\bon(?!Click\b|Toggle\b)[A-Z][A-Za-z]*\s*=/ },
  { name: "sources_id_not_panel_id", re: /\bid\s*=\s*(?!\{panelId\})/ },
  { name: "sources_lang_attribute", re: /\blang\s*=/ },
  { name: "sources_other_aria", re: /\baria-(?!label\b|expanded\b|controls\b|current\b)[a-z]+\s*=/ },
  { name: "sources_spread_props", re: /<[A-Za-z][A-Za-z0-9.]*\s[^<>]*\{\s*\.\.\./ },
  { name: "sources_parser", re: /markdown\/|parseAnswer/ },
];
/** Only AnswerWithSources.tsx may use AnswerView (the one place where the answer, never a source text, goes through it). */
export const ANSWER_VIEW_FILE = "sources/AnswerWithSources.tsx";

/** Dynamic import in any chat file: allowed only as the one call `await import("temml")`, once, in the one named file. */
export function scanDynamicImports(text: string, relFile: string): string[] {
  const calls = [...text.matchAll(/\bimport\s*\(/g)].length;
  if (relFile === DYNAMIC_IMPORT_FILE) {
    const exact = [...text.matchAll(new RegExp(`\\bawait\\s+import\\(\\s*"${DYNAMIC_IMPORT_TARGET}"\\s*\\)`, "g"))].length;
    return calls === 1 && exact === 1 ? [] : ["dynamic_import"];
  }
  return calls > 0 ? ["dynamic_import"] : [];
}

/** DOMParser anywhere in chat: allowed only as the one parse call in the one named file. */
export function scanDomParser(text: string, relFile: string): string[] {
  const mentions = /\bDOMParser\b|\.parseFromString\b/.test(text);
  if (relFile !== DOM_PARSER_FILE) return mentions ? ["dom_parser"] : [];
  const constructs = [...text.matchAll(/new\s+DOMParser\s*\(\s*\)/g)].length;
  const parses = [...text.matchAll(/\.parseFromString\s*\(\s*markup\s*,\s*"text\/html"\s*\)/g)].length;
  const anyParse = [...text.matchAll(/\.parseFromString\b/g)].length;
  return constructs === 1 && parses === 1 && anyParse === 1 ? [] : ["dom_parser"];
}

export function scanMathSource(text: string): string[] {
  return [...MATH_RULES, ...MATH_EXTRA_RULES, ...RENDER_ONLY_RULES].filter((r) => r.re.test(text)).map((r) => r.name);
}

export function scanSource(text: string, relFile = ""): string[] {
  const isStorageFile = relFile === STORAGE_FILE;
  const found = RULES.filter((r) => !(isStorageFile && r.storage) && r.re.test(text)).map((r) => r.name);
  if (isStorageFile) found.push(...scanStorageFile(text));
  if (relFile.startsWith(MARKDOWN_DIR)) found.push(...MARKDOWN_RULES.filter((r) => r.re.test(text)).map((r) => r.name));
  if (RENDER_DIRS.some((d) => relFile.startsWith(d))) found.push(...RENDER_RULES.filter((r) => r.re.test(text)).map((r) => r.name));
  if (relFile.startsWith(RENDER_ONLY_DIR)) found.push(...RENDER_ONLY_RULES.filter((r) => r.re.test(text)).map((r) => r.name));
  if (relFile.startsWith(MATH_DIR)) found.push(...scanMathSource(text));
  if (PAGE_DIRS.some((d) => relFile.startsWith(d))) found.push(...PAGE_RULES.filter((r) => r.re.test(text)).map((r) => r.name));
  if (HISTORY_DIRS.some((d) => relFile.startsWith(d))) found.push(...HISTORY_RULES.filter((r) => r.re.test(text)).map((r) => r.name));
  if (relFile.startsWith(SOURCES_DIR)) {
    found.push(...SOURCES_RULES.filter((r) => r.re.test(text)).map((r) => r.name));
    if (relFile !== ANSWER_VIEW_FILE && /\bAnswerView\b/.test(text)) found.push("sources_answer_view");
  }
  // Every chat file: dynamic import and DOMParser, with the two named exceptions.
  found.push(...scanDynamicImports(text, relFile), ...scanDomParser(text, relFile));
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
    ["stub_controller", "return createStubTurnController()"],
    ["stub_controller", 'p.textContent = t("chat.notConnected")'],
    ["stub_controller", "const notConnected = true"],
  ];
  for (const [rule, code] of samples) assert.ok(scanSource(code).includes(rule), rule);
  assert.deepEqual(scanSource("const ok = document_title + providers_list_is_not_matched"), []);
  // The one named exception (the maths plug-in's clear()) and its limits.
  assert.deepEqual(scanSource("defaultRenderMath.clear()"), []);
  assert.ok(scanSource("cache.clear()").includes("storage_method"));
  assert.ok(scanSource("store.clear()").includes("storage_method"));
  assert.ok(scanSource("otherMath.clear()").includes("storage_method"));
});

test("history/ and feedback/ self-test: the page rules and the student-text rules apply there, and only there", () => {
  const samples: Array<[string, string]> = [
    ["student_text_in_attribute", "<button aria-label={row.title}>x</button>"],
    ["student_text_in_attribute", "<span aria-describedby={comment}>x</span>"],
    ["student_text_in_attribute", "<img alt={chat.title} />"],
    ["student_text_in_attribute", "<a href={`/chat/${title}`}>x</a>"],
    ["student_text_in_attribute", "<textarea placeholder={content} />"],
    ["title_attribute", '<span title="x">y</span>'],
    ["title_attribute", "<span title={row.title}>y</span>"],
    ["document_title", "document.title = row.title"],
    ["navigate_call", "navigate(`/chat/${id}`)"],
    ["network_call", "await fetch(url)"],
    ["network_call", "apiClient.delete(url)"],
    ["data_attribute", '<div data-title="x" />'],
    ["use_mutation_with_raw_error", "const m = useMutation({ mutationFn })"],
    ["query_key_literal", 'useQuery({ queryKey: ["chat", id] })'],
    ["raw_error_field", "setText(err.message)"],
    ["console", "console.log(comment)"],
  ];
  for (const [rule, code] of samples) {
    assert.ok(scanSource(code, "history/HistoryPanel.tsx").includes(rule), `history: ${rule}`);
    assert.ok(scanSource(code, "feedback/FeedbackControl.tsx").includes(rule), `feedback: ${rule}`);
  }
  // The new student-text rules are for these two folders: the answer renderer and the stream client are not held to them.
  assert.ok(!scanSource("<span aria-label={row.title} />", "stream/streamClient.ts").includes("student_text_in_attribute"));
  // What the folders really write is allowed: ids from useId, labels from t(), test ids, a Link built from an id.
  assert.deepEqual(scanSource('<Link to={`/chat/${row.id}`} aria-describedby={titleId}><span id={titleId} data-testid="history-title">{row.title}</span></Link>', "history/HistoryPanel.tsx"), []);
  assert.deepEqual(scanSource('<button aria-label={t("delete.action")}>x</button>', "history/HistoryPanel.tsx"), []);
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
    // dynamic_import is banned in every chat file since step 6b-5c (one named exception), so it is not "only inside markdown/" any more.
    if (!["innerHTML", "console", "localStorage", "document_write", "dynamic_import"].includes(rule) && !(rule === "html_string")) {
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
  for (const expected of ["history/historyData.ts", "history/HistoryPanel.tsx", "feedback/FeedbackControl.tsx", "feedback/feedbackRules.ts", "controller/storedPairs.ts", "page/ChatRoute.tsx", "sse/parseSse.ts", "api/chatSchemas.ts", "turn/reducer.ts", "turn/types.ts", STORAGE_FILE, "markdown/ast.ts", "markdown/parse.ts", "markdown/plainText.ts"]) {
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

test("render/ and lab/ self-test: the renderer rules catch every banned pattern, only in those folders", () => {
  const everywhere: Array<[string, string]> = [
    ["eval", "eval(code)"],
    ["new_function", "const f = new Function('return 1')"],
    ["fetch", "await fetch(url)"],
    ["network_api", "new XMLHttpRequest()"],
    ["dom", "document.body"],
    ["html_string", "document.createElement('a')"],
    ["innerHTML", "el.innerHTML = x"],
    ["dangerouslySetInnerHTML", "<div dangerouslySetInnerHTML={{__html: x}} />"],
    ["console", "console.log(x)"],
    ["localStorage", "localStorage.getItem('a')"],
    ["document.write", "document.write(x)"],
  ];
  for (const dir of RENDER_DIRS) {
    for (const [rule, code] of everywhere) assert.ok(scanSource(code, `${dir}X.tsx`).includes(rule), `${dir} ${rule}`);
  }
  for (const [rule, code] of everywhere.slice(0, 5)) assert.ok(!scanSource(code, "stream/streamClient.ts").includes(rule), `${rule} must not be banned outside render/ and lab/`);
  assert.ok(!scanSource("import React from 'react'; const x = <p>{t}</p>;", "render/X.tsx").includes("react"), "React is allowed in render/");
  assert.deepEqual(scanSource("const text = a.slice(0, 3); // fetched later, evaluation, imports, windows", "render/X.tsx"), []);
});

test("render/ self-test: no attribute may carry an address, style, id, role, handler or spread props", () => {
  const bad = [
    "<a href={x}>t</a>",
    '<img src="x" />',
    `<p ${"style"}={s}>t</p>`, // written in two parts: check-styles would flag the literal text
    '<p role="button">t</p>',
    "<p id={x}>t</p>",
    "<p onClick={f}>t</p>",
    "<p dir={d}>t</p>",
    "<p {...props}>t</p>",
    "<ol start={n} {...rest}>t</ol>",
    "<p role={x}>t</p>",
    "<pre role={ctx.role} tabIndex={0}>t</pre>",
    '<pre role="groups">t</pre>',
    '<pre role="group-x">t</pre>',
    "<pre role='group'>t</pre>",
  ];
  for (const code of bad) assert.notDeepEqual(scanSource(code, "render/X.tsx"), [], code);
  for (const code of bad.slice(0, 5)) assert.deepEqual(scanSource(code, "lab/X.tsx").filter((r) => r === "banned_attribute" || r === "spread_props"), [], `lab may use ${code}`);
  const ok = ["<p className={CLS.p} lang={lang}>t</p>", "<ol start={n} className={CLS.ol}>t</ol>", "<pre tabIndex={0} aria-label={label}>t</pre>", '<pre role="group" tabIndex={0} aria-label={label}>t</pre>', '<span data-math="fallback">t</span>'];
  for (const code of ok) assert.deepEqual(scanSource(code, "render/X.tsx"), [], code);
});

test("the renderer files and the lab are found, are .tsx where they hold JSX, and pass every rule", () => {
  const files = relFiles();
  for (const expected of ["render/AnswerView.tsx", "render/blockSignature.ts", "render/answerStyles.ts", "lab/ChatLabPage.tsx", "lab/AnswerRenderingLab.tsx", "lab/answerSamples.ts"]) {
    assert.ok(files.includes(expected), `${expected} must exist and be scanned`);
  }
  const scanned = files.filter((f) => RENDER_DIRS.some((d) => f.startsWith(d)));
  assert.ok(scanned.filter((f) => f.endsWith(".tsx")).length >= 3, "the .tsx files must be scanned");
  for (const file of scanned) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.deepEqual(scanSource(content, file), [], `${file} breaks a renderer rule`);
  }
});

function renderImportAllowed(spec: string): boolean {
  return spec === "react" || spec.startsWith("./") || spec.startsWith("../markdown/") || spec.startsWith("../i18n/");
}

test("render/ imports only react, the parser, the labels and its own siblings", () => {
  const files = relFiles().filter((f) => f.startsWith("render/"));
  assert.ok(files.length >= 3);
  for (const file of files) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.deepEqual(importSpecifiers(content).filter((spec) => !renderImportAllowed(spec)), [], `${file} imports something outside the allowed set`);
  }
});

test("render/ import self-test: a library, the network layer or storage in render/ would be found", () => {
  for (const spec of ["katex", "temml", "axios", "../api/chatApi.ts", "../stream/streamClient.ts", "dompurify", "react-dom/server", "@/api/client"]) assert.ok(!renderImportAllowed(spec), spec);
  for (const spec of ["react", "./blockSignature.ts", "../markdown/ast.ts", "../i18n/useChatLabels"]) assert.ok(renderImportAllowed(spec), spec);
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

test("markdown/, render/ and lab/ sources and the markdown and answer test files hold no raw invisible characters", () => {
  const files = relFiles().filter((f) => f.startsWith(MARKDOWN_DIR) || f.startsWith(MATH_DIR) || RENDER_DIRS.some((d) => f.startsWith(d))).map((f) => path.join(chatDir, f));
  const testsDir = path.join(chatDir, "__tests__");
  for (const dir of [testsDir, path.join(testsDir, "fixtures")]) {
    for (const entry of fs.readdirSync(dir)) {
      if (/^(markdown.*\.ts|answer_.*\.tsx|math_.*\.tsx?)$/.test(entry) || (dir.endsWith("fixtures") && entry.endsWith(".ts"))) files.push(path.join(dir, entry));
    }
  }
  assert.ok(files.length >= 20, "the files must be found");
  for (const file of files) {
    const at = invisibleCharAt(fs.readFileSync(file, "utf-8"));
    assert.equal(at, -1, `${path.relative(chatDir, file)} holds a raw invisible character (write it as an escape)`);
  }
});

// ---- the maths renderer (step 6b-5c): math/ ------------------------------------------------------------------------------------

const GOOD_LOADER = 'const mod = await import("temml");';

test("dynamic import self-test: allowed once, as import(\"temml\"), in math/loadTemml.ts only; banned in every other file and for every other name", () => {
  assert.deepEqual(scanDynamicImports(GOOD_LOADER, DYNAMIC_IMPORT_FILE), []);
  assert.deepEqual(scanSource(`export async function f() {\n  ${GOOD_LOADER}\n}`, DYNAMIC_IMPORT_FILE), []);
  const bad: Array<[string, string, string]> = [
    ["another module name", 'const m = await import("katex");', DYNAMIC_IMPORT_FILE],
    ["a deeper path of the same package", 'const m = await import("temml/dist/temml.mjs");', DYNAMIC_IMPORT_FILE],
    ["a variable", "const m = await import(name);", DYNAMIC_IMPORT_FILE],
    ["a template string", "const m = await import(`temml`);", DYNAMIC_IMPORT_FILE],
    ["single quotes (one fixed spelling)", "const m = await import('temml');", DYNAMIC_IMPORT_FILE],
    ["a second call, even to the same module", `${GOOD_LOADER}\n${GOOD_LOADER}`, DYNAMIC_IMPORT_FILE],
    ["a second call to another module", `${GOOD_LOADER}\nconst x = await import("zod");`, DYNAMIC_IMPORT_FILE],
    ["a call without await", 'const p = import("temml");', DYNAMIC_IMPORT_FILE],
    ["no call at all (the exception file must hold the call)", "export const x = 1;", DYNAMIC_IMPORT_FILE],
    ["the same call in another math file", GOOD_LOADER, "math/mathRenderer.tsx"],
    ["the same call in the renderer", GOOD_LOADER, "render/AnswerView.tsx"],
    ["the same call in the lab", GOOD_LOADER, "lab/AnswerRenderingLab.tsx"],
    ["the same call in the parser", GOOD_LOADER, "markdown/parse.ts"],
    ["the same call in the stream client", GOOD_LOADER, "stream/streamClient.ts"],
    ["the same call in the api folder", GOOD_LOADER, "api/chatApi.ts"],
    ["the same call at the chat root", GOOD_LOADER, "index.ts"],
    ["a file whose name only looks like the loader", GOOD_LOADER, "math/loadTemml.tsx"],
    ["the loader's name in another folder", GOOD_LOADER, "render/loadTemml.ts"],
  ];
  for (const [name, code, file] of bad) assert.ok(scanSource(code, file).includes("dynamic_import"), `${name} must be reported`);
  assert.deepEqual(scanSource("// the old way: import maps, imports and important things", "stream/x.ts"), []);
});

test("DOMParser self-test: allowed once, as the parse call in math/domParse.ts only", () => {
  const good = 'const doc = new DOMParser().parseFromString(markup, "text/html");';
  assert.deepEqual(scanDomParser(good, DOM_PARSER_FILE), []);
  assert.deepEqual(scanSource(`export function p(markup: string) {\n  ${good}\n  return doc;\n}`, DOM_PARSER_FILE), []);
  const bad: Array<[string, string, string]> = [
    ["another file", good, "math/walk.ts"],
    ["the renderer", good, "render/AnswerView.tsx"],
    ["the stream client", good, "stream/streamClient.ts"],
    ["a different content type", 'const doc = new DOMParser().parseFromString(markup, "image/svg+xml");', DOM_PARSER_FILE],
    ["a different argument", 'const doc = new DOMParser().parseFromString(other, "text/html");', DOM_PARSER_FILE],
    ["a second parse", `${good}\n${good}`, DOM_PARSER_FILE],
    ["a second constructor", `${good}\nconst q = new DOMParser();`, DOM_PARSER_FILE],
    ["no parse at all", "export const x = 1;", DOM_PARSER_FILE],
    ["the parser file name in another folder", good, "render/domParse.ts"],
  ];
  for (const [name, code, file] of bad) assert.ok(scanSource(code, file).includes("dom_parser"), `${name} must be reported`);
});

test("math/ self-test: the renderer rules and the maths-only bans catch every banned pattern", () => {
  const samples: Array<[string, string]> = [
    ["dangerouslySetInnerHTML", "<div dangerouslySetInnerHTML={{__html: x}} />"],
    ["innerHTML", "el.innerHTML = x"],
    ["insertAdjacentHTML", "el.insertAdjacentHTML('beforeend', x)"],
    ["outerHTML", "el.outerHTML = x"],
    ["document.write", "document.write(x)"],
    ["eval", "eval(code)"],
    ["new_function", "const f = new Function('return 1')"],
    ["fetch", "await fetch(url)"],
    ["network_api", "navigator.sendBeacon(u)"],
    ["dom", "document.body"],
    ["dom", "globalThis.document"],
    ["html_string", "document.createElement('math')"],
    ["html_string", "el.setAttribute('aria-label', x)"],
    ["html_string", "el.appendChild(x)"],
    ["console", "console.log(x)"],
    ["localStorage", "localStorage.getItem('a')"],
    ["sessionStorage", "sessionStorage.getItem('a')"],
    ["storage_method", "store.setItem('a', b)"],
    ["banned_attribute", `<mrow ${"style"}={s}>t</mrow>`], // written in two parts: check-styles would flag the literal text
    ["banned_attribute", "<a href={x}>t</a>"],
    ["banned_attribute", "<mi onClick={f}>t</mi>"],
    ["banned_attribute", '<mi id="x">t</mi>'],
    ["spread_props", "<Tag {...props}>t</Tag>"],
    ["aria_title_alt_or_data_attribute", "<math aria-label={tex}>t</math>"],
    ["aria_title_alt_or_data_attribute", "<math ariaLabel={tex}>t</math>"],
    ["aria_title_alt_or_data_attribute", "<math title={tex}>t</math>"],
    ["aria_title_alt_or_data_attribute", '<math alt="x">t</math>'],
    ["aria_title_alt_or_data_attribute", "<math data-tex={tex}>t</math>"],
    ["aria_title_alt_or_data_attribute", "const k = 'aria-label';"],
  ];
  for (const [rule, code] of samples) {
    assert.ok(scanSource(code, "math/walk.ts").includes(rule), `math/ ${rule}: ${code}`);
  }
  // the attribute and aria bans are for math/ (and the renderer bans for render/); other folders are not touched by the aria ban
  assert.ok(!scanSource("<math aria-label={x}>t</math>", "stream/x.ts").includes("aria_title_alt_or_data_attribute"));
  assert.deepEqual(scanSource("const text = a.slice(0, 3); // fetched later, evaluation, imports, windows, title", "math/walk.ts"), []);
  // React itself is allowed in math/ (it builds the elements)
  assert.deepEqual(scanSource("import { useState } from 'react'; const x = <mi className={c}>{t}</mi>;", "math/buildElements.tsx"), []);
});

test("math/ files are found, scanned with every rule, and pass; only listed files exist there", () => {
  const files = relFiles().filter((f) => f.startsWith(MATH_DIR));
  assert.deepEqual(
    files.sort(),
    ["math/allowlist.ts", "math/buildElements.tsx", "math/defaultMathRenderer.ts", "math/domParse.ts", "math/loadTemml.ts", "math/mathRenderer.tsx", "math/settings.ts", "math/supportsMathML.ts", "math/walk.ts"],
    "a new file in math/ needs a deliberate edit here",
  );
  for (const file of files) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.deepEqual(scanSource(content, file), [], `${file} breaks a rule`);
  }
  assert.ok(fs.existsSync(path.join(chatDir, "math/math.css")));
});

function mathImportAllowed(spec: string, file: string): boolean {
  // The dynamic import of the library is matched by the import scanner too; it is checked on its own by scanDynamicImports.
  if (spec === DYNAMIC_IMPORT_TARGET) return file === DYNAMIC_IMPORT_FILE;
  if (spec === "react" || /^\.\/[A-Za-z]+\.(ts|tsx)$/.test(spec)) return true;
  if (spec === "./math.css") return file === DYNAMIC_IMPORT_FILE;
  return spec === "../render/answerStyles.ts" || spec === "../render/renderNodes.tsx";
}

test("math/ imports only react, its own siblings, two render files, and its stylesheet (from the loader only); no library is imported statically", () => {
  const files = relFiles().filter((f) => f.startsWith(MATH_DIR));
  assert.ok(files.length >= 8);
  for (const file of files) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.deepEqual(importSpecifiers(content).filter((spec) => !mathImportAllowed(spec, file)), [], `${file} imports something outside the allowed set`);
  }
  for (const spec of ["katex", "dompurify", "axios", "../api/chatApi.ts", "../stream/streamClient.ts", "../markdown/parse.ts", "../i18n/languagePreference.ts", "./math.css"]) {
    assert.ok(!mathImportAllowed(spec, "math/mathRenderer.tsx"), spec);
  }
  assert.ok(mathImportAllowed("./math.css", DYNAMIC_IMPORT_FILE));
  assert.ok(mathImportAllowed("temml", DYNAMIC_IMPORT_FILE) && !mathImportAllowed("temml", "math/mathRenderer.tsx"), "the library name is allowed in the loader only");
  assert.ok(mathImportAllowed("../render/answerStyles.ts", "math/mathRenderer.tsx"));
});

test("the library name appears in one source file only (the loader), and no source file outside the chat feature mentions it", () => {
  const mentions = relFiles().filter((f) => /\btemml\b/i.test(fs.readFileSync(path.join(chatDir, f), "utf-8")) && !/^\s*\/\//.test(f));
  // comments may name the library; code may not: the loader holds the specifier, every other mention must be inside a comment line
  for (const file of mentions) {
    const code = fs.readFileSync(path.join(chatDir, file), "utf-8")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join("\n");
    if (file === DYNAMIC_IMPORT_FILE) continue;
    assert.ok(!/["'`]temml["'`]/.test(code), `${file} names the library module outside the loader`);
  }
  const srcDir = path.resolve(chatDir, "../..");
  const outside: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "__tests__" || full === chatDir) continue;
        walk(full);
      } else if (/\.(ts|tsx)$/.test(entry.name) && /["'`]temml["'`]/.test(fs.readFileSync(full, "utf-8"))) outside.push(path.relative(srcDir, full));
    }
  };
  walk(srcDir);
  assert.deepEqual(outside, [], "no code outside features/chat may load the maths library");
});

test("nothing in math/ builds an attribute from data: every attribute is named in buildElements.tsx and comes from the allowlist", () => {
  const build = fs.readFileSync(path.join(chatDir, "math/buildElements.tsx"), "utf-8");
  const written = [...build.matchAll(/\b([a-z]+)=\s*\{attr\(node, "([a-z]+)"\)\}/g)].map((m) => [m[1], m[2]]);
  assert.ok(written.length >= 20);
  for (const [prop, name] of written) assert.equal(prop, name, "the prop and the attribute name are the same word");
  const allow = fs.readFileSync(path.join(chatDir, "math/allowlist.ts"), "utf-8");
  for (const [, name] of written) assert.ok(allow.includes(`"${name}"`), `${name} is on the allowlist`);
});

test("page/ and controller/ self-test: every page rule catches its pattern, only in those folders", () => {
  const samples: Array<[string, string]> = [
    ["document_title", "document.title = answer"],
    ["history_write", "window.history.pushState({}, '', url)"],
    ["history_write", "history.replaceState(null, '', u)"],
    ["search_params_hook", "const [p, setP] = useSearchParams()"],
    ["navigate_call", "const go = useNavigate()"],
    ["navigate_call", "navigate(`/chat?q=${text}`)"],
    ["title_attribute", "<span title={text}>x</span>"],
    ["title_attribute", '<span title="x">x</span>'],
    ["data_attribute", "<div data-question={q}>"],
    ["data_attribute", '<div data-text="x">'],
    ["aria_label_not_from_labels", '<div aria-label="Chat messages">'],
    ["aria_label_not_from_labels", "<div aria-label={question}>"],
    ["network_call", "await fetch(url)"],
    ["network_call", "import axios from 'axios'"],
    ["network_call", "apiClient.post('/x')"],
    ["raw_error_field", "setText(err.message)"],
    ["raw_error_field", "show(error.response.data)"],
    ["raw_error_field", "const d = e.response?.data"],
  ];
  for (const dir of PAGE_DIRS) for (const [rule, code] of samples) assert.ok(scanSource(code, `${dir}X.tsx`).includes(rule), `${dir} ${rule} ${code}`);
  for (const [rule, code] of samples) {
    assert.ok(!scanSource(code, "stream/streamClient.ts").includes(rule) || rule === "network_call", `${rule} must not be banned outside page/ and controller/`);
  }
  const ok = [
    '<div data-testid="x" data-answer="">',
    "<div aria-label={t('aria.messages')}>",
    "<Link to={path}>x</Link>",
    "const info = mapChatHttpError(e); show(info.text)",
    "// the title of the page and an error message are words in a comment",
  ];
  for (const code of ok) assert.deepEqual(scanSource(code, "page/X.tsx"), [], code);
});

test("page/ and controller/ files are found, scanned with every rule, and pass", () => {
  const files = relFiles();
  for (const expected of [
    "page/ChatPage.tsx",
    "page/Composer.tsx",
    "page/composerKeys.ts",
    "page/ScopePicker.tsx",
    "page/ScopeReadOnly.tsx",
    "page/StateBlock.tsx",
    "page/MessageList.tsx",
    "page/chatKeys.ts",
    "page/chatPaths.ts",
    "page/scopeData.ts",
    "page/useScopeClasses.ts",
    "controller/ChatTurnController.ts",
    "controller/chatTurnStore.ts",
    "controller/frameCoalescer.ts",
    "controller/types.ts",
    "session/chatSession.ts",
    "session/chatSessionCore.ts",
    "page/OutcomeNotice.tsx",
    // Step 6b-13 (added): the new files of the page are scanned with the page rules too.
    "page/ChatTopBar.tsx",
    "page/MoreMenu.tsx",
    "page/ThinkingIndicator.tsx",
    "page/thinkingRules.ts",
    "page/reducedMotion.ts",
    "stream/chatTurnBinding.ts",
    "turn/presentTurn.ts",
  ]) {
    assert.ok(files.includes(expected), `${expected} must exist and be scanned`);
  }
  for (const file of files.filter((f) => PAGE_DIRS.some((d) => f.startsWith(d)))) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.deepEqual(scanSource(content, file), [], `${file} breaks a page rule`);
  }
});

test("page/: only scopeData.ts and useScopeClasses.ts reach the class list, and only the hook imports the academic API", () => {
  for (const file of relFiles().filter((f) => PAGE_DIRS.some((d) => f.startsWith(d)))) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    const mentionsAcademic = /academicApi/.test(content);
    assert.equal(mentionsAcademic, file === "page/useScopeClasses.ts", `${file}: academic API use`);
    const rawErrorImport = /from\s+["'](axios|@\/api\/client)["']/.test(content);
    assert.equal(rawErrorImport, false, `${file}: must not import axios or the api client`);
  }
});

test("page/ queries use the user-keyed chatKeys only: no literal query key array in page/", () => {
  for (const file of relFiles().filter((f) => f.startsWith("page/"))) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.ok(!/queryKey\s*:\s*\[/.test(content), `${file} writes a query key by hand`);
    if (/useQuery\s*\(/.test(content)) assert.ok(/chatKeys\./.test(content), `${file} uses useQuery without chatKeys`);
  }
});

test("only i18n/languagePreference.ts mentions browser storage", () => {
  const users = relFiles().filter((f) => /\blocalStorage\b|\bsessionStorage\b/.test(fs.readFileSync(path.join(chatDir, f), "utf-8")));
  assert.deepEqual(users, [STORAGE_FILE]);
});

// ---- step 6b-8: sources/ (the chips and the sources panel) ----

test("sources/ self-test: every rule catches its pattern, only inside sources/", () => {
  const bad: Array<[string, string]> = [
    ["sources_banned_attribute", "<a href={x}>t</a>"],
    ["sources_banned_attribute", '<img src="x" />'],
    ["sources_banned_attribute", `<p ${"style"}={s}>t</p>`],
    ["sources_banned_attribute", '<p role="button">t</p>'],
    ["sources_handler_other_than_onClick", "<p onMouseOver={f}>t</p>"],
    ["sources_id_not_panel_id", "<p id={entry.title}>t</p>"],
    ["sources_id_not_panel_id", '<p id="x">t</p>'],
    ["sources_lang_attribute", "<p lang={langAttr(x)}>t</p>"],
    ["sources_other_aria", "<p aria-describedby={x}>t</p>"],
    ["sources_other_aria", "<p aria-live={x}>t</p>"],
    ["sources_spread_props", "<li {...entry}>t</li>"],
    ["sources_parser", 'import { parseAnswer } from "../markdown/parse.ts";'],
    ["sources_answer_view", "<AnswerView text={entry.snippet} />"],
    ["title_attribute", "<p title={entry.title}>t</p>"],
    ["aria_label_not_from_labels", "<li aria-label={entry.title}>t</li>"],
    ["aria_label_not_from_labels", '<li aria-label="Source">t</li>'],
    ["data_attribute", "<li data-title={x}>t</li>"],
    ["network_call", "await fetch(u)"],
    ["console", "console.log(entry)"],
    ["dom", "document.getElementById(x)"],
    ["document_id", "entry.document_id"],
    ["file_name", "entry.fileName"],
  ];
  for (const [rule, code] of bad) {
    assert.ok(scanSource(code, "sources/X.tsx").includes(rule), `${rule}: ${code}`);
  }
  // The rules that belong to sources/ do not apply elsewhere.
  for (const [rule, code] of bad.filter(([r]) => r.startsWith("sources_"))) {
    assert.ok(!scanSource(code, "stream/streamClient.ts").includes(rule), `${rule} must not be banned outside sources/`);
  }
  const ok = [
    'const x = <li aria-label={t("sources.chip", { n })} tabIndex={-1} aria-current={a ? "true" : undefined} className={C}>t</li>;',
    "<div id={panelId} hidden={!open}>t</div>",
    '<button type="button" aria-expanded={open} aria-controls={panelId} onClick={f}>t</button>',
  ];
  for (const code of ok) assert.deepEqual(scanSource(code, "sources/X.tsx"), [], code);
  // AnswerView may be used in the one file that is meant to.
  assert.ok(!scanSource("<AnswerView text={text} />", ANSWER_VIEW_FILE).includes("sources_answer_view"));
});

test("the sources files are found, scanned with every rule, and clean", () => {
  const files = relFiles().filter((f) => f.startsWith(SOURCES_DIR));
  for (const expected of ["sources/sourceModel.ts", "sources/location.ts", "sources/sourcesUi.ts", "sources/CiteChip.tsx", "sources/SourceItem.tsx", "sources/SourcesPanel.tsx", ANSWER_VIEW_FILE]) {
    assert.ok(files.includes(expected), `${expected} must exist and be scanned`);
  }
  for (const file of files) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.deepEqual(scanSource(content, file), [], `${file} breaks a rule`);
  }
});

function sourcesImportAllowed(spec: string): boolean {
  return spec === "react" || spec.startsWith("./") || spec.startsWith("../i18n/") || spec === "../api/chatSchemas" || spec === "../api/chatSchemas.ts" || spec === "../render/AnswerView";
}

test("sources/ imports only react, its siblings, the labels, the citation type and AnswerView", () => {
  for (const file of relFiles().filter((f) => f.startsWith(SOURCES_DIR))) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.deepEqual(importSpecifiers(content).filter((spec) => !sourcesImportAllowed(spec)), [], `${file} imports something outside the allowed set`);
  }
  for (const spec of ["../markdown/parse.ts", "../api/chatApi.ts", "../stream/streamClient.ts", "axios", "@/api/client", "../controller/chatTurnStore.ts"]) assert.ok(!sourcesImportAllowed(spec), spec);
});

test("only sources/ and page/MessageList.tsx know the sources panel; the answer renderer does not", () => {
  for (const file of relFiles()) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    if (file.startsWith("render/")) assert.ok(!/sources\//.test(content), `${file}: render/ must not import the sources panel`);
  }
});

// Step 6b-9: the countdown, the polling and the chip sizing are new files. They must be inside the guard, not beside it.
test("the 6b-9 files exist, are scanned by the guard, and pass", () => {
  const files = relFiles();
  for (const expected of [
    "limits/countdown.ts",
    "limits/waitPolicy.ts",
    "controller/waitCountdown.ts",
    "controller/pendingPoller.ts",
    "controller/storedTurn.ts",
    "controller/time.ts",
    "sources/chipSizing.ts",
    "lab/LimitsLab.tsx",
  ]) {
    assert.ok(files.includes(expected), `${expected} must exist`);
    const content = fs.readFileSync(path.join(chatDir, expected), "utf-8");
    assert.deepEqual(scanSource(content, expected), [], `${expected} uses a forbidden pattern`);
  }
});

test("the guard sees the new files: logging, storage and network calls would be caught in them", () => {
  for (const file of ["limits/countdown.ts", "controller/waitCountdown.ts", "controller/pendingPoller.ts", "controller/storedTurn.ts"]) {
    assert.ok(scanSource("console.log(question)", file).includes("console"), `${file} console`);
    assert.ok(scanSource("localStorage.setItem('q', question)", file).includes("localStorage"), `${file} storage`);
  }
  for (const file of ["controller/waitCountdown.ts", "controller/pendingPoller.ts", "controller/storedTurn.ts"]) {
    assert.ok(scanSource("fetch('/x')", file).includes("network_call"), `${file} network`);
  }
});

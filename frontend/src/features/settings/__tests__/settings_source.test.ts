import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Step 6b-14, source rules. Privacy: the settings page keeps nothing itself. The only storage in the whole language feature is
// languagePreference.ts with its one key; the page and the radio group go through the language store. The chat and preview pages
// no longer carry any language control.

const here = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(here, "../../..");
const read = (rel: string) => readFileSync(path.join(srcDir, rel), "utf8");
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "__tests__" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const SETTINGS_FILES = sourceFiles(path.join(srcDir, "features/settings"));
const FORBIDDEN =
  /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|document\s*\.\s*cookie|\.\s*(getItem|setItem|removeItem|clear)\s*\(|\bconsole\b|chat_ui_language|LANGUAGE_STORAGE_KEY|\bfetch\b|\baxios\b|apiClient|dangerouslySetInnerHTML|\binnerHTML\b/;

test("the settings feature has a page and it is found", () => {
  assert.ok(SETTINGS_FILES.some((f) => f.endsWith("SettingsPage.tsx")));
});

test("no settings file touches storage, cookies, the network or the console, and none names the storage key", () => {
  for (const file of SETTINGS_FILES) assert.doesNotMatch(stripComments(readFileSync(file, "utf8")), FORBIDDEN, path.relative(srcDir, file));
});

test("no settings file writes a style attribute or a hex colour", () => {
  for (const file of SETTINGS_FILES) {
    const text = stripComments(readFileSync(file, "utf8"));
    assert.doesNotMatch(text, /\bstyle\s*=\s*\{/, file);
    assert.doesNotMatch(text, /#[0-9a-fA-F]{3,8}\b/, file);
  }
});

test("the radio group changes the language only through the language store, and never touches storage itself", () => {
  const group = stripComments(read("features/chat/components/LanguageRadioGroup.tsx"));
  assert.match(group, /setUiLanguage\(/);
  assert.doesNotMatch(group, FORBIDDEN);
  assert.match(group, /LANGUAGE_OPTIONS|availableLanguages/);
});

test("storage in features/chat: only languagePreference.ts, and only the language store and the settings code import it", () => {
  const chatFiles = sourceFiles(path.join(srcDir, "features/chat"));
  const touching = chatFiles.filter((f) => /\blocalStorage\b|\.\s*(getItem|setItem)\s*\(/.test(stripComments(readFileSync(f, "utf8")))).map((f) => path.relative(srcDir, f).replace(/\\/g, "/"));
  assert.deepEqual(touching, ["features/chat/i18n/languagePreference.ts"]);
  const importers = [...sourceFiles(srcDir), ...chatFiles]
    .filter((f) => /from\s+["'][^"']*languagePreference(\.ts)?["']/.test(readFileSync(f, "utf8")))
    .map((f) => path.relative(srcDir, f).replace(/\\/g, "/"));
  assert.deepEqual([...new Set(importers)].sort(), ["features/chat/i18n/languageStore.ts"]);
});

test("the old two-button switch is gone, and no chat page file shows a language control", () => {
  assert.ok(!existsSync(path.join(srcDir, "features/chat/components/LanguageSwitch.tsx")), "LanguageSwitch.tsx was removed");
  for (const dir of ["features/chat/page", "features/chat/history", "features/chat/feedback", "features/chat/sources", "features/chat/session"]) {
    const full = path.join(srcDir, dir);
    if (!existsSync(full)) continue;
    for (const file of sourceFiles(full)) {
      assert.doesNotMatch(readFileSync(file, "utf8"), /LanguageSwitch|LanguageRadioGroup|setUiLanguage|languageStore/, path.relative(srcDir, file));
    }
  }
});

test("Sidebar: the Settings item is the last item of the student, teacher and admin sections, gated by the chat permission", () => {
  const side = read("components/layout/Sidebar.tsx");
  for (const [title, href] of [
    ["Administration", "/admin/settings"],
    ["Teacher Portal", "/teacher/settings"],
    ["Student Portal", "/student/settings"],
  ]) {
    const start = side.indexOf(`title: "${title}"`);
    assert.ok(start > 0, title);
    const end = side.indexOf("\n    },", start);
    const section = side.slice(start, end);
    const hrefs = [...section.matchAll(/href:\s*"([^"]+)"/g)].map((m) => m[1]);
    assert.equal(hrefs[hrefs.length - 1], href, `${title}: Settings is last`);
    const last = section.slice(section.lastIndexOf("label:"));
    assert.match(last, /label:\s*"Settings"/);
    assert.match(last, /permission:\s*"chat:use"/);
  }
  assert.equal([...side.matchAll(/label:\s*"Settings"/g)].length, 3, "three items, one per portal");
  assert.doesNotMatch(side, /\/platform\/settings/);
});

test("the platform dashboard has no settings link", () => {
  assert.doesNotMatch(read("features/platform/PlatformDashboardPage.tsx"), /settings/i);
});

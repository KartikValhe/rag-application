// Step 6b-13: source scans of the chat page. Class tokens are read from the source text, because jsdom has no layout.
//  - STRUCTURAL RULE (decision 8): nothing is drawn over a message. Absolute, fixed and sticky positioning appears only in the
//    documented exceptions below, counted exactly, so a new overlay fails this test until someone writes it down.
//  - Nothing that matters is hidden behind hover (touch and keyboard users must reach every control).
//  - No inline style and no hex colour in the files the chat page is made of; every icon is hidden from screen readers.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const chatDir = path.resolve(import.meta.dirname ?? ".", "..");
const read = (rel: string): string => fs.readFileSync(path.join(chatDir, rel), "utf-8");

// Every file the chat page is drawn from, apart from the answer renderer (its own tests) and the lab.
const PAGE_FILES = [
  "page/ChatPage.tsx",
  "page/ChatTopBar.tsx",
  "page/MoreMenu.tsx",
  "page/MessageList.tsx",
  "page/Composer.tsx",
  "page/OutcomeNotice.tsx",
  "page/ScopePicker.tsx",
  "page/ScopeReadOnly.tsx",
  "page/StateBlock.tsx",
  "page/ThinkingIndicator.tsx",
  "feedback/FeedbackControl.tsx",
  "sources/AnswerWithSources.tsx",
  "sources/CiteChip.tsx",
  "sources/SourceItem.tsx",
  "sources/SourcesPanel.tsx",
  "history/HistoryPanel.tsx",
  "history/ConversationRow.tsx",
  // 6b-14: the two-button switch (LanguageSwitch.tsx) was replaced by the radio group of the Settings page; same rule for the new file.
  "components/LanguageRadioGroup.tsx",
];

const POSITIONING = /(?<![\w:[-])((?:[a-z0-9-]+:)*)(absolute|fixed|sticky)(?![\w-])/g;

/** Every positioning token that sits inside a string or template literal of the source (comments are dropped first). */
export function positioningTokens(source: string): string[] {
  const noComments = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  const out: string[] = [];
  for (const literal of noComments.match(/"[^"\n]*"|'[^'\n]*'|`[^`]*`/g) ?? []) {
    for (const match of literal.matchAll(POSITIONING)) out.push(`${match[1]}${match[2]}`);
  }
  return out;
}

// The documented exceptions. Each one is an overlay by design; the count is exact. The composer is a plain flex row pinned at the
// bottom of the column (no positioning at all), so it needs no entry.
const ALLOWED_OVERLAYS: Record<string, { tokens: string[]; why: string }> = {
  "page/MessageList.tsx": {
    tokens: ["absolute"],
    why: "the Jump to latest button: a small round arrow just above the composer, the one allowed overlay (a sibling of the log, never inside it)",
  },
  "page/MoreMenu.tsx": {
    tokens: ["absolute"],
    why: "the pop-up of the more menu in the top bar: it hangs under its own button and holds the focus until it closes",
  },
};

test("the guard itself: it finds absolute, fixed and sticky tokens (also with a variant) and ignores words in comments and prose", () => {
  assert.deepEqual(positioningTokens('const a = "relative absolute top-0";'), ["absolute"]);
  assert.deepEqual(positioningTokens("const a = `fixed bottom-0 md:sticky`;"), ["fixed", "md:sticky"]);
  assert.deepEqual(positioningTokens('// absolute\nconst a = "no overlay here";'), []);
  assert.deepEqual(positioningTokens('const a = "[overflow-wrap:anywhere] absolute-ish";'), []);
  assert.deepEqual(positioningTokens('cn("flex", cond ? "sticky top-0" : "")'), ["sticky"]);
});

test("no message-level element is positioned over another: only the documented exceptions use absolute, fixed or sticky", () => {
  for (const rel of PAGE_FILES) {
    const found = fs.existsSync(path.join(chatDir, rel)) ? positioningTokens(read(rel)) : [];
    const allowed = ALLOWED_OVERLAYS[rel]?.tokens ?? [];
    assert.deepEqual([...found].sort(), [...allowed].sort(), `${rel}: positioning tokens differ from the documented exceptions`);
  }
});

test("the files that draw a message (feedback, notices, sources) have no overlay at all, and the list has only the Jump to latest button", () => {
  for (const rel of ["feedback/FeedbackControl.tsx", "page/OutcomeNotice.tsx", "sources/AnswerWithSources.tsx", "sources/CiteChip.tsx", "sources/SourceItem.tsx", "sources/SourcesPanel.tsx"]) {
    assert.deepEqual(positioningTokens(read(rel)), [], rel);
  }
  assert.deepEqual(positioningTokens(read("page/MessageList.tsx")), ["absolute"]);
});

test("every exception names why it exists", () => {
  for (const [file, entry] of Object.entries(ALLOWED_OVERLAYS)) assert.ok(entry.why.length > 20, file);
});

test("nothing is hidden behind hover: no hover-only reveal in the chat page", () => {
  const forbidden = /(?<![\w-])(?:group-hover:|peer-hover:|hover:(?:opacity|visible|block|flex|inline)|opacity-0|invisible)/;
  for (const rel of PAGE_FILES) {
    if (!fs.existsSync(path.join(chatDir, rel))) continue;
    for (const line of read(rel).split(/\r?\n/)) {
      if (line.trim().startsWith("//") || line.trim().startsWith("*")) continue;
      assert.ok(!forbidden.test(line), `${rel}: ${line.trim()}`);
    }
  }
});

test("no inline style and no hex colour in the chat page files", () => {
  for (const rel of PAGE_FILES) {
    if (!fs.existsSync(path.join(chatDir, rel))) continue;
    const text = read(rel);
    assert.ok(!/style\s*=\s*\{/.test(text), `${rel}: inline style`);
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(text.replace(/href="#[\w-]+"/g, "")), `${rel}: hex colour`);
  }
});

test("every icon element of the chat page is hidden from screen readers (aria-hidden)", () => {
  let seen = 0;
  for (const rel of PAGE_FILES) {
    if (!fs.existsSync(path.join(chatDir, rel))) continue;
    for (const match of read(rel).matchAll(/<([A-Z][A-Za-z0-9]*)\b[^>]*\bclassName="[^"]*\b[hw]-\d[^"]*"[^>]*\/>/g)) {
      const tag = match[1];
      if (!/^(Arrow|Square|Plus|Pencil|History|Ellipsis|More|Trash|Thumbs|Message|Check|Menu|Chevron|Send|Clock)/.test(tag)) continue;
      seen += 1;
      assert.ok(/aria-hidden="true"/.test(match[0]), `${rel}: <${tag}> has no aria-hidden`);
    }
  }
  // The page really has icons (a scan that finds none would prove nothing).
  assert.ok(seen >= 8, `only ${seen} icons found`);
});

test("the animation names of the thinking dots exist in tailwind.config.js, and only in the motion-safe form (jsdom cannot see CSS)", () => {
  const config = fs.readFileSync(path.resolve(chatDir, "../../../tailwind.config.js"), "utf-8");
  const source = read("page/ThinkingIndicator.tsx");
  const names = [...source.matchAll(/motion-safe:animate-([a-z-]+)/g)].map((m) => m[1]);
  assert.equal(names.length, 3, "three dots, three animation names");
  for (const name of names) assert.ok(config.includes(`"${name}": "thinking-dot `), `${name} is not defined in the animation block of tailwind.config.js`);
  assert.ok(/keyframes:\s*\{\s*"thinking-dot":/.test(config), "the thinking-dot keyframes are missing from tailwind.config.js");
  // No animation class without the motion-safe variant anywhere in the chat page files.
  for (const rel of PAGE_FILES) {
    if (!fs.existsSync(path.join(chatDir, rel))) continue;
    for (const match of read(rel).matchAll(/(?<![\w:-])animate-[a-z-]+/g)) assert.fail(`${rel}: ${match[0]} is an animation without motion-safe`);
  }
});

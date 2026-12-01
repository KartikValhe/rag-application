// Step 6b-7: source rules for the real turn controller. The general rules are in source_guard.test.ts (which scans every file under
// features/chat, the new ones included); these are the rules that are only about the controller.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const currentDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const chatDir = path.resolve(currentDir, "..");
const read = (rel: string): string => fs.readFileSync(path.join(chatDir, rel), "utf-8");

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(path.join(chatDir, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") out.push(...sources(rel));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) out.push(rel);
  }
  return out;
}
const allSources = (): string[] => fs.readdirSync(chatDir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== "__tests__").flatMap((e) => sources(e.name));

test("the page's default controller is the real hook, built over the production dependencies", () => {
  assert.match(read("page/ChatPage.tsx"), /useTurnController\s*=\s*useChatTurnController/);
  assert.match(read("controller/ChatTurnController.ts"), /export const useChatTurnController\s*=\s*createUseChatTurnController\(\s*productionTurnDeps\s*\)/);
});

test("no stub controller and no 'not switched on' label exists anywhere in the sources (no production path can fall back to it)", () => {
  for (const file of allSources()) {
    assert.doesNotMatch(read(file), /createStubTurnController|\bnotConnected\b|chat\.notConnected/, `${file} mentions the stub`);
  }
  for (const file of ["i18n/en.ts", "i18n/mr.ts", "i18n/labelKeys.ts"]) assert.doesNotMatch(read(file), /chat\.notConnected/, file);
});

test("only the production binding names the network layer for the controller", () => {
  assert.match(read("stream/chatTurnBinding.ts"), /@\/api\/client/);
  for (const file of allSources().filter((f) => f.startsWith("controller/") || f.startsWith("session/"))) {
    assert.doesNotMatch(read(file), /@\/api\/client|\baxios\b|\bfetch\b/, `${file} reaches the network layer`);
  }
});

test("the store, the coalescer, the presenter and the session core touch no browser global: everything is injected", () => {
  for (const file of ["controller/chatTurnStore.ts", "controller/frameCoalescer.ts", "turn/presentTurn.ts", "session/chatSessionCore.ts"]) {
    assert.doesNotMatch(read(file), /\b(window|document|navigator|globalThis|requestAnimationFrame|setTimeout|setInterval|performance)\b|Date\.now/, file);
  }
});

test("the hook keeps no chat text anywhere but in the store: no storage, no module-level state holding turns", () => {
  const hook = read("controller/ChatTurnController.ts");
  assert.doesNotMatch(hook, /localStorage|sessionStorage|indexedDB|document\.cookie/);
  // A module-level `let` or a Map/Set at the top level would outlive a logout.
  assert.doesNotMatch(hook, /^(let|var)\s/m);
  assert.doesNotMatch(read("controller/chatTurnStore.ts"), /^(let|var)\s/m);
});

test("the production binding passes a frame scheduler that uses the animation frame, and nothing else touches it", () => {
  assert.match(read("stream/chatTurnBinding.ts"), /requestAnimationFrame/);
  for (const file of allSources().filter((f) => f !== "stream/chatTurnBinding.ts")) {
    assert.doesNotMatch(read(file), /requestAnimationFrame/, file);
  }
});

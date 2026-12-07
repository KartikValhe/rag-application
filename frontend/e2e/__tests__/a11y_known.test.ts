import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Step 6b-12c: the list of accessibility findings that the browser scan lets through is short, named, and written in the backlog.
// The list lives in e2e/support/a11y.ts (it imports Playwright, so this test reads the source text instead of loading it).
const frontendDir = path.resolve(import.meta.dirname ?? ".", "../..");
const source = fs.readFileSync(path.join(frontendDir, "e2e/support/a11y.ts"), "utf8");
const backlog = fs.readFileSync(path.resolve(frontendDir, "../docs/backlog.md"), "utf8");

test("the scan lets through exactly the findings that are in the backlog, each by rule and markup", () => {
  const entries = [...source.matchAll(/rule: "([a-z-]+)",[\s\S]*?backlog: "(B\d+)"/g)].map((m) => ({ rule: m[1], backlog: m[2] }));
  assert.deepEqual(entries, [{ rule: "label-content-name-mismatch", backlog: "B202" }]);
  for (const e of entries) assert.match(backlog, new RegExp(`\| ${e.backlog} \|`), `${e.backlog} is a row of docs/backlog.md`);
  // a node is let through only when BOTH the rule and the markup match
  assert.match(source, /k\.rule === v\.id && k\.html\.test\(n\.html\)/);
});

test("the scan runs all the tag groups, colour contrast on, and does not use withRules (it would replace the tags)", () => {
  for (const tag of ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]) assert.match(source, new RegExp(`"${tag}"`));
  assert.match(source, /"color-contrast": \{ enabled: true \}/);
  assert.doesNotMatch(source.replace(/\/\/.*$/gm, ""), /\.withRules\(/);
});

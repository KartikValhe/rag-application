import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Step 6b-12d (backlog B198): the app opts in to exactly the two React Router v7 future flags that the installed version names in its
// development warnings, in one place (src/routerFuture.ts), on the one router the app runs (App.tsx). Source rules, because App.tsx
// cannot be rendered in a test (see chat/__tests__/app_wiring_source.test.ts).

const currentDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(currentDir, "..");
const read = (rel: string): string => fs.readFileSync(path.join(srcDir, rel), "utf-8");
// Code only: whole-line comments are dropped, so a comment that names a flag is not counted.
const code = (text: string): string => text.split(/\r?\n/).filter((line) => !line.trim().startsWith("//")).join(" ");

function nonTestSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__") out.push(...nonTestSources(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

test("routerFuture.ts names exactly the two flags of the warnings, both on", () => {
  const file = code(read("routerFuture.ts"));
  const flags = [...file.matchAll(/\b(v7_\w+)\s*:\s*(\w+)/g)].map((m) => `${m[1]}=${m[2]}`).sort();
  assert.deepEqual(flags, ["v7_relativeSplatPath=true", "v7_startTransition=true"]);
});

test("App.tsx gives its BrowserRouter the shared flags, and no other file names a v7 flag outside tests", () => {
  const app = read("App.tsx");
  assert.match(app, /import \{ ROUTER_FUTURE \} from "@\/routerFuture"/);
  assert.match(app, /<BrowserRouter future=\{ROUTER_FUTURE\}>/);
  assert.equal(app.split("<BrowserRouter").length - 1, 1, "one router only");
  const holders = nonTestSources(srcDir).filter((f) => /v7_/.test(code(fs.readFileSync(f, "utf-8")))).map((f) => path.relative(srcDir, f).split(path.sep).join("/"));
  assert.deepEqual(holders, ["routerFuture.ts"]);
});

test("App.tsx: the catch-all splat route is the last route and sends a stranger to /login", () => {
  const app = read("App.tsx");
  const routes = [...app.matchAll(/<Route\s+path="([^"]*)"/g)].map((m) => m[1]);
  assert.equal(routes.filter((p) => p === "*").length, 1, "exactly one catch-all route");
  assert.equal(routes[routes.length - 1], "*", "the catch-all is the last route");
  assert.ok(app.includes('<Route path="*" element={<Navigate to="/login" replace />} />'));
});

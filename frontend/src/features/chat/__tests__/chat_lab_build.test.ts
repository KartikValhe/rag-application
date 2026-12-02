import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

// The render lab (/dev/chat-lab) exists only in development. Two checks:
// 1. source: App.tsx registers it only behind import.meta.env.DEV;
// 2. build: a real production build contains no trace of the lab page, found by a marker string unique to it.

const frontendDir = path.resolve(import.meta.dirname ?? ".", "../../../..");
const LAB_MARKER = "CHAT_RENDER_LAB_MARKER";
// Strings that live only in the lab's answer section and its sample data (step 6b-5b). They must not reach a production build either.
const LAB_ONLY_MARKERS: Array<[string, string]> = [
  ["src/features/chat/lab/AnswerRenderingLab.tsx", "ANSWER_RENDERING_LAB_MARKER"],
  ["src/features/chat/lab/answerSamples.ts", "ANSWER_LAB_SAMPLES_MARKER"],
  // The maths section and its corpus (step 6b-5c).
  ["src/features/chat/lab/MathRenderingLab.tsx", "MATH_RENDERING_LAB_MARKER"],
  ["src/features/chat/__tests__/fixtures/mathCorpus.ts", "MATH_CORPUS_MARKER"],
  // The sources section and its samples (step 6b-8).
  ["src/features/chat/lab/SourcesLab.tsx", "SOURCES_LAB_MARKER"],
  ["src/features/chat/lab/LimitsLab.tsx", "LIMITS_LAB_MARKER"],
  // The history and feedback section (step 6b-10).
  ["src/features/chat/lab/HistoryLab.tsx", "HISTORY_LAB_MARKER"],
  // The chat layout section (step 6b-13).
  ["src/features/chat/lab/LayoutLab.tsx", "LAYOUT_LAB_MARKER"],
  ["src/features/chat/lab/sourceSamples.ts", "SOURCES_LAB_SAMPLES_MARKER"],
];
const labFile = path.join(frontendDir, "src/features/chat/lab/ChatLabPage.tsx");

function listFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}

test("source: the lab page carries the marker and App.tsx guards the route with import.meta.env.DEV", () => {
  assert.ok(fs.readFileSync(labFile, "utf-8").includes(LAB_MARKER), "the marker must be in the lab page");
  for (const [file, marker] of LAB_ONLY_MARKERS) assert.ok(fs.readFileSync(path.join(frontendDir, file), "utf-8").includes(marker), `${marker} must be in ${file}`);
  const app = fs.readFileSync(path.join(frontendDir, "src/App.tsx"), "utf-8");
  assert.match(app, /import\.meta\.env\.DEV\s*\?\s*React\.lazy\(\(\)\s*=>\s*import\(["']@\/features\/chat\/lab\/ChatLabPage["']\)\)\s*:\s*null/);
  assert.equal((app.match(/chat-lab/g) ?? []).length, 1, "the route path appears once");
  assert.ok(!/^import .*ChatLabPage/m.test(app), "the lab page must not be imported statically");
  assert.match(app, /ChatLabPage\s*\?[\s\S]{0,200}\/dev\/chat-lab|ChatLabPage\s*&&[\s\S]{0,200}\/dev\/chat-lab/);
});

test("build: a production build has no trace of the lab", { timeout: 240_000 }, () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-lab-build-"));
  try {
    const vite = path.join(frontendDir, "node_modules/vite/bin/vite.js");
    const result = spawnSync(process.execPath, [vite, "build", "--mode", "production", "--outDir", outDir, "--emptyOutDir"], {
      cwd: frontendDir,
      encoding: "utf-8",
      env: { ...process.env, NODE_ENV: "production" },
    });
    assert.equal(result.status, 0, `vite build failed: ${result.stderr}${result.stdout}`.slice(0, 2000));
    const files = listFiles(outDir).filter((f) => /\.(js|css|html)$/.test(f));
    assert.ok(files.length > 0, "the build produced files");
    for (const file of files) {
      const text = fs.readFileSync(file, "utf-8");
      assert.ok(!text.includes(LAB_MARKER), `${path.basename(file)} contains the lab marker`);
      assert.ok(!text.includes("chat-lab"), `${path.basename(file)} contains the lab route`);
      for (const [, marker] of LAB_ONLY_MARKERS) assert.ok(!text.includes(marker), `${path.basename(file)} contains ${marker}`);
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

// ---- the maths library is lazy (step 6b-5c) ----------------------------------------------------------------------------------

// A string that is in Temml's code and nowhere else in the app.
const LIBRARY_MARKER = "need to increase maxExpand setting";

function buildTo(outDir: string, mode: "production" | "development") {
  const vite = path.join(frontendDir, "node_modules/vite/bin/vite.js");
  const result = spawnSync(process.execPath, [vite, "build", "--mode", mode, "--outDir", outDir, "--emptyOutDir"], {
    cwd: frontendDir,
    encoding: "utf-8",
    env: { ...process.env, NODE_ENV: mode },
  });
  assert.equal(result.status, 0, `vite build failed: ${result.stderr}${result.stdout}`.slice(0, 2000));
  return listFiles(outDir).filter((f) => /\.(js|css|html)$/.test(f));
}

test("build: the maths library never sits in the entry chunk or the page that loads it (production and development builds)", { timeout: 360_000 }, () => {
  for (const mode of ["production", "development"] as const) {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), `chat-math-build-${mode}-`));
    try {
      const files = buildTo(outDir, mode);
      const withLibrary = files.filter((f) => f.endsWith(".js") && fs.readFileSync(f, "utf-8").includes(LIBRARY_MARKER));
      const html = fs.readFileSync(path.join(outDir, "index.html"), "utf-8");
      for (const file of withLibrary) {
        const name = path.basename(file);
        assert.ok(!html.includes(name), `${mode}: the library chunk ${name} must not be loaded by index.html (no modulepreload, no script tag)`);
        assert.ok(!/^index-/.test(name), `${mode}: the library is in the entry chunk ${name}`);
      }
      if (mode === "production") {
        // CHANGED DELIBERATELY in step 6b-6. Until then nothing in the app drew maths, so this said "no chunk holds the library".
        // The chat page now draws maths (AnswerView with the shared plug-in), so production carries the library: in exactly one
        // lazy chunk of its own, reached only by a dynamic reference, never by index.html and never inside the entry chunk
        // (both are checked in the loop above). The maths stylesheet is imported by the loader, so it is built too.
        assert.equal(withLibrary.length, 1, "production: exactly one chunk holds the library");
        const libraryName = path.basename(withLibrary[0]).split(".").join("\\.");
        const holders = files.filter((f) => f.endsWith(".js") && f !== withLibrary[0] && fs.readFileSync(f, "utf-8").includes(path.basename(withLibrary[0])));
        assert.ok(holders.length >= 1, "production: some chunk loads the library chunk by a dynamic reference");
        for (const holder of holders) {
          assert.ok(!new RegExp(`\\bfrom\\s*["'][^"']*${libraryName}["']`).test(fs.readFileSync(holder, "utf-8")), `production: ${path.basename(holder)} must not import the library statically`);
        }
        assert.equal(files.filter((f) => f.endsWith(".css") && fs.readFileSync(f, "utf-8").includes(".cm-root")).length, 1, "production: the maths stylesheet is built once");
      } else {
        // the lab uses it: exactly one separate chunk holds the library, and the lab chunk does not
        assert.equal(withLibrary.length, 1, "development: exactly one chunk holds the library");
        const labChunks = files.filter((f) => f.endsWith(".js") && fs.readFileSync(f, "utf-8").includes("MATH_RENDERING_LAB_MARKER"));
        assert.equal(labChunks.length, 1);
        assert.notEqual(labChunks[0], withLibrary[0], "the lab chunk and the library chunk are different files");
        // CHANGED DELIBERATELY in step 6b-6: the chat page uses the same loader module as the lab, so the bundler now keeps that
        // module in a chunk shared by both (no longer inside the lab chunk). So the rule is: SOME chunk (not the library) loads the
        // library chunk by a dynamic reference, and no chunk imports it statically.
        const holders = files.filter((f) => f.endsWith(".js") && f !== withLibrary[0] && fs.readFileSync(f, "utf-8").includes(path.basename(withLibrary[0])));
        assert.ok(holders.length >= 1, "development: some chunk loads the library chunk by a dynamic reference");
        // the maths stylesheet is imported by the loader module, so it follows the loader (built once)
        const cssWithMath = files.filter((f) => f.endsWith(".css") && fs.readFileSync(f, "utf-8").includes(".cm-root"));
        assert.equal(cssWithMath.length, 1, "development: the maths stylesheet is built once");
        // a static import would read: import ... from "./temml-HASH.js"; a dynamic reference is import("./temml-HASH.js") or a preload list
        const libraryName = path.basename(withLibrary[0]).split(".").join("\\.");
        for (const holder of holders) {
          assert.ok(!new RegExp(`\\bfrom\\s*["'][^"']*${libraryName}["']`).test(fs.readFileSync(holder, "utf-8")), `${path.basename(holder)} must not import the library statically`);
        }
      }
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }
});

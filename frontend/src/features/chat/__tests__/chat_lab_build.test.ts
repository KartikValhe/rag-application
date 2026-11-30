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

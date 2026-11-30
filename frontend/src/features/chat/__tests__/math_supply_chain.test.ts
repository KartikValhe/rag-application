import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Supply-chain checks for the one dependency added in step 6b-5c (Temml). The runtime dependency list is a reviewed literal: a new
// runtime dependency needs a deliberate edit here, after a decision by the owner. The new one must be pinned to an exact version
// (no ^, no ~, no range, no tag), must have an integrity hash in the lockfile, and must run no install script.

const here = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, "../../../..");

/** The runtime dependencies as of step 6b-5b, plus the one approved in 6b-5c. */
export const REVIEWED_RUNTIME_DEPENDENCIES = [
  "@hookform/resolvers",
  "@tanstack/react-query",
  "axios",
  "clsx",
  "lucide-react",
  "react",
  "react-dom",
  "react-hook-form",
  "react-router-dom",
  "tailwind-merge",
  "zod",
] as const;
export const APPROVED_NEW_DEPENDENCY = "temml";
export const APPROVED_VERSION = "0.14.0";
export const APPROVED_INTEGRITY = "sha512-tz1LW/5IZpThK8c7ZpdTSH/n56eAj+ThirLieErtKxYC3EKCIiB4sKdRUehAgH+fQmvIKqMfP3gqTLBdLpy9zw==";

/** True only for a plain exact version such as 0.14.0 (no range, no prefix, no tag, no URL, no pre-release). */
export function isExactVersion(spec: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(spec);
}

export function unexpectedDependencies(dependencies: Record<string, string>): string[] {
  const allowed = new Set<string>([...REVIEWED_RUNTIME_DEPENDENCIES, APPROVED_NEW_DEPENDENCY]);
  return Object.keys(dependencies).filter((name) => !allowed.has(name)).sort();
}

test("exact-version check self-test: ranges, tags, prefixes and URLs are not exact", () => {
  for (const ok of ["0.14.0", "1.2.3", "10.0.100"]) assert.ok(isExactVersion(ok), ok);
  for (const bad of ["^0.14.0", "~0.14.0", ">=0.14.0", "0.14.x", "0.14", "*", "latest", "next", "", "0.14.0-beta.1", "v0.14.0", "npm:temml@0.14.0", "file:../temml", "git+https://github.com/ronkok/Temml.git", "0.14.0 || 0.15.0", "=0.14.0", " 0.14.0"]) {
    assert.ok(!isExactVersion(bad), bad);
  }
});

test("unexpected-dependency check self-test: one extra name is found", () => {
  assert.deepEqual(unexpectedDependencies({ react: "^18.3.1", temml: "0.14.0" }), []);
  assert.deepEqual(unexpectedDependencies({ react: "^18.3.1", temml: "0.14.0", katex: "0.19.1" }), ["katex"]);
  assert.deepEqual(unexpectedDependencies({ temml: "0.14.0", dompurify: "3.0.0", katex: "1.0.0" }), ["dompurify", "katex"]);
});

const pkg = JSON.parse(fs.readFileSync(path.join(frontendDir, "package.json"), "utf-8")) as { dependencies: Record<string, string> };
const lock = JSON.parse(fs.readFileSync(path.join(frontendDir, "package-lock.json"), "utf-8")) as {
  packages: Record<string, { version?: string; resolved?: string; integrity?: string; hasInstallScript?: boolean; dependencies?: Record<string, string>; license?: string; dev?: boolean }>;
};

test("package.json: exactly one runtime dependency was added since 6b-5b, and it is the approved one", () => {
  assert.deepEqual(unexpectedDependencies(pkg.dependencies), [], "a runtime dependency that is not in the reviewed list");
  assert.deepEqual(
    Object.keys(pkg.dependencies).sort(),
    [...REVIEWED_RUNTIME_DEPENDENCIES, APPROVED_NEW_DEPENDENCY].sort(),
    "every reviewed dependency is still there, plus the one new one",
  );
});

test("package.json: the new dependency is pinned to the exact approved version (no ^, ~ or range)", () => {
  const spec = pkg.dependencies[APPROVED_NEW_DEPENDENCY];
  assert.ok(isExactVersion(spec), `temml must be an exact version, found ${spec}`);
  assert.equal(spec, APPROVED_VERSION);
});

test("package-lock.json: the new package has the approved version, the registry address and the integrity hash, no install script, no dependencies", () => {
  const root = lock.packages[""] as unknown as { dependencies: Record<string, string> };
  assert.equal(root.dependencies[APPROVED_NEW_DEPENDENCY], APPROVED_VERSION, "the lockfile root names the same exact version");
  const entry = lock.packages[`node_modules/${APPROVED_NEW_DEPENDENCY}`];
  assert.ok(entry, "temml is in the lockfile");
  assert.equal(entry.version, APPROVED_VERSION);
  assert.equal(entry.resolved, `https://registry.npmjs.org/temml/-/temml-${APPROVED_VERSION}.tgz`);
  assert.equal(entry.integrity, APPROVED_INTEGRITY);
  assert.equal(entry.license, "MIT");
  assert.ok(!entry.hasInstallScript, "no install script");
  assert.equal(entry.dependencies, undefined, "no transitive dependency");
  assert.ok(!entry.dev, "it is a runtime dependency");
});

test("the installed package (when present) has no install-time script", { skip: !fs.existsSync(path.join(frontendDir, "node_modules/temml/package.json")) }, () => {
  const installed = JSON.parse(fs.readFileSync(path.join(frontendDir, "node_modules/temml/package.json"), "utf-8")) as { version: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; license: string };
  assert.equal(installed.version, APPROVED_VERSION);
  assert.equal(installed.license, "MIT");
  for (const hook of ["preinstall", "install", "postinstall", "prepare", "prepublish", "preprepare", "postprepare"]) {
    assert.equal(installed.scripts?.[hook], undefined, `${hook} must not exist`);
  }
  assert.equal(installed.dependencies, undefined);
});

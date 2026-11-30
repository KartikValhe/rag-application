import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Source guard for features/chat (same idea as student_isolation_source.test.ts in features/documents).
// It reads every non-test source file of the chat feature and rejects the patterns that would
// render untrusted text as HTML, log it, store it in the browser, or show staff-only fields.

const currentDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const chatDir = path.resolve(currentDir, "..");

const RULES: Array<{ name: string; re: RegExp }> = [
  { name: "dangerouslySetInnerHTML", re: /dangerouslySetInnerHTML/ },
  { name: "innerHTML", re: /innerHTML/ },
  { name: "insertAdjacentHTML", re: /insertAdjacentHTML/ },
  { name: "outerHTML", re: /outerHTML/ },
  { name: "document.write", re: /document\s*\.\s*write/ },
  { name: "console", re: /\bconsole\b/ },
  { name: "localStorage", re: /\blocalStorage\b/ },
  { name: "sessionStorage", re: /\bsessionStorage\b/ },
  { name: "provider", re: /\bprovider\b/ },
  { name: "model_key", re: /\bmodel_key\b|\bmodelKey\b/ },
  { name: "document_id", re: /\bdocument_id\b|\bdocumentId\b/ },
  { name: "file_name", re: /\bfile_name\b|\bfileName\b/ },
];

export function scanSource(text: string): string[] {
  return RULES.filter((r) => r.re.test(text)).map((r) => r.name);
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
    ["provider", "const provider = 1"],
    ["model_key", "x.model_key"],
    ["document_id", "c.document_id"],
    ["file_name", "c.file_name"],
  ];
  for (const [rule, code] of samples) assert.ok(scanSource(code).includes(rule), rule);
  assert.deepEqual(scanSource("const ok = document_title + providers_list_is_not_matched"), []);
});

test("features/chat has source files and none uses a forbidden pattern", () => {
  const files = chatSourceFiles(chatDir).map((f) => path.relative(chatDir, f).replace(/\\/g, "/"));
  for (const expected of ["sse/parseSse.ts", "api/chatSchemas.ts", "turn/reducer.ts", "turn/types.ts"]) {
    assert.ok(files.includes(expected), `${expected} must exist`);
  }
  for (const file of files) {
    const content = fs.readFileSync(path.join(chatDir, file), "utf-8");
    assert.deepEqual(scanSource(content), [], `${file} uses a forbidden pattern`);
  }
});

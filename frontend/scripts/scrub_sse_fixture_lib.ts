// Library of the fixture scrubber (scripts/scrub_sse_fixture.ts), step 6b-3c. It turns a RAW recording of the stream probe
// (the file saved by `stream_probe.ts --save`, which lives outside the repository) into a fixture that may be committed.
//
// What it does to the wire text, line by line:
//  - every UUID becomes a fixed fake id (00000000-0000-4000-8000-0000000000NN, numbered in the order of first appearance in the
//    file, so the same id is the same fake id inside one file and two files may reuse the same fake values);
//  - an e-mail address, a bearer token, a JWT-like string and an API key are replaced;
//  - a file name ending in .docx, .pptx, .pdf or .txt is replaced by document-N;
//  - a tenant or organisation slug is replaced: the slugs in DEFAULT_SLUGS (the demo tenant), the slugs the caller names, and
//    whatever stands under a key such as "tenant" or "organization".
// Everything else stays exactly as recorded: the event structure and order, the outcome, the language, the counts, the answer and
// the citation text. A file with nothing to replace comes out byte for byte the same.
//
// What it refuses (with a fixed reason that never repeats any text of the input): input that is not an event stream of this chat
// API, a result that still holds something it should have removed (for example a value written as \uXXXX escapes), a result over
// MAX_FIXTURE_BYTES, a target outside the fixtures folder or inside node_modules, a name that is not in REAL_FIXTURES, a file that
// already exists, and a raw recording that lies inside the repository.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

export const MAX_FIXTURE_BYTES = 6144;
export const MAX_RAW_BYTES = 1_048_576;
export const REPLACEMENT_SLUG = "tenant-a";
export const REPLACEMENT_EMAIL = "user@example.test";
export const DEFAULT_SLUGS: readonly string[] = ["acme"];
export const FIXTURE_NAME_RE = /^[a-z][a-z0-9_]{0,59}$/;
export const FIXTURE_EXTENSION = ".sse";

const EVENT_NAMES: ReadonlySet<string> = new Set(["meta", "token", "replace", "citations", "error", "done"]);

export interface RealFixture {
  /** The name of the committed fixture (without the extension). */
  name: string;
  /** The raw recording in the temp folder. Exactly these nine files are ever read: the older files of the same folder are stale. */
  source: string;
  /** The outcome of the done event, or the code of the error event. */
  expect: string;
  language: "en" | "mr";
  /** The day the stream was recorded (the day the raw file was saved). */
  recorded: string;
}

export const REAL_FIXTURES: readonly RealFixture[] = [
  { name: "answered_en", source: "real_answered.sse.txt", expect: "answered", language: "en", recorded: "2026-12-06" },
  { name: "answered_mr", source: "real_answered_mr.sse.txt", expect: "answered", language: "mr", recorded: "2026-12-07" },
  { name: "refused_by_model_en", source: "real_refused_by_model.sse.txt", expect: "refused_by_model", language: "en", recorded: "2026-12-07" },
  { name: "not_found_mr", source: "real_not_found_mr.sse.txt", expect: "not_found", language: "mr", recorded: "2026-12-06" },
  { name: "not_found_en", source: "refusal.sse.txt", expect: "not_found", language: "en", recorded: "2026-11-30" },
  { name: "schedule_answered", source: "schedule.sse.txt", expect: "schedule_answered", language: "en", recorded: "2026-11-30" },
  { name: "fallback_retrieval_only_mr", source: "fallback_mr.sse.txt", expect: "fallback_retrieval_only", language: "mr", recorded: "2026-11-30" },
  { name: "error_answer_unavailable", source: "error_answer_unavailable.sse.txt", expect: "answer_unavailable", language: "en", recorded: "2026-11-30" },
  { name: "error_internal", source: "real_error_internal.sse.txt", expect: "internal_error", language: "en", recorded: "2026-12-07" },
];

// ── fake ids ─────────────────────────────────────────────────────────────────────────────────────────

const UUID_PATTERN = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const FAKE_UUID_RE = /^00000000-0000-4000-8000-0000000000(0[1-9]|[1-9][0-9])$/;

export function fakeUuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

/** The fixed fake ids (numbers 1 to 99) and nothing else. */
export function isFakeUuid(value: string): boolean {
  return FAKE_UUID_RE.test(value);
}

// ── the check that the input is an event stream ──────────────────────────────────────────────────────

type Fail = { ok: false; reason: string };

/** The shape of a probe recording: comment lines, and blocks of one `event:` line and its `data:` lines, each block closed by a blank line. */
function checkEventStream(raw: string): string | null {
  if (raw === "") return "the input is empty";
  if (raw.includes("\r")) return "the input has carriage returns: it is not a recording of this stream";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(raw)) return "the input holds control characters: it is not an event stream";
  if (!raw.endsWith("\n\n")) return "the input does not end with a blank line: it is not a complete event stream";
  const lines = raw.split("\n");
  let events = 0;
  let name: string | null = null;
  let data: string[] = [];
  let hasField = false;
  const closeBlock = (): string | null => {
    if (!hasField) return null; // a block of comments only (a ping, the sample line)
    if (name === null) return "a block has no event line: it is not an event stream";
    if (!EVENT_NAMES.has(name)) return "an event has a name this chat API does not use";
    if (data.length === 0) return "an event has no data line";
    let parsed: unknown;
    try {
      parsed = JSON.parse(data.join("\n"));
    } catch {
      return "the data of an event is not JSON";
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "the data of an event is not a JSON object";
    events += 1;
    return null;
  };
  for (const line of lines) {
    if (line === "") {
      const problem = closeBlock();
      if (problem !== null) return problem;
      name = null;
      data = [];
      hasField = false;
      continue;
    }
    if (line.startsWith(":")) continue;
    const match = /^(event|data):( ?)(.*)$/.exec(line);
    if (match === null) return "a line is neither a comment, an event line nor a data line";
    hasField = true;
    if (match[1] === "event") {
      if (name !== null) return "a block has two event lines";
      name = match[3];
    } else {
      data.push(match[3]);
    }
  }
  return events === 0 ? "the input holds no event" : null;
}

// ── the replacement rules ────────────────────────────────────────────────────────────────────────────

export interface ScrubCounts {
  ids: number;
  emails: number;
  tokens: number;
  fileNames: number;
  slugs: number;
}

export interface ScrubOptions {
  /** Slugs to replace besides DEFAULT_SLUGS. */
  slugs?: readonly string[];
}

export type ScrubResult = { ok: true; text: string; counts: ScrubCounts } | Fail;

const escapeRe = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const NAME_CHARS = "[\\p{L}\\p{N}_\\-()\\[\\].]";
const FILE_EXTENSIONS = "(?:docx|pptx|pdf|txt)";
// A file name: a run of name characters that ends in one of the four extensions and is not part of a longer word.
const FILE_NAME_RE = new RegExp(`(?<!${NAME_CHARS})${NAME_CHARS}+?\\.${FILE_EXTENSIONS}(?![\\p{L}\\p{N}_])`, "giu");
// A short value under a key that names a file or a document is a file name even when it holds spaces ("React notes.pptx").
const FILE_KEY_VALUE_RE = new RegExp(`("(?:document_title|file_name|filename|title|name|source|document)"\\s*:\\s*")((?:[^"\\\\]|\\\\.){1,120}?\\.${FILE_EXTENSIONS})(")`, "giu");
const SLUG_KEY_VALUE_RE = /("(?:tenant|tenant_slug|tenant_name|organi[sz]ation|org|org_slug|slug)"\s*:\s*")((?:[^"\\]|\\.)*)(")/gi;
const JWT_RE = /eyJ[\w-]{5,}\.[\w-]{5,}(?:\.[\w-]*)?/g;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/=-]+/g;
const API_KEY_RE = /(?<![A-Za-z0-9])(?:(?:sk|gsk|pk|rk)[-_][A-Za-z0-9_-]{16,}|AIza[\w-]{30,})/g;
const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const UUID_RE = new RegExp(UUID_PATTERN, "g");

function slugRe(slug: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(slug)}(?![\\p{L}\\p{N}_])`, "giu");
}

function cleanLines(raw: string, slugs: readonly string[]): { text: string; counts: ScrubCounts } {
  const ids = new Map<string, string>();
  const names = new Map<string, string>();
  const counts: ScrubCounts = { ids: 0, emails: 0, tokens: 0, fileNames: 0, slugs: 0 };
  const slugPatterns = slugs.map(slugRe);

  const fileReplacement = (name: string): string => {
    const key = name.toLowerCase();
    let fake = names.get(key);
    if (fake === undefined) {
      fake = `document-${names.size + 1}`;
      names.set(key, fake);
    }
    counts.fileNames += 1;
    return fake;
  };

  const clean = (line: string): string => {
    let out = line;
    out = out.replace(BEARER_RE, () => {
      counts.tokens += 1;
      return "Bearer [token]";
    });
    out = out.replace(JWT_RE, () => {
      counts.tokens += 1;
      return "[token]";
    });
    out = out.replace(API_KEY_RE, () => {
      counts.tokens += 1;
      return "[token]";
    });
    out = out.replace(EMAIL_RE, () => {
      counts.emails += 1;
      return REPLACEMENT_EMAIL;
    });
    out = out.replace(SLUG_KEY_VALUE_RE, (_all, head: string, value: string, tail: string) => {
      if (value === REPLACEMENT_SLUG) return `${head}${value}${tail}`;
      counts.slugs += 1;
      return `${head}${REPLACEMENT_SLUG}${tail}`;
    });
    out = out.replace(UUID_RE, (id) => {
      const key = id.toLowerCase();
      let fake = ids.get(key);
      if (fake === undefined) {
        fake = fakeUuid(ids.size + 1);
        ids.set(key, fake);
      }
      return fake;
    });
    out = out.replace(FILE_KEY_VALUE_RE, (_all, head: string, value: string, tail: string) => `${head}${fileReplacement(value)}${tail}`);
    out = out.replace(FILE_NAME_RE, (name) => fileReplacement(name));
    for (const pattern of slugPatterns) {
      out = out.replace(pattern, () => {
        counts.slugs += 1;
        return REPLACEMENT_SLUG;
      });
    }
    return out;
  };

  const text = raw
    .split("\n")
    .map((line) => (line === "" ? line : clean(line)))
    .join("\n");
  counts.ids = ids.size;
  return { text, counts };
}

/** What may be left in the DECODED strings of the result. Anything found here means the rules above did not catch it. */
function residual(text: string, slugs: readonly string[]): boolean {
  const slugPatterns = slugs.map(slugRe);
  const bad = (value: string): boolean => {
    if ((value.match(EMAIL_RE) ?? []).some((m) => m !== REPLACEMENT_EMAIL)) return true;
    if (/eyJ[\w-]{5,}\./.test(value) || /Bearer\s+(?!\[token\])\S/.test(value) || new RegExp(API_KEY_RE.source).test(value)) return true;
    if ((value.match(UUID_RE) ?? []).some((m) => !isFakeUuid(m))) return true;
    if (new RegExp(FILE_NAME_RE.source, "iu").test(value)) return true;
    return slugPatterns.some((p) => new RegExp(p.source, p.flags.replace("g", "")).test(value));
  };
  const walk = (value: unknown): boolean => {
    if (typeof value === "string") return bad(value);
    if (Array.isArray(value)) return value.some(walk);
    if (value !== null && typeof value === "object") return Object.entries(value).some(([k, v]) => bad(k) || walk(v));
    return false;
  };
  for (const line of text.split("\n")) {
    if (line.startsWith("data:")) {
      if (walk(JSON.parse(line.slice(5).replace(/^ /, "")) as unknown)) return true;
    } else if (bad(line)) {
      return true;
    }
  }
  return false;
}

export function scrubSseFixture(raw: string, options: ScrubOptions = {}): ScrubResult {
  const problem = checkEventStream(raw);
  if (problem !== null) return { ok: false, reason: problem };
  const slugs = [...DEFAULT_SLUGS, ...(options.slugs ?? [])];
  const { text, counts } = cleanLines(raw, slugs);
  if (checkEventStream(text) !== null) return { ok: false, reason: "the result is not an event stream any more" };
  if (residual(text, slugs)) return { ok: false, reason: "a value could not be cleaned safely (for example one written as escapes)" };
  if (Buffer.byteLength(text, "utf8") > MAX_FIXTURE_BYTES) return { ok: false, reason: `the result is too large (more than ${MAX_FIXTURE_BYTES} bytes)` };
  return { ok: true, text, counts };
}

// ── paths ────────────────────────────────────────────────────────────────────────────────────────────

/** The real path of the deepest part that exists, with the missing rest appended (so a link cannot hide where a path really is). */
function realish(target: string): string {
  let current = path.resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(current), ...tail.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(target);
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

function isInside(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

const hasNodeModules = (p: string): boolean => p.split(/[\\/]/).some((part) => part.toLowerCase() === "node_modules");

export function resolveFixtureTarget(name: string, fixturesRoot: string): { ok: true; file: string } | Fail {
  if (!FIXTURE_NAME_RE.test(name) || !REAL_FIXTURES.some((f) => f.name === name)) return { ok: false, reason: "the name is not one of the fixtures of the table." };
  const root = realish(fixturesRoot);
  if (hasNodeModules(root)) return { ok: false, reason: "the fixtures folder is inside node_modules." };
  let isFolder = false;
  try {
    isFolder = fs.statSync(root).isDirectory();
  } catch {
    isFolder = false;
  }
  if (!isFolder) return { ok: false, reason: "the fixtures folder does not exist or is not a folder." };
  const file = path.join(root, `${name}${FIXTURE_EXTENSION}`);
  if (!isInside(realish(file), root)) return { ok: false, reason: "the target is outside the fixtures folder." };
  let existing = null;
  try {
    existing = fs.lstatSync(file);
  } catch {
    existing = null;
  }
  if (existing !== null) return { ok: false, reason: "the fixture already exists (or is a link); it is never overwritten." };
  return { ok: true, file };
}

export function resolveRawSource(row: RealFixture, fromDir: string, repoRoot: string): { ok: true; file: string } | Fail {
  if (isInside(realish(fromDir), realish(repoRoot))) return { ok: false, reason: "the folder of the raw recordings is inside the repository; they are kept outside it." };
  const file = path.join(path.resolve(fromDir), row.source);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return { ok: false, reason: `${row.source}: file not found.` };
  }
  if (!stat.isFile()) return { ok: false, reason: `${row.source}: not a file.` };
  if (stat.size > MAX_RAW_BYTES) return { ok: false, reason: `${row.source}: file too large.` };
  return { ok: true, file };
}

// ── the command ──────────────────────────────────────────────────────────────────────────────────────

export interface ScrubCliOptions {
  argv: string[];
  repoRoot: string;
  fixturesRoot: string;
  /** The folder of the raw recordings when --from is not given (the temp folder). */
  defaultFrom: string;
  out: (line: string) => void;
}

const SLUG_ARG_RE = /^[A-Za-z0-9][A-Za-z0-9-]{1,40}$/;

/** Exit code: 0 done, 2 refused. Output is numbers and names of fixtures only, never a text of a recording. */
export function runScrubCli(options: ScrubCliOptions): number {
  const { out } = options;
  let parsed;
  try {
    parsed = parseArgs({ args: options.argv, allowPositionals: true, strict: true, options: { from: { type: "string" }, slug: { type: "string", multiple: true } } });
  } catch {
    out("refused: unknown or malformed option. Allowed: --from <folder>, --slug <slug> (repeatable).");
    return 2;
  }
  if (parsed.positionals.length !== 1) {
    out(`refused: give one fixture name or "all". Names: ${REAL_FIXTURES.map((f) => f.name).join(", ")}.`);
    return 2;
  }
  const slugs = parsed.values.slug ?? [];
  if (!slugs.every((s) => SLUG_ARG_RE.test(s))) {
    out("refused: a --slug must be letters, digits and dashes.");
    return 2;
  }
  const wanted = parsed.positionals[0];
  const rows = wanted === "all" ? REAL_FIXTURES : REAL_FIXTURES.filter((f) => f.name === wanted);
  if (rows.length === 0) {
    out("refused: the name is not one of the fixtures of the table.");
    return 2;
  }
  const from = parsed.values.from ?? options.defaultFrom;

  // Check everything first so that "all" writes nothing when one of the nine is refused.
  const planned: Array<{ row: RealFixture; file: string; text: string; counts: ScrubCounts }> = [];
  for (const row of rows) {
    const source = resolveRawSource(row, from, options.repoRoot);
    if (!source.ok) {
      out(`${row.name}: refused: ${source.reason}`);
      return 2;
    }
    const target = resolveFixtureTarget(row.name, options.fixturesRoot);
    if (!target.ok) {
      out(`${row.name}: refused: ${target.reason}`);
      return 2;
    }
    let raw: string;
    try {
      raw = new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(source.file));
    } catch {
      out(`${row.name}: refused: the input is not valid UTF-8 text.`);
      return 2;
    }
    const result = scrubSseFixture(raw, { slugs });
    if (!result.ok) {
      out(`${row.name}: refused: ${result.reason}.`);
      return 2;
    }
    planned.push({ row, file: target.file, text: result.text, counts: result.counts });
  }
  for (const item of planned) {
    try {
      fs.writeFileSync(item.file, item.text, { encoding: "utf8", flag: "wx" });
    } catch {
      out(`${item.row.name}: refused: the file could not be created.`);
      return 2;
    }
    const c = item.counts;
    out(`${item.row.name}: written (${Buffer.byteLength(item.text, "utf8")} bytes; replaced ids ${c.ids}, e-mails ${c.emails}, tokens ${c.tokens}, file names ${c.fileNames}, slugs ${c.slugs}).`);
  }
  return 0;
}

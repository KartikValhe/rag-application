// Library of the development-only stream probe (scripts/stream_probe.ts). It runs the REAL stream client and the
// real SSE parser against a backend on this machine and prints what happened. Everything outside is injected
// (fetch, clock, timers, output, environment), so the guards and the whole flow are tested without a network.
//
// Safety rules (each has a test in scripts/__tests__/stream_probe.test.ts):
//  - only an API on this machine (localhost, 127.0.0.1, ::1), and no credentials, path, query or fragment in the URL;
//  - no redirect is followed and no proxy variable may be set (a password must not go through a proxy);
//  - the login comes from CHAT_E2E_EMAIL, CHAT_E2E_TENANT and CHAT_E2E_PASSWORD. There is NO password option:
//    a command line ends up in the shell history;
//  - every output line goes through one printer that drops control characters and hides the password and the
//    token, so a token is never printed even if a later change passes one to it by mistake;
//  - the answer text is printed only with --show-text (never a snippet); the question is never echoed;
//  - --save writes the raw wire text of the stream (and nothing else) to a file outside the repository. It starts
//    with the comment line ": SAMPLE DATA ONLY": use it with the demo data, never with real students.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { mapChatStreamError } from "../src/features/chat/errors/chatErrors.ts";
import { createStreamClient, type Scheduler, type StreamResult } from "../src/features/chat/stream/streamClient.ts";
import { initialTurnState, turnReducer } from "../src/features/chat/turn/reducer.ts";
import type { TurnState } from "../src/features/chat/turn/types.ts";
import type { ChatSseEvent } from "../src/features/chat/api/chatSchemas.ts";

export const DEFAULT_BASE_URL = "http://localhost:8000";
export const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);
export const SAMPLE_LINE = ": SAMPLE DATA ONLY";
const MAX_SAVED_BYTES = 1_048_576;
const MAX_JSON_CHARS = 65_536;
const CALL_TIMEOUT_MS = 10_000;
const MIN_SECRET_CHARS = 4;

/** The only options. A test pins this list: nothing here takes a secret. */
export const PROBE_OPTION_NAMES = ["base-url", "class", "subject", "show-text", "save", "save-dir", "label"] as const;

const PROXY_VARIABLES = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NODE_USE_ENV_PROXY"] as const;
const LABEL_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Env = Record<string, string | undefined>;
type Refusal = { ok: false; reason: string };

export interface ProbeArgs {
  baseUrl: string;
  question: string;
  showText: boolean;
  save: boolean;
  saveDir: string | null;
  label: string;
  classFilter: string | null;
  subjectFilter: string | null;
}

// ── guards ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * Reasons are fixed texts. They never repeat the URL, because it could hold a secret.
 * `remoteHost` is for scripts/sse_check.ts only: when the owner has named one exact host (and confirmed it), that host may
 * be used instead of this machine, but ONLY over https and only when the URL host (with its port) equals it.
 */
export function checkBaseUrl(raw: string, remoteHost?: string): { ok: true; origin: string } | Refusal {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "--base-url is not a valid URL." };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, reason: "--base-url must start with http:// or https://." };
  if (url.username !== "" || url.password !== "") return { ok: false, reason: "--base-url must not hold a user name or password." };
  if (!LOCAL_HOSTS.has(url.hostname)) {
    if (remoteHost === undefined) return { ok: false, reason: "--base-url must be an API on this machine (host localhost, 127.0.0.1 or ::1)." };
    if (url.protocol !== "https:") return { ok: false, reason: "a --base-url that is not on this machine must use https://." };
    if (url.host !== remoteHost) return { ok: false, reason: "--base-url does not match --allow-host exactly." };
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") return { ok: false, reason: "--base-url must be only a scheme, a host and a port." };
  return { ok: true, origin: url.origin };
}

export function parseProbeArgs(argv: string[], remoteHost?: string): { ok: true; args: ProbeArgs } | Refusal {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        "base-url": { type: "string" },
        class: { type: "string" },
        subject: { type: "string" },
        "show-text": { type: "boolean" },
        save: { type: "boolean" },
        "save-dir": { type: "string" },
        label: { type: "string" },
      },
    });
  } catch {
    // The text of the parser error repeats the offending argument, which could be a secret: it is not used.
    return { ok: false, reason: `unknown or malformed option. Allowed: ${PROBE_OPTION_NAMES.map((n) => `--${n}`).join(", ")}.` };
  }
  const question = parsed.positionals.length === 1 ? parsed.positionals[0].trim() : "";
  if (parsed.positionals.length !== 1 || question === "") return { ok: false, reason: "give exactly one question, in quotes." };

  const base = checkBaseUrl(parsed.values["base-url"] ?? DEFAULT_BASE_URL, remoteHost);
  if (!base.ok) return base;

  const label = parsed.values.label ?? "stream";
  if (!LABEL_RE.test(label)) return { ok: false, reason: "--label must be lower-case letters, digits, - or _ (it becomes a file name)." };

  const saveDir = parsed.values["save-dir"] ?? null;
  return {
    ok: true,
    args: {
      baseUrl: base.origin,
      question,
      showText: parsed.values["show-text"] === true,
      save: parsed.values.save === true || saveDir !== null,
      saveDir,
      label,
      classFilter: parsed.values.class ?? null,
      subjectFilter: parsed.values.subject ?? null,
    },
  };
}

export interface Credentials {
  email: string;
  tenant: string;
  password: string;
}

/** Only the names of missing variables are reported. */
export function readCredentials(env: Env): { ok: true; creds: Credentials } | { ok: false; missing: string[] } {
  const email = env.CHAT_E2E_EMAIL ?? "";
  const tenant = env.CHAT_E2E_TENANT ?? "";
  const password = env.CHAT_E2E_PASSWORD ?? "";
  const missing = [
    ["CHAT_E2E_EMAIL", email],
    ["CHAT_E2E_TENANT", tenant],
    ["CHAT_E2E_PASSWORD", password],
  ]
    .filter(([, value]) => value === "")
    .map(([name]) => name);
  return missing.length > 0 ? { ok: false, missing } : { ok: true, creds: { email, tenant, password } };
}

/** Names only: the value of a proxy variable can hold a password. */
export function proxyVariablesSet(env: Env): string[] {
  return PROXY_VARIABLES.filter((name) => (env[name] ?? "") !== "");
}

// ── output ───────────────────────────────────────────────────────────────────────────────────────────

/** Untrusted text for a terminal: no control, format (bidi, zero width) or private-use character except the line break. */
export function sanitizeForTerminal(text: string): string {
  return text.replace(/[^\P{C}\n]/gu, "");
}

/**
 * The one way out for every line. It cleans the line first (so a secret cannot hide behind control characters)
 * and then hides every secret. The list can grow while the probe runs (the token is added after the login).
 */
export function makePrinter(sink: (line: string) => void, secrets: string[]): (line: string) => void {
  return (line) => {
    let text = sanitizeForTerminal(line);
    for (const secret of secrets) {
      if (secret.length >= MIN_SECRET_CHARS) text = text.split(secret).join("[hidden]");
    }
    sink(text);
  };
}

const safeWord = (value: unknown): string => (typeof value === "string" && /^[a-z][a-z0-9_]{0,31}$/.test(value) ? value : "other");
const safeCode = (value: unknown): string => (typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : "unparsed");
const num = (value: unknown): string => (typeof value === "number" && Number.isFinite(value) ? String(Math.round(value)) : "?");

// ── saving ───────────────────────────────────────────────────────────────────────────────────────────

/** The real path of the deepest part that exists, with the missing rest appended (so a link cannot hide the repo). */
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

export function resolveSaveTarget(args: ProbeArgs, repoRoot: string, tmpDir: string): { ok: true; dir: string; file: string } | Refusal {
  const dir = path.resolve(args.saveDir ?? tmpDir);
  if (isInside(realish(dir), realish(repoRoot))) return { ok: false, reason: "--save-dir is inside the repository; samples are saved outside it." };
  const file = path.join(dir, `${args.label}.sse.txt`);
  if (fs.existsSync(file)) return { ok: false, reason: "the file to save already exists; pick another --label or remove it." };
  return { ok: true, dir, file };
}

/** Taps the body of an event-stream answer and keeps its bytes, without changing what the client reads. */
function captureStreamBytes(inner: typeof fetch) {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const wrapped = async (url: string, init: RequestInit): Promise<Response> => {
    const response = await inner(url, init);
    const type = response.headers.get("content-type") ?? "";
    if (response.status !== 200 || !/^\s*text\/event-stream/i.test(type) || !response.body) return response;
    const tap = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (total + chunk.length <= MAX_SAVED_BYTES) {
          chunks.push(chunk);
          total += chunk.length;
        }
        controller.enqueue(chunk);
      },
    });
    return new Response(response.body.pipeThrough(tap), { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  return {
    fetch: wrapped,
    text(): string {
      const bytes = new Uint8Array(total);
      let at = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
      }
      return new TextDecoder("utf-8").decode(bytes);
    },
  };
}

// ── the run ──────────────────────────────────────────────────────────────────────────────────────────

export interface ProbeRunOptions {
  argv: string[];
  env: Env;
  fetch: typeof fetch;
  out: (line: string) => void;
  err: (line: string) => void;
  now: () => number;
  scheduler: Scheduler;
  newRequestId: () => string;
  /** The repository root: nothing is saved inside it. */
  repoRoot: string;
  /** Where --save writes when --save-dir is not given. */
  tmpDir: string;
  /** Lets the caller wire Ctrl-C to the abort of the running stream. */
  registerAbort?: (abort: () => void) => void;
  /** Only for scripts/sse_check.ts, after its own checks and the owner's confirmation: the one exact host (with port) that may be used. */
  remoteHost?: string;
}

class ProbeStop extends Error {}

async function readJson(response: Response): Promise<unknown> {
  try {
    const text = await response.text();
    return text.length <= MAX_JSON_CHARS ? (JSON.parse(text) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

/** "what: HTTP 401 code=invalid_credentials". Only a status and a code-shaped word; never the message. */
async function describeFailure(what: string, response: Response): Promise<string> {
  const data = await readJson(response);
  const detail = typeof data === "object" && data !== null ? (data as { detail?: unknown }).detail : undefined;
  let code = "unparsed";
  if (Array.isArray(detail)) code = "validation";
  else if (typeof detail === "object" && detail !== null) code = safeCode((detail as { code?: unknown }).code);
  return `${what}: HTTP ${response.status} code=${code}`;
}

function describeEvent(event: ChatSseEvent, at: number, tokens: { count: number; first: number | null; last: number }): string | null {
  switch (event.name) {
    case "meta":
      return `+${at} ms  meta route=${safeWord(event.data.route)} language=${safeWord(event.data.language)}`;
    case "token": {
      tokens.count += 1;
      tokens.last = at;
      if (tokens.first === null) {
        tokens.first = at;
        return `+${at} ms  token (first)`;
      }
      return null;
    }
    case "replace":
      return `+${at} ms  replace outcome=${safeWord(event.data.outcome)}`;
    case "citations":
      return `+${at} ms  citations count=${event.data.items.length}`;
    case "error":
      return `+${at} ms  error code=${mapChatStreamError(event.data.code).code} partial=${event.data.partial}`;
    case "done": {
      const usage = event.data.usage;
      const lat = event.data.latency_ms;
      return `+${at} ms  done outcome=${safeWord(event.data.outcome)} partial=${event.data.partial} usage=${num(usage.prompt_tokens)}+${num(usage.completion_tokens)}${usage.estimated ? " (estimated)" : ""} server_first_token=${num(lat.first_token)} ms server_total=${num(lat.total)} ms`;
    }
  }
}

function describeResult(result: StreamResult): string {
  switch (result.kind) {
    case "finished":
      return `finished outcome=${safeWord(result.outcome)} partial=${result.partial}`;
    case "server_error":
      return `server_error code=${result.error.code} partial=${result.partial}`;
    case "http_error": {
      const wait = result.error.retryAfterSeconds !== undefined ? ` retry_after=${result.error.retryAfterSeconds}s` : "";
      return `http_error status=${result.status} code=${result.error.code}${wait}`;
    }
    case "interrupted":
      return `interrupted reason=${result.reason}`;
    case "protocol_error":
      return `protocol_error code=${safeWord(result.code)}`;
    case "invalid_input":
      return `invalid_input code=${result.error.code}`;
    default:
      return result.kind;
  }
}

export async function runProbe(o: ProbeRunOptions): Promise<number> {
  const refuse = (reason: string): number => {
    o.err(`stream_probe refuses: ${reason}`); // every reason is a fixed text or a list of variable names
    return 2;
  };

  const parsed = parseProbeArgs(o.argv, o.remoteHost);
  if (!parsed.ok) return refuse(parsed.reason);
  const args = parsed.args;

  const proxies = proxyVariablesSet(o.env);
  if (proxies.length > 0) return refuse(`unset ${proxies.join(", ")}: a password must not go through a proxy.`);

  const credentials = readCredentials(o.env);
  if (!credentials.ok) return refuse(`set ${credentials.missing.join(", ")}.`);
  const creds = credentials.creds;

  let saveTarget: { dir: string; file: string } | null = null;
  if (args.save) {
    const target = resolveSaveTarget(args, o.repoRoot, o.tmpDir);
    if (!target.ok) return refuse(target.reason);
    saveTarget = target;
  }

  const secrets: string[] = [creds.password];
  const say = makePrinter(o.out, secrets);
  const sayErr = makePrinter(o.err, secrets);
  const origin = args.baseUrl;

  const call = async (path: string, init: RequestInit): Promise<Response> => {
    try {
      // redirect: "manual": a 3xx comes back as an answer and is never followed, so a token or password cannot leave.
      return await o.fetch(`${origin}${path}`, { ...init, redirect: "manual", signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    } catch {
      // The text of the exception can hold a URL or a header: only a fixed line goes out.
      throw new ProbeStop(`cannot reach the API at ${origin}: is it running?`);
    }
  };

  let exitCode = 1;
  try {
    // 1. login
    const login = await call("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email: creds.email, password: creds.password, tenant_slug: creds.tenant }),
    });
    if (login.status !== 200) throw new ProbeStop(await describeFailure("login failed", login));
    const loginData = await readJson(login);
    const token = typeof loginData === "object" && loginData !== null ? (loginData as { access_token?: unknown }).access_token : undefined;
    if (typeof token !== "string" || token === "") throw new ProbeStop("login failed: the answer is not the expected JSON");
    secrets.push(token);
    say(`Logged in (tenant ${safeWord(creds.tenant)}).`);

    const authHeaders = { Authorization: `Bearer ${token}`, Accept: "application/json" };

    // 2. class and subject
    const classesResponse = await call("/api/v1/me/classes", { method: "GET", headers: authHeaders });
    if (classesResponse.status !== 200) throw new ProbeStop(await describeFailure("cannot list the classes", classesResponse));
    const classes = await readJson(classesResponse);
    if (!Array.isArray(classes)) throw new ProbeStop("cannot list the classes: the answer is not the expected JSON");
    const wantClass = (args.classFilter ?? "").toLowerCase();
    const wantSubject = (args.subjectFilter ?? "").toLowerCase();
    let pair: { classId: string; className: string; subjectId: string; subjectName: string } | null = null;
    for (const item of classes as Array<Record<string, unknown>>) {
      if (pair !== null || typeof item !== "object" || item === null) continue;
      if (!String(item.name ?? "").toLowerCase().includes(wantClass)) continue;
      const subjects = Array.isArray(item.subjects) ? (item.subjects as Array<Record<string, unknown>>) : [];
      for (const subject of subjects) {
        if (pair === null && typeof subject === "object" && subject !== null && String(subject.name ?? "").toLowerCase().includes(wantSubject)) {
          pair = { classId: String(item.id), className: String(item.name), subjectId: String(subject.id), subjectName: String(subject.name) };
        }
      }
    }
    if (pair === null) throw new ProbeStop("this account has no class with a subject to ask about (see --class and --subject).");
    say(`Using class '${pair.className}', subject '${pair.subjectName}'.`);

    // 3. one conversation
    const created = await call("/api/v1/chat/conversations", {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ class_id: pair.classId, subject_id: pair.subjectId }),
    });
    if (created.status !== 201) throw new ProbeStop(await describeFailure("cannot start a conversation", created));
    const createdData = await readJson(created);
    const conversationId = typeof createdData === "object" && createdData !== null ? (createdData as { id?: unknown }).id : undefined;
    if (typeof conversationId !== "string" || !UUID_RE.test(conversationId)) throw new ProbeStop("cannot start a conversation: the answer is not the expected JSON");

    // 4. the stream, through the real stream client
    const capture = captureStreamBytes(o.fetch);
    const client = createStreamClient({
      fetch: (url, init) => capture.fetch(url, { ...init, redirect: "manual" }),
      baseUrl: `${origin}/api/v1`,
      getAccessToken: () => token,
      // The probe has no cookie jar: a 401 ends the run as auth_expired.
      refreshAccessToken: () => Promise.reject(new Error("the probe does not refresh")),
      getTenantSlug: () => creds.tenant,
      scheduler: o.scheduler,
      newRequestId: o.newRequestId,
      credentials: "omit",
    });

    const clientRequestId = o.newRequestId();
    const started = o.now();
    const tokens = { count: 0, first: null as number | null, last: 0 };
    let state: TurnState = turnReducer(initialTurnState, { type: "send", clientRequestId });
    say("Sending one question (not printed).");
    const handle = client.startTurn(
      { conversationId, text: args.question, clientRequestId },
      {
        onAction: (action) => {
          state = turnReducer(state, action);
          const at = Math.round(o.now() - started);
          if (action.type === "event") {
            const line = describeEvent(action.event, at, tokens);
            if (line !== null) say(line);
          } else if (action.type === "protocolError") {
            say(`+${at} ms  protocol_error code=${safeWord(action.code)}`);
          }
        },
      },
    );
    o.registerAbort?.(() => handle.abort());
    const result = await handle.result;
    const total = Math.round(o.now() - started);

    if (tokens.count > 0) say(`tokens: ${tokens.count} events (first +${tokens.first} ms, last +${tokens.last} ms)`);
    say(`result: ${describeResult(result)} request_id=${result.requestId ?? "-"} total=${total} ms`);
    if (result.kind === "finished" || result.kind === "server_error") {
      say(`state: phase=${state.phase} replaced=${state.replaced} citations=${state.citations.length} language=${state.language ?? "-"}`);
    }
    if (args.showText && state.text !== "") {
      say("answer text (untrusted):");
      say(state.text);
    }

    // 5. save the raw wire text
    if (saveTarget !== null) {
      const wire = capture.text();
      if (wire === "") {
        say("nothing saved: the answer was not an event stream.");
      } else {
        try {
          fs.mkdirSync(saveTarget.dir, { recursive: true });
          fs.writeFileSync(saveTarget.file, `${SAMPLE_LINE}\n${wire}`, { flag: "wx" });
          say(`saved the raw stream to ${saveTarget.file} (demo data only)`);
        } catch {
          throw new ProbeStop("could not save the stream file.");
        }
      }
    }
    exitCode = result.kind === "finished" ? 0 : 1;
  } catch (stop) {
    sayErr(stop instanceof ProbeStop ? `Stopping: ${stop.message}` : "Stopping: an unexpected error.");
  }
  return exitCode;
}

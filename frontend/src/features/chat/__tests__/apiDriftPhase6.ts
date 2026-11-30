// Helper for the phase 6 API drift guard (not a test itself). It reads docs/api/phase6.md as TEXT and the
// frontend's own modules, and returns plain sentences that say WHAT drifted. No network, no backend files:
// the checked-in doc is the only source of truth. Same idea as features/documents/__tests__/apiDriftCheck.ts.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import axios, { type AxiosResponse, type InternalAxiosRequestConfig } from "axios";
import { createChatApi, buildMessageBody, QUESTION_MAX_CHARS, FEEDBACK_COMMENT_MAX_CHARS } from "../api/chatApi.ts";
import * as rest from "../api/chatRestSchemas.ts";
import { CHAT_ERROR_TABLE } from "../errors/chatErrors.ts";

const here = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DOC_PATH = path.resolve(here, "../../../../../docs/api/phase6.md");

/** Documented routes this step does not call, each with the reason. Key: "METHOD /path-without-/api/v1". */
export const ROUTES_NOT_USED_BY_CLIENT: Record<string, string> = {
  "POST /chat/conversations/{}/messages": "the answer stream is a fetch call (step 6b-3), not an axios call",
  "GET /admin/chat/settings": "no tenant admin settings screen in the chat frontend yet",
  "PATCH /admin/chat/settings": "no tenant admin settings screen in the chat frontend yet",
};

/** Documented examples this step does not check against a schema, each with the reason. */
export const EXAMPLES_NOT_CHECKED: Record<string, string> = {
  ChatSettingsResponse: "tenant admin settings have no client yet",
  ChatSettingsUpdateRequest: "tenant admin settings have no client yet",
};

export function readDoc(docPath: string = process.env.PHASE6_API_DOC ?? DEFAULT_DOC_PATH): string {
  if (!fs.existsSync(docPath)) {
    throw new Error(`DRIFT GUARD cannot run: the API doc was not found at ${docPath}. The checkout must include docs/api/phase6.md.`);
  }
  return fs.readFileSync(docPath, "utf8");
}

/** Text from the heading that matches `heading` to the next heading of the same or a higher level. */
export function section(doc: string, heading: RegExp): string {
  const lines = doc.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{1,6} /.test(l) && heading.test(l));
  if (start < 0) throw new Error(`DRIFT GUARD: the doc has no section matching ${heading}. The doc layout changed.`);
  const level = /^(#+)/.exec(lines[start])![1].length;
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const m = /^(#+) /.exec(lines[i]);
    if (m && m[1].length <= level) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}

function splitCells(row: string): string[] {
  return row.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim());
}

/** Rows of the first table of a section (header and separator rows removed). */
function tableRows(text: string): string[][] {
  const rows: string[][] = [];
  let started = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().startsWith("|")) {
      started = true;
      const cells = splitCells(line);
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      rows.push(cells);
    } else if (started) break;
  }
  return rows.slice(1); // drop the header row
}

const backticked = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

export function normalizePath(p: string): string {
  return p
    .replace(/^\/api\/v1/, "")
    .replace(/\$\{[^}]*\}/g, "{}")
    .replace(/\{[^}]*\}/g, "{}")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "{}");
}

export function docRoutes(doc: string): string[] {
  const keys: string[] = [];
  for (const cells of tableRows(section(doc, /^## 2\./))) {
    for (const token of backticked(cells[0] ?? "")) {
      const m = /^(GET|POST|PUT|PATCH|DELETE) (\/\S+)$/.exec(token);
      if (m) keys.push(`${m[1]} ${normalizePath(m[2])}`);
    }
  }
  return keys;
}

export interface DocErrorCode {
  code: string;
  http?: number;
  retry: boolean;
}

/** Section 5.1: first table. Columns: code, HTTP, where, message, extra fields. */
export function docHttpErrors(doc: string): DocErrorCode[] {
  const out: DocErrorCode[] = [];
  for (const cells of tableRows(section(doc, /^### 5\.1/))) {
    const code = backticked(cells[0] ?? "").find((t) => /^[a-z][a-z0-9_]*$/.test(t));
    if (!code) continue;
    out.push({ code, http: Number(cells[1]), retry: backticked(cells[4] ?? "").includes("retry_after_seconds") });
  }
  return out;
}

/** Section 5.2: first table. Columns: code, partial, meaning, message. */
export function docStreamErrors(doc: string): string[] {
  const out: string[] = [];
  for (const cells of tableRows(section(doc, /^### 5\.2/))) {
    const code = backticked(cells[0] ?? "").find((t) => /^[a-z][a-z0-9_]*$/.test(t));
    if (code) out.push(code);
  }
  return out;
}

export function docExamples(doc: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of doc.matchAll(/<!-- example: (\w+) -->\s*```json\r?\n([\s\S]*?)```/g)) out[m[1]] = JSON.parse(m[2]);
  return out;
}

export function docLimits(doc: string): { questionChars: number | null; commentChars: number | null } {
  const rows = tableRows(section(doc, /^## 6\./));
  const find = (re: RegExp): number | null => {
    const row = rows.find((c) => re.test(c[0] ?? ""));
    const n = /^\s*(\d[\d,]*)/.exec(row?.[1] ?? "");
    return n ? Number(n[1].replace(/,/g, "")) : null;
  };
  return { questionChars: find(/^Characters of a question/), commentChars: find(/^Characters of a feedback comment/) };
}

// ---------- what the code does ----------

export interface Recorded {
  routes: string[];
  bodies: Record<string, Record<string, unknown>>;
}

const U1 = "6f84fb23-8299-4628-a686-20fbb42514cd";
const U2 = "d64c4fcf-6a6b-4e8d-81ed-a9005d53fb73";
const U3 = "a2213644-6662-4db9-8d0a-637096f300eb";

/** Runs every client function once against a fake adapter and records "METHOD /path" and the request bodies. */
export async function recordClientCalls(): Promise<Recorded> {
  const routes: string[] = [];
  const bodies: Recorded["bodies"] = {};
  const client = axios.create({
    baseURL: "/api/v1",
    adapter: async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
      const method = (config.method ?? "").toUpperCase();
      const key = `${method} ${normalizePath(config.url ?? "")}`;
      routes.push(key);
      if (typeof config.data === "string" && config.data) bodies[key] = JSON.parse(config.data) as Record<string, unknown>;
      // Any answer is fine here: the functions only need to get as far as sending the request.
      return { data: null, status: 200, statusText: "OK", headers: {}, config };
    },
  });
  const api = createChatApi(client);
  const ignore = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch {
      // The fake answer fails validation; the request was already recorded.
    }
  };
  await ignore(api.createConversation({ class_id: U2, subject_id: U3 }));
  await ignore(api.listConversations());
  await ignore(api.getConversation(U1));
  await ignore(api.deleteConversation(U1));
  await ignore(api.listMessages(U1));
  await ignore(api.putFeedback(U1, { rating: "up", comment: "x" }));
  await ignore(api.deleteFeedback(U1));
  bodies["POST /chat/conversations/{}/messages"] = buildMessageBody("hello", U1);
  return { routes, bodies };
}

// ---------- the comparison ----------

const SCHEMA_FOR_EXAMPLE: Record<string, unknown> = {
  ConversationResponse: rest.ConversationSchema,
  ConversationListResponse: rest.ConversationListSchema,
  MessageListResponse: rest.MessageListSchema,
  FeedbackResponse: rest.FeedbackSchema,
};
const BODY_FOR_EXAMPLE: Record<string, string> = {
  ConversationCreateRequest: "POST /chat/conversations",
  FeedbackRequest: "PUT /chat/messages/{}/feedback",
  MessageCreateRequest: "POST /chat/conversations/{}/messages",
};

interface ZodLike {
  safeParse: (v: unknown) => { success: boolean };
  shape?: Record<string, ZodLike>;
  element?: ZodLike;
  unwrap?: () => ZodLike;
}

/** Keys of `value` that the schema does not declare (the schema would strip them silently). */
export function undeclaredKeys(schema: ZodLike, value: unknown, at = ""): string[] {
  let s = schema;
  while (!s.shape && !s.element && typeof s.unwrap === "function") s = s.unwrap();
  const out: string[] = [];
  if (s.shape && value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (!(k in s.shape)) out.push(`${at}${k}`);
      else out.push(...undeclaredKeys(s.shape[k], v, `${at}${k}.`));
    }
  } else if (s.element && Array.isArray(value)) {
    value.forEach((v) => out.push(...undeclaredKeys(s.element!, v, `${at}[].`)));
  }
  return [...new Set(out)];
}

export async function collectDrift(doc: string): Promise<string[]> {
  const drift: string[] = [];
  const rec = await recordClientCalls();

  // 1. Routes, both ways.
  const documented = docRoutes(doc);
  const called = new Set(rec.routes);
  for (const r of documented) {
    if (!called.has(r) && !(r in ROUTES_NOT_USED_BY_CLIENT)) drift.push(`doc route "${r}" is not called by the client and has no exemption`);
  }
  for (const r of called) if (!documented.includes(r)) drift.push(`client calls "${r}" which the doc does not list`);
  for (const r of Object.keys(ROUTES_NOT_USED_BY_CLIENT)) {
    if (!documented.includes(r)) drift.push(`exemption "${r}" is not a documented route (stale)`);
    if (called.has(r)) drift.push(`exemption "${r}" is called by the client (stale)`);
  }

  // 2. HTTP error codes, both ways, with status and the retry field.
  const entries = Object.entries(CHAT_ERROR_TABLE);
  const httpDoc = docHttpErrors(doc);
  for (const d of httpDoc) {
    const m = CHAT_ERROR_TABLE[d.code];
    if (!m || m.http === undefined) {
      drift.push(`doc HTTP code "${d.code}" is unknown to the error table`);
      continue;
    }
    if (m.http !== d.http) drift.push(`HTTP code "${d.code}": doc says ${d.http}, table says ${m.http}`);
    if (Boolean(m.retry) !== d.retry) drift.push(`HTTP code "${d.code}": retry_after_seconds is ${d.retry ? "" : "not "}documented but the table disagrees`);
  }
  for (const [code, m] of entries) {
    if (m.http !== undefined && !httpDoc.some((d) => d.code === code)) drift.push(`table HTTP code "${code}" is not in doc section 5.1`);
  }

  // 3. Stream error codes, both ways.
  const streamDoc = docStreamErrors(doc);
  for (const code of streamDoc) {
    if (!CHAT_ERROR_TABLE[code]?.stream) drift.push(`doc stream code "${code}" is unknown to the error table`);
  }
  for (const [code, m] of entries) {
    if (m.stream && !streamDoc.includes(code)) drift.push(`table stream code "${code}" is not in doc section 5.2`);
  }

  // 4. Examples: response examples parse and declare every key; request bodies have the documented keys.
  const examples = docExamples(doc);
  for (const [name, example] of Object.entries(examples)) {
    const schema = SCHEMA_FOR_EXAMPLE[name] as ZodLike | undefined;
    const bodyKey = BODY_FOR_EXAMPLE[name];
    if (schema) {
      if (!schema.safeParse(example).success) drift.push(`doc example ${name} does not parse with our schema`);
      for (const k of undeclaredKeys(schema, example)) drift.push(`doc example ${name} has "${k}" which our schema does not declare`);
    } else if (bodyKey) {
      const sent = Object.keys(rec.bodies[bodyKey] ?? {}).sort().join(",");
      const documentedKeys = Object.keys(example as object).sort().join(",");
      if (sent !== documentedKeys) drift.push(`request ${name}: the client sends {${sent}} but the doc shows {${documentedKeys}}`);
    } else if (!(name in EXAMPLES_NOT_CHECKED)) {
      drift.push(`doc example ${name} is neither checked nor exempt`);
    }
  }
  for (const name of [...Object.keys(SCHEMA_FOR_EXAMPLE), ...Object.keys(BODY_FOR_EXAMPLE)]) {
    if (!(name in examples)) drift.push(`expected doc example ${name} is missing`);
  }

  // 5. Limits.
  const limits = docLimits(doc);
  if (limits.questionChars !== QUESTION_MAX_CHARS) drift.push(`question limit: doc ${limits.questionChars}, code ${QUESTION_MAX_CHARS}`);
  if (limits.commentChars !== FEEDBACK_COMMENT_MAX_CHARS) drift.push(`comment limit: doc ${limits.commentChars}, code ${FEEDBACK_COMMENT_MAX_CHARS}`);

  return drift;
}

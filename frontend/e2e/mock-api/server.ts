// A mock of the backend API for the browser end-to-end tests (step 6b-12b). Node's own http module only, no dependency.
//  - Bound to 127.0.0.1. It holds fake data only (data.ts) and plays the committed real stream fixtures (streams.ts).
//  - Every route it does not know answers 501 and is written to the "unmocked" list, which every test checks at the end, so a test
//    cannot pass because a route is missing.
//  - The tests steer it through /__mock/* (reset, queue a plan for the next question, read the request log).
// Start: node --experimental-strip-types e2e/mock-api/server.ts   (Playwright's webServer does this; the port is MOCK_API_PORT).
import http from "node:http";
import { BRANDING, CLASSES, MOCK_PASSWORD, USERS, classesFor, makeToken, userByEmail, userFromAuthorization, type MockUser, type UserKey } from "./data.ts";
import { blocksOf, factsOf, playStream, type Block, type Plan, type StreamName } from "./streams.ts";

const PORT = Number(process.env.MOCK_API_PORT ?? "8199");
const HOST = "127.0.0.1";
const API = "/api/v1";
const COOKIE = "mock_refresh";

interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  created_at: string;
  route: string | null;
  outcome: string | null;
  language: string | null;
  citations: unknown[];
  feedback: { rating: "up" | "down"; comment: string | null; updated_at: string } | null;
  partial: boolean;
}
interface Conversation {
  id: string;
  classId: string;
  subjectId: string;
  title: string | null;
  createdAt: string;
  lastAt: string;
  messages: Message[];
  requestIds: Map<string, string>;
}
interface LogEntry {
  n: number;
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  user: string | null;
  status: number;
}

let counter = 0;
let conversations = new Map<UserKey, Conversation[]>();
let plans: Plan[] = [];
let defaultPlan: Plan = {};
let log: LogEntry[] = [];
let unmocked: string[] = [];

const fakeId = (kind: number): string => `00000000-0000-4000-8000-${String(kind).padStart(4, "0")}${String((counter += 1)).padStart(8, "0")}`;
const iso = (offsetMs = 0): string => new Date(Date.now() + offsetMs).toISOString();

function seedMessage(role: "user" | "assistant", content: string, extra: Partial<Message> = {}, ageMs = 0): Message {
  return { id: fakeId(9), role, content, created_at: iso(-ageMs), route: role === "assistant" ? "rag" : null, outcome: role === "assistant" ? "answered" : null, language: role === "assistant" ? "en" : null, citations: [], feedback: null, partial: false, ...extra };
}

function seedConversation(user: UserKey, title: string, answerFrom: StreamName, ageMs: number): Conversation {
  const facts = factsOf(blocksOf(answerFrom));
  const cls = CLASSES[0];
  const conv: Conversation = {
    id: fakeId(8),
    classId: cls.id,
    subjectId: cls.subjects[0].id,
    title,
    createdAt: iso(-ageMs),
    lastAt: iso(-ageMs),
    messages: [seedMessage("user", title, {}, ageMs), seedMessage("assistant", facts.text, { outcome: facts.outcome, citations: facts.citations }, ageMs)],
    requestIds: new Map(),
  };
  const list = conversations.get(user) ?? [];
  list.push(conv);
  conversations.set(user, list);
  return conv;
}

function resetState(): void {
  counter = 0;
  conversations = new Map();
  plans = [];
  defaultPlan = {};
  log = [];
  unmocked = [];
  seedConversation("student", "What is encapsulation?", "answered_en", 3 * 3600_000);
  seedConversation("student", "A question the notes do not cover", "refused_by_model_en", 5 * 3600_000);
  seedConversation("student2", "Private question of the second student", "answered_en", 2 * 3600_000);
}
resetState();

// ---- helpers ----

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string | string[]> = {}): void {
  const text = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(status === 204 ? undefined : text);
}

const detail = (code: string, message: string, extra: Record<string, unknown> = {}) => ({ detail: { code, message, ...extra } });

function cookieValue(req: http.IncomingMessage): string | null {
  const raw = req.headers.cookie ?? "";
  for (const part of raw.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) return rest.join("=");
  }
  return null;
}

const cookieHeader = (value: string | null): string => (value === null ? `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` : `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax`);

function titleOf(question: string): string {
  const clean = question.replace(/\s+/g, " ").trim();
  return clean.length > 80 ? `${clean.slice(0, 79)}…` : clean;
}

const publicConversation = (conv: Conversation) => {
  const cls = CLASSES.find((c) => c.id === conv.classId);
  const subject = cls?.subjects.find((s) => s.id === conv.subjectId) ?? null;
  return {
    id: conv.id,
    class: { id: conv.classId, name: cls?.name ?? "Class" },
    subject: subject ? { id: subject.id, name: subject.name } : null,
    title: conv.title,
    created_at: conv.createdAt,
    last_message_at: conv.lastAt,
    message_count: conv.messages.length,
  };
};

function ownConversation(user: MockUser, id: string): Conversation | null {
  return (conversations.get(user.key) ?? []).find((c) => c.id === id) ?? null;
}

// ---- the handlers ----

type Ctx = { req: http.IncomingMessage; res: http.ServerResponse; url: URL; body: unknown; user: MockUser | null; params: string[] };
type Handler = (ctx: Ctx) => Promise<number> | number;

function needUser(ctx: Ctx): MockUser | null {
  if (ctx.user !== null) return ctx.user;
  sendJson(ctx.res, 401, detail("invalid_token", "MOCK: no valid fake token"));
  return null;
}

const login: Handler = (ctx) => {
  const body = (ctx.body ?? {}) as { email?: unknown; password?: unknown };
  const user = userByEmail(body.email);
  if (user === null || body.password !== MOCK_PASSWORD) return send(ctx, 401, detail("invalid_credentials", "MOCK: wrong e-mail or password"));
  const token = makeToken(user, Math.floor(Date.now() / 1000));
  return send(ctx, 200, { access_token: token, token_type: "bearer", user_id: user.id, is_admin: user.isAdmin }, { "Set-Cookie": cookieHeader(user.key) });
};

function send(ctx: Ctx, status: number, body?: unknown, headers: Record<string, string | string[]> = {}): number {
  sendJson(ctx.res, status, body, headers);
  return status;
}

const refresh: Handler = (ctx) => {
  const key = cookieValue(ctx.req) as UserKey | null;
  const user = key !== null && key in USERS ? USERS[key] : null;
  if (user === null) return send(ctx, 401, detail("invalid_token", "MOCK: no refresh cookie"));
  return send(ctx, 200, { access_token: makeToken(user, Math.floor(Date.now() / 1000)), token_type: "bearer" });
};

const logout: Handler = (ctx) => send(ctx, 200, { message: "logged out" }, { "Set-Cookie": cookieHeader(null) });

/** A handler that needs a signed-in user (401 otherwise). */
function authed(handler: Handler): Handler {
  return (ctx) => (needUser(ctx) === null ? 401 : handler(ctx));
}

const myClasses: Handler = (ctx) => {
  const user = needUser(ctx);
  if (!user) return 401;
  return send(ctx, 200, classesFor(user));
};

const createConversation: Handler = (ctx) => {
  const user = needUser(ctx);
  if (!user) return 401;
  const body = (ctx.body ?? {}) as { class_id?: string; subject_id?: string };
  const cls = classesFor(user).find((c) => c.id === body.class_id);
  const subject = cls?.subjects.find((s) => s.id === body.subject_id);
  if (!cls || !subject) return send(ctx, 404, detail("not_found", "MOCK: not found"));
  const now = iso();
  const conv: Conversation = { id: fakeId(8), classId: cls.id, subjectId: subject.id, title: null, createdAt: now, lastAt: now, messages: [], requestIds: new Map() };
  conversations.set(user.key, [...(conversations.get(user.key) ?? []), conv]);
  return send(ctx, 201, publicConversation(conv));
};

const listConversations: Handler = (ctx) => {
  const user = needUser(ctx);
  if (!user) return 401;
  const limit = Math.min(50, Math.max(1, Number(ctx.url.searchParams.get("limit") ?? "20")));
  const rows = [...(conversations.get(user.key) ?? [])].sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  return send(ctx, 200, { items: rows.slice(0, limit).map(publicConversation), next_cursor: null });
};

const getConversation: Handler = (ctx) => {
  const user = needUser(ctx);
  if (!user) return 401;
  const conv = ownConversation(user, ctx.params[0]);
  return conv ? send(ctx, 200, publicConversation(conv)) : send(ctx, 404, detail("not_found", "MOCK: not found"));
};

const deleteConversation: Handler = (ctx) => {
  const user = needUser(ctx);
  if (!user) return 401;
  const conv = ownConversation(user, ctx.params[0]);
  if (!conv) return send(ctx, 404, detail("not_found", "MOCK: not found"));
  conversations.set(user.key, (conversations.get(user.key) ?? []).filter((c) => c !== conv));
  return send(ctx, 204);
};

const listMessages: Handler = (ctx) => {
  const user = needUser(ctx);
  if (!user) return 401;
  const conv = ownConversation(user, ctx.params[0]);
  if (!conv) return send(ctx, 404, detail("not_found", "MOCK: not found"));
  return send(ctx, 200, { items: conv.messages, has_more: false });
};

const putFeedback: Handler = (ctx) => {
  const user = needUser(ctx);
  if (!user) return 401;
  const body = (ctx.body ?? {}) as { rating?: "up" | "down"; comment?: string | null };
  for (const conv of conversations.get(user.key) ?? []) {
    const msg = conv.messages.find((m) => m.id === ctx.params[0] && m.role === "assistant");
    if (msg && (body.rating === "up" || body.rating === "down")) {
      msg.feedback = { rating: body.rating, comment: body.comment ?? null, updated_at: iso() };
      return send(ctx, 200, msg.feedback);
    }
  }
  return send(ctx, 404, detail("not_found", "MOCK: not found"));
};

const deleteFeedback: Handler = (ctx) => {
  const user = needUser(ctx);
  if (!user) return 401;
  for (const conv of conversations.get(user.key) ?? []) {
    const msg = conv.messages.find((m) => m.id === ctx.params[0]);
    if (msg) {
      msg.feedback = null;
      return send(ctx, 204);
    }
  }
  return send(ctx, 404, detail("not_found", "MOCK: not found"));
};

const postMessage: Handler = async (ctx) => {
  const user = needUser(ctx);
  if (!user) return 401;
  const conv = ownConversation(user, ctx.params[0]);
  if (!conv) return send(ctx, 404, detail("not_found", "MOCK: not found"));
  const body = (ctx.body ?? {}) as { content?: unknown; client_request_id?: unknown };
  if (typeof body.content !== "string" || body.content.trim() === "" || typeof body.client_request_id !== "string") return send(ctx, 422, detail("invalid_message", "MOCK: bad body"));
  const requestId = body.client_request_id;
  const earlier = conv.requestIds.get(requestId);
  if (earlier !== undefined) return send(ctx, 409, detail("duplicate_request", "MOCK: duplicate", { message_id: earlier, outcome: "answered" }));

  const plan: Plan = { ...defaultPlan, ...(plans.shift() ?? {}) };
  if (plan.http) {
    const extra: Record<string, unknown> = plan.http.retry_after_seconds === undefined ? {} : { retry_after_seconds: plan.http.retry_after_seconds };
    const headers: Record<string, string> = plan.http.header && plan.http.retry_after_seconds !== undefined ? { "Retry-After": String(plan.http.retry_after_seconds) } : {};
    return send(ctx, plan.http.status, detail(plan.http.code, "CANARY-7f3a-technical-message: a server text that must never reach the screen", extra), headers);
  }

  const blocks = blocksOf(plan.stream ?? "answered_en");
  const userMessage: Message = { id: fakeId(7), role: "user", content: body.content.trim(), created_at: iso(), route: null, outcome: null, language: null, citations: [], feedback: null, partial: false };
  const answerId = fakeId(6);
  conv.messages.push(userMessage);
  conv.requestIds.set(requestId, answerId);
  if (conv.title === null) conv.title = titleOf(userMessage.content);
  conv.lastAt = iso();

  // The stored answer: what the server keeps once the stream is over (or stuck). Written once.
  let stored = false;
  const store = (written: Block[], completed: boolean): void => {
    if (stored) return;
    stored = true;
    const facts = factsOf(written);
    const answer: Message = { id: answerId, role: "assistant", content: facts.text, created_at: iso(), route: "rag", outcome: facts.outcome ?? "answered", language: "en", citations: facts.citations, feedback: null, partial: false };
    if (completed) {
      if (facts.errorCode !== null) answer.outcome = "error";
    } else if (plan.cutAfter !== undefined || plan.stallAfter !== undefined) {
      if ((plan.storedAfterCut ?? "interrupted") === "pending") {
        answer.outcome = "pending";
        answer.content = "";
        answer.citations = [];
      } else {
        answer.outcome = "interrupted";
        answer.partial = true;
      }
    } else {
      answer.outcome = "cancelled";
      answer.partial = true;
    }
    conv.messages.push(answer);
    conv.lastAt = iso();
  };
  const result = await playStream(ctx.res, ctx.req, blocks, plan, { messageId: answerId, userMessageId: userMessage.id }, (written) => store(written, false));
  store(result.written, result.completed);
  return 200;
};

// ---- the table: anything not listed here is a 501 ----

interface Route {
  method: string;
  pattern: RegExp;
  handler: Handler;
}
const UUID = "([0-9a-f-]{36})";
const ROUTES: Route[] = [
  { method: "GET", pattern: /^\/public\/branding$/, handler: (ctx) => send(ctx, 200, BRANDING) },
  { method: "POST", pattern: /^\/auth\/login$/, handler: login },
  { method: "POST", pattern: /^\/auth\/refresh$/, handler: refresh },
  { method: "POST", pattern: /^\/auth\/logout$/, handler: logout },
  { method: "GET", pattern: /^\/me\/classes$/, handler: myClasses },
  // The landing pages of the teacher and the tenant admin ask for these. Empty and calm: the flows only need the page to load.
  { method: "GET", pattern: /^\/me\/next-lecture$/, handler: authed((ctx) => send(ctx, 200, { status: "no_timetable", message: "No timetable has been published yet.", current_lecture: null, next_lecture: null, tenant_timezone: "Asia/Kolkata" })) },
  { method: "GET", pattern: /^\/classes$/, handler: authed((ctx) => send(ctx, 200, { items: [], total: 0 })) },
  { method: "GET", pattern: /^\/admin\/users$/, handler: authed((ctx) => send(ctx, 200, { items: [], total: 0 })) },
  { method: "GET", pattern: /^\/admin\/pending-approvals$/, handler: authed((ctx) => send(ctx, 200, { items: [], total: 0 })) },
  { method: "GET", pattern: /^\/admin\/settings\/registration-mode$/, handler: authed((ctx) => send(ctx, 200, { registration_mode: "open" })) },
  { method: "POST", pattern: /^\/chat\/conversations$/, handler: createConversation },
  { method: "GET", pattern: /^\/chat\/conversations$/, handler: listConversations },
  { method: "GET", pattern: new RegExp(`^/chat/conversations/${UUID}$`), handler: getConversation },
  { method: "DELETE", pattern: new RegExp(`^/chat/conversations/${UUID}$`), handler: deleteConversation },
  { method: "GET", pattern: new RegExp(`^/chat/conversations/${UUID}/messages$`), handler: listMessages },
  { method: "POST", pattern: new RegExp(`^/chat/conversations/${UUID}/messages$`), handler: postMessage },
  { method: "PUT", pattern: new RegExp(`^/chat/messages/${UUID}/feedback$`), handler: putFeedback },
  { method: "DELETE", pattern: new RegExp(`^/chat/messages/${UUID}/feedback$`), handler: deleteFeedback },
];

async function control(req: http.IncomingMessage, res: http.ServerResponse, url: URL, body: unknown): Promise<void> {
  const route = url.pathname.slice("/__mock".length);
  if (req.method === "GET" && route === "/health") return sendJson(res, 200, { ok: true });
  if (req.method === "POST" && route === "/reset") {
    resetState();
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === "POST" && route === "/plan") {
    const items = Array.isArray(body) ? (body as Plan[]) : [body as Plan];
    plans.push(...items);
    return sendJson(res, 200, { queued: plans.length });
  }
  if (req.method === "POST" && route === "/default-plan") {
    defaultPlan = (body ?? {}) as Plan;
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === "GET" && route === "/log") return sendJson(res, 200, log);
  if (req.method === "GET" && route === "/unmocked") return sendJson(res, 200, unmocked);
  sendJson(res, 501, { detail: `MOCK: unknown control route ${req.method} ${route}` });
}

const server = http.createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? "/", `http://${HOST}`);
    let raw = "";
    try {
      raw = await readBody(req);
    } catch {
      res.writeHead(413).end();
      return;
    }
    let body: unknown = null;
    if (raw !== "") {
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
    }
    if (url.pathname.startsWith("/__mock/")) return control(req, res, url, body);

    const path = url.pathname.startsWith(API) ? url.pathname.slice(API.length) : null;
    const user = userFromAuthorization(req.headers.authorization);
    const entry: LogEntry = { n: log.length + 1, method: req.method ?? "", path: path ?? url.pathname, query: Object.fromEntries(url.searchParams), body, user: user?.key ?? null, status: 0 };
    log.push(entry);
    res.on("close", () => {
      if (entry.status === 0) entry.status = res.statusCode;
    });

    const hit = path === null ? null : ROUTES.map((r) => ({ r, m: r.method === req.method ? r.pattern.exec(path) : null })).find((x) => x.m !== null);
    if (!hit || !hit.m) {
      const text = `${req.method} ${url.pathname}`;
      unmocked.push(text);
      process.stderr.write(`[mock-api] 501 NOT MOCKED: ${text}\n`);
      entry.status = 501;
      return sendJson(res, 501, { detail: `MOCK: route not implemented: ${text}` });
    }
    try {
      entry.status = await hit.r.handler({ req, res, url, body, user, params: hit.m.slice(1) });
    } catch (err) {
      process.stderr.write(`[mock-api] handler failed: ${(err as Error).message}\n`);
      if (!res.headersSent) sendJson(res, 500, { detail: "MOCK: handler failed" });
      else res.destroy();
      entry.status = 500;
    }
  })();
});

server.listen(PORT, HOST, () => {
  // The real port is read back from the server, so MOCK_API_PORT=0 (a free port, used by the node test) is reported correctly.
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : PORT;
  process.stdout.write(`[mock-api] listening on http://${HOST}:${port}\n`);
});

// Test helpers for the stream client: a fake fetch, a manual scheduler and a controllable response body.
// Not a test file (no .test suffix). Plain TypeScript for node:test: no JSX, no @/ alias, no import.meta.env.
import { createStreamClient, type StreamDeps } from "../stream/streamClient.ts";
import type { StartTurnParams, StreamHandle, StreamResult } from "../stream/streamClient.ts";
import type { TurnAction } from "../turn/types.ts";

export const CONVERSATION_ID = "6f84fb23-8299-4628-a686-20fbb42514cd";
export const REQUEST_ID = "0b6d3f0e-4a47-4e53-9d8f-6c4d7f2d9b11";
export const OTHER_REQUEST_ID = "9c1d3f0e-4a47-4e53-9d8f-6c4d7f2d9b22";
export const BASE_URL = "http://localhost:5173/api/v1";
export const MESSAGE_URL = `${BASE_URL}/chat/conversations/${CONVERSATION_ID}/messages`;

// Canaries: a token and a question that must never show up in a result, an error or any console output.
export const TOKEN_CANARY = "CANARY.token.OLD-aaaa1111";
export const NEW_TOKEN_CANARY = "CANARY.token.NEW-bbbb2222";
export const QUESTION_CANARY = "canary question about zebra quadrants";
export const BODY_CANARY = "CANARY-SERVER-BODY-TEXT-do-not-keep";

// ── scheduler ────────────────────────────────────────────────────────────────────────────────────────

export interface ManualScheduler {
  setTimeout(cb: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** Move virtual time forward, firing due timers in order, letting promises settle after each one. */
  advance(ms: number): Promise<void>;
  pending(): number;
  readonly created: number;
}

/** Fails (instead of hanging) when a turn never ends. Real time, short: a healthy turn ends within a few ticks. */
export function settles<T>(promise: Promise<T>, ms = 2000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("the turn did not end")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export function createScheduler(): ManualScheduler {
  let now = 0;
  let seq = 0;
  const timers = new Map<number, { at: number; cb: () => void }>();
  return {
    setTimeout(cb, ms) {
      seq += 1;
      timers.set(seq, { at: now + ms, cb });
      return seq;
    },
    clearTimeout(handle) {
      timers.delete(handle as number);
    },
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        let nextId = -1;
        let nextAt = Infinity;
        for (const [id, t] of timers) {
          if (t.at <= target && t.at < nextAt) {
            nextAt = t.at;
            nextId = id;
          }
        }
        if (nextId === -1) break;
        const t = timers.get(nextId);
        timers.delete(nextId);
        now = nextAt;
        t?.cb();
        await settle();
      }
      now = target;
      await settle();
    },
    pending: () => timers.size,
    get created() {
      return seq;
    },
  };
}

// ── responses ────────────────────────────────────────────────────────────────────────────────────────

const encoder = new TextEncoder();
export const toBytes = (text: string): Uint8Array => encoder.encode(text);

export interface ControlledBody {
  stream: ReadableStream<Uint8Array>;
  push(chunk: Uint8Array | string): void;
  close(): void;
  fail(): void;
  readonly cancelled: boolean;
  readonly bytesPulled: number;
}

/** A response body the test feeds by hand. When `signal` aborts, the body errors like a real fetch body does. */
export function controlledBody(signal?: AbortSignal | null): ControlledBody {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled = true;
    },
  });
  signal?.addEventListener(
    "abort",
    () => {
      try {
        controller.error(new DOMException("aborted", "AbortError"));
      } catch {
        // already closed or cancelled
      }
    },
    { once: true },
  );
  return {
    stream,
    push(chunk) {
      const bytes = typeof chunk === "string" ? toBytes(chunk) : chunk;
      pulled += bytes.length;
      try {
        controller.enqueue(bytes);
      } catch {
        // closed or cancelled: the test is allowed to push after the client has gone
      }
    },
    close() {
      try {
        controller.close();
      } catch {
        // already closed
      }
    },
    fail() {
      try {
        controller.error(new TypeError("network lost"));
      } catch {
        // already closed
      }
    },
    get cancelled() {
      return cancelled;
    },
    get bytesPulled() {
      return pulled;
    },
  };
}

export const SSE_HEADERS = { "content-type": "text/event-stream; charset=utf-8", "x-request-id": "req-abc-123" };

/** A 200 event-stream response that delivers the given chunks and then ends. */
export function streamResponse(chunks: Array<Uint8Array | string>, headers: Record<string, string> = SSE_HEADERS, signal?: AbortSignal | null): Response {
  const body = controlledBody(signal);
  for (const c of chunks) body.push(c);
  body.close();
  return new Response(body.stream, { status: 200, headers });
}

/** A 200 event-stream response the test keeps open. */
export function openStream(signal?: AbortSignal | null, headers: Record<string, string> = SSE_HEADERS): { response: Response; body: ControlledBody } {
  const body = controlledBody(signal);
  return { response: new Response(body.stream, { status: 200, headers }), body };
}

export function jsonResponse(status: number, data: unknown, headers: Record<string, string> = {}): Response {
  return new Response(typeof data === "string" ? data : JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function detail(code: string, message: string, extra: Record<string, unknown> = {}): { detail: Record<string, unknown> } {
  return { detail: { code, message, ...extra } };
}

// ── fake fetch ───────────────────────────────────────────────────────────────────────────────────────

export interface FetchCall {
  url: string;
  init: RequestInit;
  signal: AbortSignal | null;
  headers: Record<string, string>;
  body: string;
}

export type Responder = (call: FetchCall) => Response | Promise<Response>;

export interface FakeFetch {
  fn: StreamDeps["fetch"];
  calls: FetchCall[];
}

/** One responder per call, in order. A call beyond the list fails the test loudly (it would be a retry loop). */
export function fakeFetch(responders: Responder[]): FakeFetch {
  const calls: FetchCall[] = [];
  const fn: StreamDeps["fetch"] = (url, init) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v;
    const call: FetchCall = { url, init, signal: init.signal ?? null, headers, body: String(init.body ?? "") };
    calls.push(call);
    const responder = responders[calls.length - 1];
    return new Promise<Response>((resolve, reject) => {
      const abort = () => reject(new DOMException("aborted", "AbortError"));
      if (call.signal?.aborted) {
        abort();
        return;
      }
      call.signal?.addEventListener("abort", abort, { once: true });
      if (!responder) {
        reject(new Error(`unexpected fetch call number ${calls.length}`));
        return;
      }
      Promise.resolve()
        .then(() => responder(call))
        .then(resolve, reject);
    });
  };
  return { fn, calls };
}

// ── client under test ────────────────────────────────────────────────────────────────────────────────

export interface Rig {
  deps: StreamDeps;
  fetch: FakeFetch;
  scheduler: ManualScheduler;
  actions: TurnAction[];
  refreshCalls: { count: number };
  start(params?: Partial<StartTurnParams>): StreamHandle;
}

export interface RigOptions {
  responders: Responder[];
  token?: string | null;
  refresh?: () => Promise<string>;
  idSource?: () => string;
  onAction?: (action: TurnAction, rig: Rig) => void;
}

export function makeRig(options: RigOptions): Rig {
  const scheduler = createScheduler();
  const fetch = fakeFetch(options.responders);
  const refreshCalls = { count: 0 };
  const actions: TurnAction[] = [];
  const deps: StreamDeps = {
    fetch: fetch.fn,
    baseUrl: BASE_URL,
    getAccessToken: () => (options.token === undefined ? TOKEN_CANARY : options.token),
    refreshAccessToken: () => {
      refreshCalls.count += 1;
      return (options.refresh ?? (() => Promise.resolve(NEW_TOKEN_CANARY)))();
    },
    getTenantSlug: () => "acme",
    scheduler,
    newRequestId: options.idSource ?? (() => REQUEST_ID),
    credentials: "include",
  };
  const rig: Rig = {
    deps,
    fetch,
    scheduler,
    actions,
    refreshCalls,
    start(params = {}) {
      const client = createStreamClient(deps);
      return client.startTurn(
        { conversationId: CONVERSATION_ID, text: "What is a prop in React?", ...params },
        {
          onAction: (action) => {
            actions.push(action);
            options.onAction?.(action, rig);
          },
        },
      );
    },
  };
  return rig;
}

export async function runToEnd(rig: Rig, params: Partial<StartTurnParams> = {}): Promise<StreamResult> {
  return rig.start(params).result;
}

export const eventNames = (actions: TurnAction[]): string[] => actions.map((a) => (a.type === "event" ? a.event.name : a.type));

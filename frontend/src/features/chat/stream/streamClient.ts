// Stream client for one chat answer: POST .../messages read with fetch (docs/api/phase6.md sections 4 to 9).
//
// Every outside dependency is injected (fetch, base URL, token source, refresh, tenant slug, timers, id source),
// so this file runs in node:test and imports nothing that needs the browser, the build environment or the @/ alias.
// The production wiring is streamClientBinding.ts.
//
// What it does, in short:
//  - one POST with Bearer token, X-Tenant-Slug, JSON body and `Accept: text/event-stream`;
//  - a 2xx event stream is read with a reader, parsed by parseSse and turned into reducer actions, which go to
//    callbacks.onAction as they come (no timer or await between tokens);
//  - a non-2xx answer before the stream is read up to a small cap and mapped by the chat error mapper;
//  - 401 before the stream: ONE refresh, ONE retry with the same client_request_id (nothing was stored), then
//    auth_expired. No loop;
//  - watchdogs: no byte for 30 s, or 70 s in all, ends the turn as interrupted;
//  - abort(): no action is delivered after it, even if bytes were already buffered.
//
// Privacy rules: the question is only in the request body. The result holds codes, numbers and fixed texts of the
// error table, never a server message, a body, a token or an error object. Nothing is logged.
import { buildMessageBody } from "../api/chatApi.ts";
import { ChatInputError } from "../api/chatClientErrors.ts";
import { normalizeOutcome, type Outcome } from "../api/chatSchemas.ts";
import { mapChatHttpError, mapChatStreamError, type ChatErrorInfo } from "../errors/chatErrors.ts";
import { createSseParser } from "../sse/parseSse.ts";
import { sseItemToAction } from "../turn/sseToAction.ts";
import type { TurnAction } from "../turn/types.ts";

/** G17: no byte (a ping counts) for this long and the request is aborted. The server pings every 15 s. */
export const STALL_MS = 30_000;
/** G17: the server cuts a stream at 60 s (contract 4.1); the client gives up at 70 s from the start. */
export const HARD_CAP_MS = 70_000;
/** An error body before the stream is small (a code and a sentence). Read no more than this. */
export const MAX_ERROR_BODY_BYTES = 16 * 1024;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The X-Request-ID is kept for support only when it looks like an id.
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface Scheduler {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface StreamDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Like the axios baseURL, for example "/api/v1". */
  baseUrl: string;
  getAccessToken: () => string | null;
  /** Single-flight refresh (client.ts). It rejects with a raw error that holds the old Bearer token: it is never kept. */
  refreshAccessToken: () => Promise<string>;
  getTenantSlug: () => string;
  scheduler: Scheduler;
  /** Source of a new client_request_id (crypto.randomUUID in production). */
  newRequestId: () => string;
  /** The axios instance uses withCredentials: true, which is "include". */
  credentials: RequestCredentials;
}

export interface StartTurnParams {
  conversationId: string;
  /** The question as typed. It is trimmed, collapsed and checked by buildMessageBody. */
  text: string;
  /** Pass the id of the first try to resend the same question (contract section 7); omit it for a new question. */
  clientRequestId?: string;
}

export interface StreamCallbacks {
  /** Called for every reducer action parsed from the stream, in order, until the turn ends. */
  onAction: (action: TurnAction) => void;
}

export type StreamOutcome =
  /** `done` was seen. */
  | { kind: "finished"; outcome: Outcome; partial: boolean }
  /** An `error` event was seen. `error` comes from our own table, never from the event message. */
  | { kind: "server_error"; error: ChatErrorInfo; partial: boolean }
  /** A non-2xx answer before the stream, mapped by the chat error mapper. */
  | { kind: "http_error"; status: number; error: ChatErrorInfo }
  /** 401 twice, or the refresh failed. */
  | { kind: "auth_expired" }
  /** The stream ended with neither done nor error (ended), stalled, hit the hard cap, or broke while reading. */
  | { kind: "interrupted"; reason: "ended" | "stalled" | "timeout" | "network" }
  /** The request itself failed before any response. */
  | { kind: "network_error" }
  | { kind: "cancelled" }
  /** The answer is not a readable event stream. `code` is a fixed word (bad_content_type, bad_json, ...). */
  | { kind: "protocol_error"; code: string }
  /** A local check refused the question or an id before anything was sent. */
  | { kind: "invalid_input"; error: ChatErrorInfo };

/** `requestId` is the X-Request-ID of the response (for support) when there was one. */
export type StreamResult = StreamOutcome & { clientRequestId: string; requestId: string | null };

export interface StreamHandle {
  /** The id sent (or to be sent) with this question. Keep it to resend the same question (section 7). */
  readonly clientRequestId: string;
  /** Cancel the request and the reader. No action is delivered afterwards; the result is "cancelled". */
  abort(): void;
  /** Always resolves, never rejects. */
  readonly result: Promise<StreamResult>;
}

function isEventStream(contentType: string | null): boolean {
  return /^\s*text\/event-stream\s*(;|$)/i.test(contentType ?? "");
}

function messageUrl(baseUrl: string, conversationId: string): string {
  // Same join as axios: one trailing slash of the base is dropped.
  return `${baseUrl.replace(/\/?\/$/, "")}/chat/conversations/${conversationId}/messages`;
}

function discard(response: Response): void {
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {
    // nothing to release
  }
}

function parseJson(chunks: Uint8Array[], total: number): unknown {
  if (total === 0) return undefined;
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8").decode(bytes)) as unknown;
  } catch {
    return undefined; // not JSON, or cut by the cap: the status alone decides
  }
}

function startTurn(deps: StreamDeps, params: StartTurnParams, callbacks: StreamCallbacks): StreamHandle {
  const clientRequestId = params.clientRequestId ?? deps.newRequestId();
  const controller = new AbortController();

  let resolveResult!: (result: StreamResult) => void;
  const result = new Promise<StreamResult>((resolve) => {
    resolveResult = resolve;
  });

  let settled = false;
  let requestId: string | null = null;
  let stallTimer: unknown = null;
  let capTimer: unknown = null;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

  const clearStall = () => {
    if (stallTimer !== null) {
      deps.scheduler.clearTimeout(stallTimer);
      stallTimer = null;
    }
  };

  const cancelReader = () => {
    const reader = activeReader;
    activeReader = null;
    if (!reader) return;
    try {
      void reader.cancel().catch(() => undefined);
    } catch {
      // already released
    }
  };

  /** The first call wins. Later calls (a watchdog, an abort, a read error after the end) change nothing. */
  const finish = (outcome: StreamOutcome) => {
    if (settled) return;
    settled = true;
    clearStall();
    if (capTimer !== null) {
      deps.scheduler.clearTimeout(capTimer);
      capTimer = null;
    }
    cancelReader(); // before abort: a body that is already errored cannot be cancelled
    controller.abort();
    resolveResult({ ...outcome, clientRequestId, requestId });
  };

  const armStall = () => {
    clearStall();
    if (settled) return;
    stallTimer = deps.scheduler.setTimeout(() => finish({ kind: "interrupted", reason: "stalled" }), STALL_MS);
  };

  /** False when the turn is over (also when the callback itself ended it): the caller stops delivering. */
  const deliver = (action: TurnAction): boolean => {
    if (settled) return false;
    try {
      callbacks.onAction(action);
    } catch {
      // The caller's code failed. Its message may hold anything: it is dropped.
      finish({ kind: "protocol_error", code: "callback_failed" });
      return false;
    }
    return !settled;
  };

  const send = async (token: string | null, url: string, body: string): Promise<Response | null> => {
    if (settled) return null;
    armStall();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "X-Requested-With": "XMLHttpRequest", // the axios instance sends it on every request
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const slug = deps.getTenantSlug();
    if (slug) headers["X-Tenant-Slug"] = slug;
    try {
      return await deps.fetch(url, { method: "POST", headers, body, signal: controller.signal, credentials: deps.credentials });
    } catch {
      // The error text can hold a URL or headers. Only the fact is kept. After an abort or a watchdog this is a no-op.
      finish({ kind: "network_error" });
      return null;
    }
  };

  const readError = async (response: Response): Promise<void> => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body?.getReader();
    if (reader) {
      activeReader = reader;
      try {
        while (total < MAX_ERROR_BODY_BYTES) {
          const step = await reader.read();
          if (settled) return;
          if (step.done) break;
          const room = MAX_ERROR_BODY_BYTES - total;
          const piece = step.value.length > room ? step.value.slice(0, room) : step.value;
          chunks.push(piece);
          total += piece.length;
        }
      } catch {
        // an unreadable body: the status alone decides
      }
      cancelReader();
    }
    if (settled) return;
    const data = parseJson(chunks, total);
    // Only Retry-After is handed on from the headers. Nothing of the body is kept after mapping.
    const error = mapChatHttpError({ response: { status: response.status, data, headers: { "retry-after": response.headers.get("retry-after") } } });
    finish({ kind: "http_error", status: response.status, error });
  };

  const readStream = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const reader = stream.getReader();
    activeReader = reader;
    const parser = createSseParser();
    for (;;) {
      let step: ReadableStreamReadResult<Uint8Array>;
      try {
        step = await reader.read();
      } catch {
        finish({ kind: "interrupted", reason: "network" });
        return;
      }
      if (settled) return;
      if (step.done) {
        parser.end();
        finish({ kind: "interrupted", reason: "ended" });
        return;
      }
      if (!ArrayBuffer.isView(step.value)) {
        finish({ kind: "protocol_error", code: "bad_chunk" });
        return;
      }
      armStall();
      // The loop below has no await and no timer: tokens reach the caller as fast as they are parsed.
      for (const item of parser.push(step.value)) {
        const action = sseItemToAction(item);
        if (!deliver(action)) return;
        if (action.type === "protocolError") {
          finish({ kind: "protocol_error", code: action.code });
          return;
        }
        if (action.type === "event") {
          const event = action.event;
          if (event.name === "done") {
            finish({ kind: "finished", outcome: normalizeOutcome(event.data.outcome), partial: event.data.partial });
            return;
          }
          if (event.name === "error") {
            finish({ kind: "server_error", error: mapChatStreamError(event.data.code), partial: event.data.partial });
            return;
          }
        }
      }
    }
  };

  const handleResponse = async (response: Response): Promise<void> => {
    const header = response.headers.get("x-request-id");
    requestId = header !== null && REQUEST_ID_RE.test(header) ? header : null;
    if (response.status >= 200 && response.status < 300) {
      if (response.status !== 200 || !isEventStream(response.headers.get("content-type"))) {
        discard(response); // a proxy error page or an empty answer is never parsed as events
        finish({ kind: "protocol_error", code: "bad_content_type" });
        return;
      }
      if (!response.body) {
        finish({ kind: "protocol_error", code: "no_body" });
        return;
      }
      await readStream(response.body);
      return;
    }
    await readError(response);
  };

  const run = async (): Promise<void> => {
    let body: string;
    try {
      if (typeof params.conversationId !== "string" || !UUID_RE.test(params.conversationId)) throw new ChatInputError("invalid_request");
      body = JSON.stringify(buildMessageBody(params.text, clientRequestId));
    } catch (err) {
      finish({ kind: "invalid_input", error: mapChatHttpError(err instanceof ChatInputError ? err : new ChatInputError("invalid_request")) });
      return;
    }
    const url = messageUrl(deps.baseUrl, params.conversationId);

    capTimer = deps.scheduler.setTimeout(() => finish({ kind: "interrupted", reason: "timeout" }), HARD_CAP_MS);

    let response = await send(deps.getAccessToken(), url, body);
    if (response === null) return;

    if (response.status === 401) {
      // Nothing was stored for a 401, so the retry carries the same client_request_id. One refresh, one retry, no loop.
      discard(response);
      clearStall(); // the server is not the one that is slow while we refresh
      let fresh: unknown;
      try {
        fresh = await deps.refreshAccessToken();
      } catch {
        // The raw error holds the old Bearer token in its request headers: it is dropped, not stored and not logged.
        finish({ kind: "auth_expired" });
        return;
      }
      if (settled) return;
      if (typeof fresh !== "string" || fresh === "") {
        finish({ kind: "auth_expired" });
        return;
      }
      response = await send(fresh, url, body);
      if (response === null) return;
      if (response.status === 401) {
        discard(response);
        finish({ kind: "auth_expired" });
        return;
      }
    }
    await handleResponse(response);
  };

  run().catch(() => finish({ kind: "protocol_error", code: "client_failed" }));

  return {
    clientRequestId,
    abort: () => finish({ kind: "cancelled" }),
    result,
  };
}

export function createStreamClient(deps: StreamDeps): { startTurn: (params: StartTurnParams, callbacks: StreamCallbacks) => StreamHandle } {
  return { startTurn: (params, callbacks) => startTurn(deps, params, callbacks) };
}

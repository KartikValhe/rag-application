// A rig for the 6b-7 turn controller tests: the REAL stream client over a fake fetch and a manual clock, a manual frame scheduler
// and a counted conversation create. Plain TypeScript (no JSX, no alias), so node:test and Vitest can both use it.
import { createStreamClient, type StreamDeps } from "../stream/streamClient.ts";
import { createChatTurnStore, type ChatTurnDeps, type ChatTurnStore } from "../controller/chatTurnStore.ts";
import type { FrameScheduler } from "../controller/frameCoalescer.ts";
import type { ChatScope } from "../controller/types.ts";
import { createManualTime, type ManualTime } from "./timeRig.ts";
import type { MessageListItem } from "../api/chatRestSchemas.ts";
import { BASE_URL, CONVERSATION_ID, NEW_TOKEN_CANARY, TOKEN_CANARY, createScheduler, fakeFetch, settle, streamResponse, SSE_HEADERS, type FakeFetch, type ManualScheduler, type Responder } from "./streamHarness.ts";

export const SCOPE: ChatScope = { classId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", subjectId: "11111111-1111-4111-8111-111111111111" };

export interface ManualFrames extends FrameScheduler {
  /** Run every requested frame callback once (like one animation frame). Returns how many ran. */
  run(): number;
  readonly pending: number;
  readonly requested: number;
}

export function createManualFrames(): ManualFrames {
  let seq = 0;
  let requested = 0;
  const waiting = new Map<number, () => void>();
  return {
    request(cb) {
      seq += 1;
      requested += 1;
      waiting.set(seq, cb);
      return seq;
    },
    cancel(handle) {
      waiting.delete(handle as number);
    },
    run() {
      const callbacks = [...waiting.values()];
      waiting.clear();
      for (const cb of callbacks) cb();
      return callbacks.length;
    },
    get pending() {
      return waiting.size;
    },
    get requested() {
      return requested;
    },
  };
}

export interface RigOptions {
  responders: Responder[];
  /** Replace the conversation create. Default: resolves with CONVERSATION_ID. */
  createConversation?: ChatTurnDeps["createConversation"];
  /** Replace the messages reload (the poller). Default: rejects like an unreachable server, and counts the calls. */
  listMessages?: ChatTurnDeps["listMessages"];
  refresh?: () => Promise<string>;
  token?: string | null;
}

export interface TurnRig {
  store: ChatTurnStore;
  deps: ChatTurnDeps;
  fetch: FakeFetch;
  scheduler: ManualScheduler;
  frames: ManualFrames;
  refreshCalls: { count: number };
  created: { count: number };
  /** The manual clock and timers of the countdown and the poller (6b-9). */
  time: ManualTime;
  /** Calls of the messages reload: the conversation id and the limit asked for. */
  listCalls: Array<{ conversationId: string; limit: number | undefined; before: string | undefined }>;
  /** How many times the store told its listeners that something changed. */
  notifications: { count: number };
  /** The client_request_id of fetch call number `index`. */
  requestId(index: number): string;
  /** The question text of fetch call number `index`. */
  question(index: number): string;
}

let idCounter = 0;
export function nextId(): string {
  idCounter += 1;
  return `00000000-0000-4000-8000-${String(idCounter).padStart(12, "0")}`;
}

export function makeTurnRig(options: RigOptions): TurnRig {
  const scheduler = createScheduler();
  const fetch = fakeFetch(options.responders);
  const refreshCalls = { count: 0 };
  const created = { count: 0 };
  const streamDeps: StreamDeps = {
    fetch: fetch.fn,
    baseUrl: BASE_URL,
    getAccessToken: () => (options.token === undefined ? TOKEN_CANARY : options.token),
    refreshAccessToken: () => {
      refreshCalls.count += 1;
      return (options.refresh ?? (() => Promise.resolve(NEW_TOKEN_CANARY)))();
    },
    getTenantSlug: () => "acme",
    scheduler,
    // The controller always passes its own id; this one would show a bug.
    newRequestId: () => "ffffffff-ffff-4fff-8fff-ffffffffffff",
    credentials: "include",
  };
  const client = createStreamClient(streamDeps);
  const frames = createManualFrames();
  const time = createManualTime();
  const listCalls: TurnRig["listCalls"] = [];
  const deps: ChatTurnDeps = {
    createConversation:
      options.createConversation ??
      (async () => {
        created.count += 1;
        return { id: CONVERSATION_ID };
      }),
    startTurn: client.startTurn,
    newId: nextId,
    frames,
    listMessages: async (conversationId, params) => {
      listCalls.push({ conversationId, limit: params?.limit, before: params?.before });
      if (options.listMessages) return options.listMessages(conversationId, params);
      throw new Error("no messages route in this test");
    },
    clock: time,
    timers: time,
  };
  const store = createChatTurnStore(deps);
  store.attach();
  const notifications = { count: 0 };
  store.subscribe(() => {
    notifications.count += 1;
  });
  return {
    store,
    deps,
    fetch,
    scheduler,
    frames,
    time,
    listCalls,
    refreshCalls,
    created,
    notifications,
    requestId: (index) => (JSON.parse(fetch.calls[index].body) as { client_request_id: string }).client_request_id,
    question: (index) => (JSON.parse(fetch.calls[index].body) as { content: string }).content,
  };
}

/** A responder that streams the given chunks (each chunk is one read) and ends. */
export function streamOf(chunks: string[]): Responder {
  return (call) => streamResponse(chunks, SSE_HEADERS, call.signal);
}

export type { MessageListItem };
export const isRunning = (rig: TurnRig): boolean => {
  const phase = rig.store.getSnapshot().state.phase;
  return phase === "connecting" || phase === "streaming";
};

/** Let promises and the stream reader run until the turn is not running any more (or fail loudly). */
export async function untilIdle(rig: TurnRig, max = 200): Promise<void> {
  for (let i = 0; i < max; i++) {
    await settle();
    if (!isRunning(rig)) return;
  }
  throw new Error("the turn is still running");
}

/** Let promises and the stream reader run until `check` is true (or fail loudly). */
export async function until(check: () => boolean, max = 200): Promise<void> {
  for (let i = 0; i < max; i++) {
    await settle();
    if (check()) return;
  }
  throw new Error("the condition was never met");
}

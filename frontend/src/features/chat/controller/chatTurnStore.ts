// The turn store (step 6b-7): the logic behind the chat page's controller, with no React and no browser global.
// Every outside dependency is injected (the stream client's startTurn, the conversation create, the id source, the frame scheduler),
// so it runs under node:test with synthetic streams.
//
// What it does:
//  - One turn at a time. send() is ignored while a turn runs (a double click, a repeated Enter).
//  - A conversation is created once, before the first question (contract section 2), and kept for the next ones. Until it exists the
//    class and subject are free (`conversationStarted` is false).
//  - Every stream action goes through the pure reducer at once. Tokens are published to subscribers at most once per animation
//    frame (the frame coalescer); the end of a turn, Stop and a replace are published at once.
//  - How a turn ended is recorded as a TurnEnd (codes only). turn/presentTurn.ts turns it into a notice, an error row and the
//    buttons that the retry table allows. Retry reuses the same client_request_id, Ask again makes a new one, and neither is
//    possible when it is not offered (so "Stop, then send the same id" cannot happen: it would be a 409).
//  - reset() (logout, a different user) and dispose() (leaving the page) abort the stream and drop every turn. Nothing is
//    published afterwards, and a result that arrives late is ignored (the epoch).
//
// Privacy: the question and the answer live in this object's memory only. No log, no storage. An error that comes from the
// network layer is mapped to a code of the error table before it is kept; the raw error is dropped.
import { mapChatErrorCode, mapChatHttpError, type ChatErrorInfo } from "../errors/chatErrors.ts";
import { initialTurnState, turnReducer } from "../turn/reducer.ts";
import { endFromError, endFromResult, endStopped, presentTurn, type TurnEnd, type TurnPresentation } from "../turn/presentTurn.ts";
import type { TurnAction, TurnState } from "../turn/types.ts";
import type { StartTurnParams, StreamCallbacks, StreamHandle, StreamResult } from "../stream/streamClient.ts";
import { createFrameCoalescer, type FrameScheduler } from "./frameCoalescer.ts";
import type { ChatScope, ChatTurnView } from "./types.ts";

export interface ChatTurnDeps {
  /** POST /chat/conversations. Rejects with whatever the network layer throws: the store maps it and drops it. */
  createConversation(input: { class_id: string; subject_id: string }): Promise<{ id: string }>;
  /** The stream client's startTurn (never throws; the result always resolves). */
  startTurn(params: StartTurnParams, callbacks: StreamCallbacks): StreamHandle;
  /** A new id: for client_request_id and for the local key of a turn. */
  newId(): string;
  frames: FrameScheduler;
}

export interface ChatTurnSnapshot {
  readonly turns: readonly ChatTurnView[];
  readonly state: TurnState;
  readonly presentation: TurnPresentation;
  readonly conversationStarted: boolean;
}

export interface ChatTurnStore {
  getSnapshot(): ChatTurnSnapshot;
  subscribe(listener: () => void): () => void;
  send(question: string, scope: ChatScope | null): void;
  stop(): void;
  retry(scope: ChatScope | null): void;
  askAgain(scope: ChatScope | null): void;
  /** Logout or a different user: abort, drop every turn, forget the conversation, and tell the subscribers. */
  reset(): void;
  /** Leaving the page: abort and drop everything, and tell nobody. */
  dispose(): void;
  /** Undo dispose (a development double mount). */
  attach(): void;
}

interface TurnRecord {
  key: string;
  question: string;
  /** The id of the first try. Kept for a resend where the retry table says "reuse". */
  clientRequestId: string;
  state: TurnState;
  end: TurnEnd | null;
  handle: StreamHandle | null;
  stopped: boolean;
  /** Counts the runs of this record, so a result of an older run is ignored. */
  run: number;
  view: ChatTurnView | null;
}

const NO_PRESENTATION = presentTurn(initialTurnState, null);
const EMPTY_SNAPSHOT: ChatTurnSnapshot = { turns: [], state: initialTurnState, presentation: NO_PRESENTATION, conversationStarted: false };

const isRunning = (state: TurnState): boolean => state.phase === "connecting" || state.phase === "streaming";

/** How an action reaches the screen. Tokens wait for a frame; the end of the stream waits for its result; the rest is at once. */
function publishing(action: TurnAction): "frame" | "result" | "now" {
  if (action.type !== "event") return "now";
  switch (action.event.name) {
    case "token":
    case "citations":
      return "frame";
    case "done":
    case "error":
      return "result";
    default:
      return "now";
  }
}

export function createChatTurnStore(deps: ChatTurnDeps): ChatTurnStore {
  let records: TurnRecord[] = [];
  let conversationId: string | null = null;
  let snapshot: ChatTurnSnapshot = EMPTY_SNAPSHOT;
  let disposed = false;
  // Bumped by reset() and dispose(): everything that started before is stale.
  let epoch = 0;
  const listeners = new Set<() => void>();

  function viewOf(rec: TurnRecord): ChatTurnView {
    if (rec.view === null) {
      const p = presentTurn(rec.state, rec.end);
      rec.view = { id: rec.key, question: rec.question, turn: rec.state, notice: p.notice, problem: p.problem };
    }
    return rec.view;
  }

  function build(): ChatTurnSnapshot {
    if (records.length === 0) return { ...EMPTY_SNAPSHOT, conversationStarted: conversationId !== null };
    const last = records[records.length - 1];
    return {
      turns: records.map(viewOf),
      state: last.state,
      presentation: presentTurn(last.state, last.end),
      conversationStarted: conversationId !== null,
    };
  }

  function publish(): void {
    if (disposed) return;
    snapshot = build();
    for (const listener of [...listeners]) listener();
  }

  const coalescer = createFrameCoalescer(deps.frames, publish);

  /** Run one action through the reducer. `quiet` skips the publishing: the caller publishes once, after all its changes. */
  function apply(rec: TurnRecord, action: TurnAction, quiet = false): void {
    rec.state = turnReducer(rec.state, action);
    // The reducer keeps the server's `message` of an error event. It is never shown (the error table is), and it is not kept here either.
    if (rec.state.errorMessage !== null) rec.state = { ...rec.state, errorMessage: null };
    rec.view = null;
    if (quiet) return;
    const when = publishing(action);
    if (when === "frame") coalescer.schedule();
    else if (when === "now") coalescer.flushNow();
  }

  function last(): TurnRecord | null {
    return records.length > 0 ? records[records.length - 1] : null;
  }

  function abortAll(): void {
    for (const rec of records) {
      const handle = rec.handle;
      rec.handle = null;
      rec.stopped = true;
      handle?.abort();
    }
  }

  function newRecord(question: string): TurnRecord {
    return { key: deps.newId(), question, clientRequestId: deps.newId(), state: initialTurnState, end: null, handle: null, stopped: false, run: 0, view: null };
  }

  /** An error before the stream: keep its code, offer what the retry table allows. */
  function failBeforeStream(rec: TurnRecord, info: ChatErrorInfo): void {
    rec.end = endFromError(info);
    apply(rec, { type: "failed", code: info.code }, true);
    coalescer.flushNow();
  }

  function onResult(rec: TurnRecord, result: StreamResult): void {
    rec.end = endFromResult(result);
    switch (result.kind) {
      case "http_error":
      case "invalid_input":
        apply(rec, { type: "failed", code: result.error.code }, true);
        break;
      case "auth_expired":
        apply(rec, { type: "failed", code: "invalid_token" }, true);
        break;
      case "network_error":
        apply(rec, { type: "networkError" }, true);
        break;
      case "interrupted":
        apply(rec, result.reason === "stalled" || result.reason === "timeout" ? { type: "stall" } : { type: "streamEnded" }, true);
        break;
      case "protocol_error":
        apply(rec, { type: "protocolError", code: result.code }, true);
        break;
      default:
        // finished and server_error: the done or error event already moved the state. cancelled: Stop did.
        break;
    }
    coalescer.flushNow();
  }

  async function run(rec: TurnRecord, scope: ChatScope | null): Promise<void> {
    const myEpoch = epoch;
    rec.run += 1;
    const myRun = rec.run;
    const live = (): boolean => !disposed && epoch === myEpoch && rec.run === myRun && !rec.stopped;

    rec.end = null;
    rec.stopped = false;
    rec.handle = null;
    // Synchronous: a second send() in the same moment already sees a running turn.
    apply(rec, { type: "send", clientRequestId: rec.clientRequestId });

    if (conversationId === null) {
      if (scope === null) {
        failBeforeStream(rec, mapChatErrorCode("invalid_request"));
        return;
      }
      let created: { id: string };
      try {
        created = await deps.createConversation({ class_id: scope.classId, subject_id: scope.subjectId });
      } catch (err) {
        if (live()) failBeforeStream(rec, mapChatHttpError(err));
        return;
      }
      if (disposed || epoch !== myEpoch) return; // logout or leaving: the new conversation is not ours to keep
      conversationId = created.id;
      if (!live()) {
        // The student pressed Stop while the conversation was being created: it exists, the question was never sent.
        coalescer.flushNow();
        return;
      }
    }

    const handle = deps.startTurn(
      { conversationId, text: rec.question, clientRequestId: rec.clientRequestId },
      {
        onAction: (action) => {
          if (live()) apply(rec, action);
        },
      },
    );
    rec.handle = handle;
    const result = await handle.result;
    if (!live()) return;
    rec.handle = null;
    onResult(rec, result);
  }

  function launch(rec: TurnRecord, scope: ChatScope | null): void {
    const myEpoch = epoch;
    run(rec, scope).catch(() => {
      // Nothing in run() is expected to throw. If it does, the message may hold anything: it is dropped.
      if (!disposed && epoch === myEpoch && !rec.stopped && isRunning(rec.state)) failBeforeStream(rec, mapChatErrorCode("unknown_error"));
    });
  }

  return {
    getSnapshot: () => snapshot,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    send(question, scope) {
      if (disposed) return;
      const current = last();
      if (current !== null && isRunning(current.state)) return;
      const rec = newRecord(question);
      records = [...records, rec];
      launch(rec, scope);
    },

    stop() {
      const rec = last();
      if (disposed || rec === null || !isRunning(rec.state)) return;
      rec.stopped = true;
      rec.end = endStopped();
      apply(rec, { type: "abort" }, true);
      const handle = rec.handle;
      rec.handle = null;
      handle?.abort();
      coalescer.flushNow();
    },

    retry(scope) {
      const rec = last();
      if (disposed || rec === null || isRunning(rec.state)) return;
      // Only what is offered may be done: the same id after Stop would be a 409, so it is never sent from here.
      if (!presentTurn(rec.state, rec.end).offers.retry) return;
      launch(rec, scope);
    },

    askAgain(scope) {
      const rec = last();
      if (disposed || rec === null || isRunning(rec.state)) return;
      if (!presentTurn(rec.state, rec.end).offers.askAgain) return;
      const next = newRecord(rec.question);
      records = [...records, next];
      launch(next, scope);
    },

    reset() {
      epoch += 1;
      abortAll();
      coalescer.cancel();
      records = [];
      conversationId = null;
      publish();
    },

    dispose() {
      epoch += 1;
      abortAll();
      coalescer.cancel();
      records = [];
      conversationId = null;
      snapshot = EMPTY_SNAPSHOT;
      disposed = true;
    },

    attach() {
      disposed = false;
    },
  };
}

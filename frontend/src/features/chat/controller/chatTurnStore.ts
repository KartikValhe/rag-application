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
// Step 6b-9 adds two things, both with an injected clock and injected timers:
//  - A COUNTDOWN for every error that offers "Try again after a wait" (the 429 codes, 503 service_unavailable, 500 internal_error).
//    Try again and Send are refused here while it runs (not only hidden by the page), and nothing is ever retried by itself.
//  - POLLING for a stored answer when the connection died after the server accepted the question (the stream ended after `meta`),
//    and for a 409 duplicate_request. It reloads the stored messages of the conversation with the existing messages call, one check
//    at a time (controller/pendingPoller.ts), and shows the stored row through the normal answer path (controller/storedTurn.ts).
//    A new question, reset(), dispose() or the cap end it.
//
// Privacy: the question and the answer live in this object's memory only. No log, no storage. An error that comes from the
// network layer is mapped to a code of the error table before it is kept; the raw error is dropped.
import type { FeedbackItem, MessageItem, MessageListItem } from "../api/chatRestSchemas.ts";
import { normalizeOutcome } from "../api/chatSchemas.ts";
import { mapChatErrorCode, mapChatHttpError, type ChatErrorInfo } from "../errors/chatErrors.ts";
import { hasCountdown, waitSecondsFor } from "../limits/waitPolicy.ts";
import { initialTurnState, turnReducer } from "../turn/reducer.ts";
import { NO_OFFERS, endFromError, endFromResult, endStopped, presentTurn, type TurnEnd, type TurnPresentation } from "../turn/presentTurn.ts";
import type { TurnAction, TurnState } from "../turn/types.ts";
import type { StartTurnParams, StreamCallbacks, StreamHandle, StreamResult } from "../stream/streamClient.ts";
import { MESSAGES_MAX_LOADED, MESSAGES_PAGE_SIZE, isConversationId } from "../history/historyData.ts";
import { createFrameCoalescer, type FrameScheduler } from "./frameCoalescer.ts";
import { createPoller, type PollCheck } from "./pendingPoller.ts";
import { pairMessages, type StoredPair } from "./storedPairs.ts";
import { interruptedEnd, interruptedState, storedTurn } from "./storedTurn.ts";
import type { Clock, Timers } from "./time.ts";
import { createWaitCountdown, type WaitView } from "./waitCountdown.ts";
import type { ChatScope, ChatTurnView, StoredView } from "./types.ts";

/** How many stored messages one check asks for. The answer being waited for is the newest row, so a short page holds it. */
export const POLL_PAGE_LIMIT = 10;

export interface ChatTurnDeps {
  /** POST /chat/conversations. Rejects with whatever the network layer throws: the store maps it and drops it. */
  createConversation(input: { class_id: string; subject_id: string }): Promise<{ id: string }>;
  /** The stream client's startTurn (never throws; the result always resolves). */
  startTurn(params: StartTurnParams, callbacks: StreamCallbacks): StreamHandle;
  /** A new id: for client_request_id and for the local key of a turn. */
  newId(): string;
  frames: FrameScheduler;
  /** GET /chat/conversations/{id}/messages (contract 3.3): the stored rows. Rejects like the network layer; the store maps and drops it. */
  listMessages(conversationId: string, params: { limit?: number; before?: string }): Promise<MessageListItem>;
  /** The clock of the countdown and the polling (wall-clock milliseconds). */
  clock: Clock;
  /** The timers of the countdown and the polling. */
  timers: Timers;
}

export interface ChatTurnSnapshot {
  readonly turns: readonly ChatTurnView[];
  readonly state: TurnState;
  readonly presentation: TurnPresentation;
  readonly conversationStarted: boolean;
  /** The countdown before Try again may be used, for the last turn. Null when there is none. */
  readonly wait: WaitView | null;
  /** The store is looking for the stored answer of the last turn ("Still working on your answer"). */
  readonly polling: boolean;
  /** The conversation of this chat once it exists on the server (created here or opened from the history), else null. */
  readonly conversationId: string | null;
  /** Loading of a stored conversation (step 6b-10). */
  readonly stored: StoredView;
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
  /** Open a stored conversation: load its newest messages (step 6b-10). Anything running before is dropped. */
  open(conversationId: string): void;
  /** Try again after a failed open. */
  retryOpen(): void;
  /** Load the next older page of the opened conversation. */
  loadEarlier(): void;
  /** A new chat: abort what runs, forget the conversation and the opened messages. The page asks the student first when a turn runs. */
  newChat(): void;
  /** The tab is visible again: the countdown reads the clock at once and a pending poll runs now (still one at a time). */
  resume(): void;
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
  /** The store is looking for this turn's stored answer: the turn shows "still working" and offers nothing. */
  polling: boolean;
  /** The turn comes from a stored message pair, not from a question sent on this page. */
  stored: boolean;
  /** The caller's own rating of this answer, as the server holds it (a stored answer only). */
  feedback: FeedbackItem | null;
  view: ChatTurnView | null;
}

const NO_PRESENTATION = presentTurn(initialTurnState, null);
const NO_STORED: StoredView = { phase: "none", error: null, hasEarlier: false, loadingEarlier: false, earlierError: null, capped: false };
const EMPTY_SNAPSHOT: ChatTurnSnapshot = { turns: [], state: initialTurnState, presentation: NO_PRESENTATION, conversationStarted: false, wait: null, polling: false, conversationId: null, stored: NO_STORED };
/** While a stored answer is being looked for there is no notice, no error row and no button: the page says "still working". */
const POLLING_PRESENTATION: TurnPresentation = { notice: null, problem: null, offers: NO_OFFERS };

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
  // A stored conversation (step 6b-10): the rows loaded so far, oldest first, and how loading stands.
  let openId: string | null = null;
  let storedPhase: StoredView["phase"] = "none";
  let storedError: ChatErrorInfo | null = null;
  let storedRows: MessageItem[] = [];
  let hasEarlier = false;
  let loadingEarlier = false;
  let earlierError: ChatErrorInfo | null = null;
  let snapshot: ChatTurnSnapshot = EMPTY_SNAPSHOT;
  let disposed = false;
  // Bumped by reset() and dispose(): everything that started before is stale.
  let epoch = 0;
  const listeners = new Set<() => void>();

  function viewOf(rec: TurnRecord): ChatTurnView {
    if (rec.view === null) {
      const p = rec.polling ? POLLING_PRESENTATION : presentTurn(rec.state, rec.end);
      rec.view = { id: rec.key, question: rec.question, turn: rec.state, notice: p.notice, problem: p.problem, feedback: rec.feedback };
    }
    return rec.view;
  }

  function build(): ChatTurnSnapshot {
    if (records.length === 0) return { ...EMPTY_SNAPSHOT, conversationStarted: conversationId !== null, conversationId, stored: storedView() };
    const last = records[records.length - 1];
    return {
      turns: records.map(viewOf),
      state: last.state,
      presentation: last.polling ? POLLING_PRESENTATION : presentTurn(last.state, last.end),
      conversationStarted: conversationId !== null,
      wait: waitKey === last.key ? wait.view() : null,
      polling: last.polling,
      conversationId,
      stored: storedView(),
    };
  }

  function publish(): void {
    if (disposed) return;
    snapshot = build();
    for (const listener of [...listeners]) listener();
  }

  const coalescer = createFrameCoalescer(deps.frames, publish);

  // The countdown belongs to the last turn (`waitKey`). The poller looks for one stored row at a time.
  let waitKey: string | null = null;
  const wait = createWaitCountdown({ clock: deps.clock, timers: deps.timers, onChange: publish });
  const poller = createPoller<MessageItem>({ clock: deps.clock, timers: deps.timers });
  let pollingRec: TurnRecord | null = null;

  function stopWait(): void {
    wait.cancel();
    waitKey = null;
  }

  /** Start the countdown when the turn ended with "send the same id after a wait" (the retry table), and only then. */
  function maybeStartWait(rec: TurnRecord): void {
    stopWait();
    const end = rec.end;
    if (end === null || end.kind === "cancelled" || end.decision === null || end.decision.send !== "after_wait") return;
    // The daily limit lasts hours: no countdown (step 6b-10). The error text says "try again later".
    if (end.error !== null && !hasCountdown(end.error.code)) return;
    waitKey = rec.key;
    wait.start(waitSecondsFor(end.error));
  }

  /** What one check found: a row that is not pending, still pending, a refusal of the route, a trouble that may pass, or the end. */
  async function checkStored(convId: string, messageId: string): Promise<PollCheck<MessageItem>> {
    try {
      const list = await deps.listMessages(convId, { limit: POLL_PAGE_LIMIT });
      const row = list.items.find((m) => m.id === messageId && m.role === "assistant");
      if (row === undefined || normalizeOutcome(row.outcome ?? "") === "pending") return { kind: "pending" };
      return { kind: "found", value: row };
    } catch (err) {
      // Mapped to a code at once; the raw error (it can carry the request) is dropped.
      const info = mapChatHttpError(err);
      switch (info.kind) {
        case "rate_limit":
        case "busy":
          return { kind: "throttled", retryAfterSeconds: info.retryAfterSeconds };
        case "not_found":
        case "permission":
        case "auth":
        case "disabled":
        case "validation":
          return { kind: "stop" };
        default:
          return { kind: "failed" };
      }
    }
  }

  /** The answer did not come: the turn ends as interrupted, with Ask again (a new id). */
  function giveUpPolling(rec: TurnRecord, quiet = false): void {
    rec.polling = false;
    rec.state = interruptedState(rec.state);
    rec.end = interruptedEnd();
    rec.view = null;
    if (pollingRec === rec) pollingRec = null;
    if (!quiet) coalescer.flushNow();
  }

  function applyStored(rec: TurnRecord, row: MessageItem): void {
    const stored = storedTurn(row, rec.state);
    if (stored === null) {
      giveUpPolling(rec);
      return;
    }
    rec.polling = false;
    rec.state = stored.state;
    rec.end = stored.end;
    rec.view = null;
    if (pollingRec === rec) pollingRec = null;
    coalescer.flushNow();
  }

  /** Look for the stored row of `messageId`. `firstDelayMs` 0 means "now" (a 409 whose row is already stored). */
  function startPolling(rec: TurnRecord, messageId: string, firstDelayMs?: number): void {
    stopWait();
    const convId = conversationId;
    if (convId === null) {
      giveUpPolling(rec);
      return;
    }
    const myEpoch = epoch;
    const live = (): boolean => !disposed && epoch === myEpoch && rec.polling && pollingRec === rec;
    pollingRec = rec;
    rec.polling = true;
    rec.view = null;
    poller.start({
      firstDelayMs,
      check: () => checkStored(convId, messageId),
      onFound: (row) => {
        if (live()) applyStored(rec, row);
      },
      onGiveUp: () => {
        if (live()) giveUpPolling(rec);
      },
    });
    coalescer.flushNow();
  }

  /** A new question (or reset) ends the look for an old answer. The old turn is closed as interrupted. */
  function abandonPolling(): void {
    poller.cancel();
    const rec = pollingRec;
    pollingRec = null;
    if (rec !== null) giveUpPolling(rec, true);
  }

  /** Run one action through the reducer. `quiet` skips the publishing: the caller publishes once, after all its changes. */
  function apply(rec: TurnRecord, action: TurnAction, quiet = false): void {
    rec.state = turnReducer(rec.state, action);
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
    return { key: deps.newId(), question, clientRequestId: deps.newId(), state: initialTurnState, end: null, handle: null, stopped: false, run: 0, polling: false, stored: false, feedback: null, view: null };
  }

  /** An error before the stream: keep its code, offer what the retry table allows. */
  function failBeforeStream(rec: TurnRecord, info: ChatErrorInfo): void {
    rec.end = endFromError(info);
    apply(rec, { type: "failed", code: info.code }, true);
    maybeStartWait(rec);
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
    // What may follow (step 6b-9). A stream that died after `meta` (the server has the question) and a 409 look for the stored
    // answer; a wait offered by the retry table starts the countdown. Stop and everything else start neither.
    if (result.kind === "interrupted" && rec.state.messageId !== null) {
      startPolling(rec, rec.state.messageId);
      return;
    }
    if (result.kind === "http_error" && result.error.code === "duplicate_request" && result.error.duplicate !== undefined) {
      const dup = result.error.duplicate;
      startPolling(rec, dup.messageId, dup.outcome === "pending" ? undefined : 0);
      return;
    }
    maybeStartWait(rec);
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
    stopWait();
    run(rec, scope).catch(() => {
      // Nothing in run() is expected to throw. If it does, the message may hold anything: it is dropped.
      if (!disposed && epoch === myEpoch && !rec.stopped && isRunning(rec.state)) failBeforeStream(rec, mapChatErrorCode("unknown_error"));
    });
  }

  // ----- stored conversations (step 6b-10) -----

  function storedView(): StoredView {
    const capped = hasEarlier && storedRows.length >= MESSAGES_MAX_LOADED;
    return { phase: storedPhase, error: storedError, hasEarlier: hasEarlier && !capped, loadingEarlier, earlierError, capped };
  }

  /** The turn of one stored pair. An existing record of the same key is reused, so a poll that runs for it is not broken. */
  function recordFromPair(pair: StoredPair, existing: Map<string, TurnRecord>): { rec: TurnRecord; pendingId: string | null } {
    const key = pair.answer?.id ?? pair.question?.id ?? deps.newId();
    const known = existing.get(key);
    if (known !== undefined) return { rec: known, pendingId: null };
    const rec: TurnRecord = { key, question: pair.question?.content ?? "", clientRequestId: "", state: initialTurnState, end: null, handle: null, stopped: false, run: 0, polling: false, stored: true, feedback: pair.answer?.feedback ?? null, view: null };
    if (pair.answer === null) {
      // A question with no answer row: the turn died before the answer was written.
      rec.state = interruptedState(initialTurnState);
      rec.end = interruptedEnd();
      return { rec, pendingId: null };
    }
    const stored = storedTurn(pair.answer, initialTurnState);
    if (stored === null) {
      // Still being written: the poller of step 6b-9 looks for it.
      rec.state = { ...interruptedState(initialTurnState), messageId: pair.answer.id, route: pair.answer.route };
      rec.end = interruptedEnd();
      return { rec, pendingId: pair.answer.id };
    }
    rec.state = stored.state;
    rec.end = stored.end;
    return { rec, pendingId: null };
  }

  /** Build the stored part of the list from the rows, in front of the turns asked on this page. */
  function rebuildStored(): void {
    const existing = new Map(records.filter((r) => r.stored).map((r) => [r.key, r] as const));
    const asked = records.filter((r) => !r.stored);
    const built = pairMessages(storedRows, hasEarlier).map((pair) => recordFromPair(pair, existing));
    records = [...built.map((b) => b.rec), ...asked];
    for (const b of built) if (b.pendingId !== null) startPolling(b.rec, b.pendingId);
  }

  function clearStored(): void {
    openId = null;
    storedPhase = "none";
    storedError = null;
    storedRows = [];
    hasEarlier = false;
    loadingEarlier = false;
    earlierError = null;
  }

  async function loadFirstPage(id: string): Promise<void> {
    const myEpoch = epoch;
    try {
      const list = await deps.listMessages(id, { limit: MESSAGES_PAGE_SIZE });
      if (disposed || epoch !== myEpoch) return;
      storedRows = [...list.items];
      hasEarlier = list.has_more;
      conversationId = id;
      storedPhase = "ready";
      storedError = null;
      rebuildStored();
    } catch (err) {
      if (disposed || epoch !== myEpoch) return;
      // Mapped to a code at once; the raw error (it can carry the request) is dropped. A missing chat, a chat of somebody else and a
      // chat that left the student's scope all look the same: one neutral state, and no code that could tell them apart.
      const info = mapChatHttpError(err);
      if (info.kind === "not_found" || info.kind === "permission") {
        storedPhase = "not_found";
        storedError = null;
      } else {
        storedPhase = "error";
        storedError = info;
      }
    }
    publish();
  }

  async function loadEarlierPage(): Promise<void> {
    const myEpoch = epoch;
    const id = conversationId;
    const first = storedRows[0];
    if (id === null || first === undefined) return;
    loadingEarlier = true;
    earlierError = null;
    publish();
    try {
      const list = await deps.listMessages(id, { limit: MESSAGES_PAGE_SIZE, before: first.id });
      if (disposed || epoch !== myEpoch) return;
      storedRows = [...list.items, ...storedRows];
      hasEarlier = list.has_more;
      loadingEarlier = false;
      rebuildStored();
    } catch (err) {
      if (disposed || epoch !== myEpoch) return;
      loadingEarlier = false;
      earlierError = mapChatHttpError(err);
    }
    publish();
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
      // The countdown runs: Send is off until it ends, and the page does not offer it (the store does not rely on that).
      if (wait.counting()) return;
      // A stored chat that is still loading (or failed to load) cannot be continued yet.
      if (openId !== null && storedPhase !== "ready") return;
      abandonPolling();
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
      // Not before the wait is over: the button is off, and a press that still arrives sends nothing.
      if (wait.counting()) return;
      // Only what is offered may be done: the same id after Stop would be a 409, so it is never sent from here.
      if (!presentTurn(rec.state, rec.end).offers.retry) return;
      launch(rec, scope);
    },

    askAgain(scope) {
      const rec = last();
      if (disposed || rec === null || isRunning(rec.state)) return;
      if (wait.counting() || rec.polling) return;
      if (!presentTurn(rec.state, rec.end).offers.askAgain) return;
      const next = newRecord(rec.question);
      records = [...records, next];
      launch(next, scope);
    },

    reset() {
      epoch += 1;
      poller.cancel();
      pollingRec = null;
      stopWait();
      abortAll();
      coalescer.cancel();
      records = [];
      conversationId = null;
      clearStored();
      publish();
    },

    dispose() {
      epoch += 1;
      poller.cancel();
      pollingRec = null;
      stopWait();
      abortAll();
      coalescer.cancel();
      records = [];
      conversationId = null;
      clearStored();
      snapshot = EMPTY_SNAPSHOT;
      disposed = true;
    },

    attach() {
      disposed = false;
    },

    resume() {
      if (disposed) return;
      wait.refresh();
      poller.nudge();
    },

    open(id) {
      if (disposed) return;
      // Whatever ran before belongs to another chat: everything that is in flight is stale from here on.
      epoch += 1;
      poller.cancel();
      pollingRec = null;
      stopWait();
      abortAll();
      coalescer.cancel();
      records = [];
      conversationId = null;
      clearStored();
      if (!isConversationId(id)) {
        // The id is checked BEFORE any request: an invalid one shows the same neutral state as a chat that is not found.
        storedPhase = "not_found";
        publish();
        return;
      }
      openId = id;
      storedPhase = "loading";
      publish();
      void loadFirstPage(id);
    },

    retryOpen() {
      if (disposed || storedPhase !== "error" || openId === null) return;
      const id = openId;
      this.open(id);
    },

    loadEarlier() {
      if (disposed || storedPhase !== "ready" || !hasEarlier || loadingEarlier) return;
      if (storedRows.length >= MESSAGES_MAX_LOADED) return;
      void loadEarlierPage();
    },

    newChat() {
      this.reset();
    },
  };
}

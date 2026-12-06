// Shared helpers for the chat page tests (step 6b-6). Not a test file (the name has no ".test").
// vi.mock calls cannot live here: each test file declares its own mocks for branding and theme.
import { useSyncExternalStore } from "react";
import { vi } from "vitest";
import { render } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as AuthContextModule from "@/features/auth/AuthContext";
import { academicApi } from "@/features/academic/api/academicApi";
import { ChatRoute } from "../page/ChatRoute";
import type { ChatRestApi } from "../api/chatApi";
import { makeFakeRestApi } from "./historyFixtures";
import { initialTurnState } from "../turn/reducer";
import { presentTurn } from "../turn/presentTurn";
import type { TurnState } from "../turn/types";
import type { ChatScope, ChatTurnController, ChatTurnView } from "../controller/ChatTurnController";
import type { WaitView } from "../controller/waitCountdown";
import type { Timers } from "../controller/time";

// Opt in to the router's next-version behaviour, so it does not print its upgrade warnings (a test must see no console output).
export const ROUTER_FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true } as const;

export const CLASS_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const CLASS_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const SUBJ_MATH = "11111111-1111-4111-8111-111111111111";
export const SUBJ_PHYS = "22222222-2222-4222-8222-222222222222";
export const SUBJ_ART = "33333333-3333-4333-8333-333333333333";

export const CLASSES = [
  { id: CLASS_A, name: "Class 10A", kind: "standard", subjects: [{ id: SUBJ_MATH, name: "Mathematics", code: "M1" }, { id: SUBJ_PHYS, name: "Physics" }] },
  { id: CLASS_B, name: "Class 9B", kind: "standard", subjects: [{ id: SUBJ_ART, name: "Art" }] },
];

export function setUser(roles: string[], id = "user-1", permissions: string[] = ["chat:use"]) {
  const logout = vi.fn();
  vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
    user: { id, isAdmin: roles.includes("tenant_admin"), roles, permissions, email: "x@example.test" },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    register: vi.fn(),
    logout,
  } as never);
  return { logout };
}

export function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** A turn state with the given fields. */
export const turnState = (over: Partial<TurnState> = {}): TurnState => ({ ...initialTurnState, ...over });

export interface FakeController {
  useController: (scope: ChatScope | null) => ChatTurnController;
  /** Questions passed to send(). */
  sent: string[];
  scopes: Array<ChatScope | null>;
  calls: { stop: number; retry: number; askAgain: number };
  /** Replace what the controller reports. `polling` and `wait` are the 6b-9 states (step 6b-13 lets a test set them by hand). */
  set: (next: { state?: TurnState; turns?: ChatTurnView[]; polling?: boolean; wait?: WaitView | null }) => void;
}

/**
 * A controller whose state the test sets by hand. send() only records the question (and, with
 * `startsTurnOnSend`, adds a turn that is running, like the real one will).
 */
export function createFakeController(initial: { state?: TurnState; turns?: ChatTurnView[]; startsTurnOnSend?: boolean } = {}): FakeController {
  let snapshot: { state: TurnState; turns: ChatTurnView[]; polling: boolean; wait: WaitView | null } = {
    state: initial.state ?? turnState(),
    turns: initial.turns ?? [],
    polling: false,
    wait: null,
  };
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  const fake: FakeController = {
    sent: [],
    scopes: [],
    calls: { stop: 0, retry: 0, askAgain: 0 },
    set(next) {
      snapshot = { ...snapshot, ...next };
      emit();
    },
    useController(scope) {
      fake.scopes.push(scope);
      const snap = useSyncExternalStore(
        (l) => {
          listeners.add(l);
          return () => listeners.delete(l);
        },
        () => snapshot,
      );
      return {
        state: snap.state,
        turns: snap.turns,
        // What the real controller derives from the state alone (the fakes hold no record of how a turn ended).
        presentation: presentTurn(snap.state, null),
        conversationStarted: snap.turns.length > 0 || snap.state.phase !== "idle",
        wait: snap.wait,
        polling: snap.polling,
        conversationId: null,
        stored: { phase: "none", error: null, hasEarlier: false, loadingEarlier: false, earlierError: null, capped: false },
        open() {},
        retryOpen() {},
        loadEarlier() {},
        newChat() {},
        send(question: string) {
          fake.sent.push(question);
          if (initial.startsTurnOnSend) {
            const running = turnState({ phase: "connecting", clientRequestId: `req-${fake.sent.length}` });
            fake.set({ state: running, turns: [...snapshot.turns, { id: `t-${fake.sent.length}`, question, turn: running }] });
          }
        },
        stop() {
          fake.calls.stop += 1;
        },
        retry() {
          fake.calls.retry += 1;
        },
        askAgain() {
          fake.calls.askAgain += 1;
        },
      };
    },
  };
  return fake;
}

export const LocationLog: { paths: string[] } = { paths: [] };

function Probe() {
  const location = useLocation();
  LocationLog.paths.push(location.pathname + location.search);
  return null;
}

export interface RenderOptions {
  roles?: string[];
  userId?: string;
  route?: string;
  classes?: unknown;
  /** A fake controller; `null` means the real default controller (6b-7). */
  fake?: FakeController | null;
  /** A hook to use instead (the real controller over synthetic streams). Wins over `fake`. */
  useController?: (scope: ChatScope | null) => ChatTurnController;
  touchInput?: boolean;
  client?: QueryClient;
  /** The REST calls of history, the stored chat, delete and feedback (6b-10). Default: a fake that knows no conversation. */
  api?: ChatRestApi;
  /** Step 6b-13: a manual clock for the 8-second "still working" line of the thinking state. Default: the real timers. */
  timers?: Timers;
  /** Step 6b-12a: the teacher and admin preview. Default: true when the route starts with /preview/chat. The route defaults to /preview/chat then. */
  preview?: boolean;
}

export function renderChatPage(options: RenderOptions = {}) {
  LocationLog.paths = [];
  const roles = options.roles ?? ["student"];
  setUser(roles, options.userId ?? "user-1");
  if (typeof options.classes === "function") {
    // Step 6b-15: a function answers every call itself (a list that changes between calls, a slow second call).
    vi.spyOn(academicApi, "getMyClasses").mockImplementation(options.classes as never);
  } else if (options.classes === "pending") {
    vi.spyOn(academicApi, "getMyClasses").mockReturnValue(new Promise(() => undefined) as never);
  } else if (options.classes instanceof Error || (options.classes && typeof options.classes === "object" && "__reject" in (options.classes as object))) {
    vi.spyOn(academicApi, "getMyClasses").mockRejectedValue((options.classes as { __reject: unknown }).__reject ?? options.classes);
  } else {
    vi.spyOn(academicApi, "getMyClasses").mockResolvedValue((options.classes ?? CLASSES) as never);
  }
  const client = options.client ?? newClient();
  const preview = options.preview ?? (options.route?.startsWith("/preview/") ?? false);
  const route = options.route ?? (preview ? "/preview/chat" : "/chat");
  const restApi = options.api ?? makeFakeRestApi();
  const fake = options.fake === null ? null : (options.fake ?? createFakeController());
  const utils = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]} future={ROUTER_FUTURE}>
        <Probe />
        <Routes>
          <Route path="/chat" element={<ChatRoute useTurnController={options.useController ?? fake?.useController} touchInput={options.touchInput ?? false} api={restApi} timers={options.timers} />} />
          <Route path="/chat/:conversationId" element={<ChatRoute useTurnController={options.useController ?? fake?.useController} touchInput={options.touchInput ?? false} api={restApi} timers={options.timers} />} />
          <Route path="/preview/chat" element={<ChatRoute preview useTurnController={options.useController ?? fake?.useController} touchInput={options.touchInput ?? false} api={restApi} timers={options.timers} />} />
          <Route path="/preview/chat/:conversationId" element={<ChatRoute preview useTurnController={options.useController ?? fake?.useController} touchInput={options.touchInput ?? false} api={restApi} timers={options.timers} />} />
          <Route path="/teacher/dashboard" element={<div>TEACHER HOME</div>} />
          <Route path="/admin" element={<div>ADMIN HOME</div>} />
          <Route path="/student/dashboard" element={<div>DASHBOARD PAGE</div>} />
          <Route path="*" element={<div>OTHER PAGE</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  // With `fake: null` the page uses the real default controller and the returned `fake` must not be used.
  return { ...utils, client, fake: fake as FakeController };
}

/** Rejects like an axios error whose body and request carry text that must never reach the screen. */
export function axiosLikeError(status: number, code: string | null, sentinel: string, extra: Record<string, unknown> = {}) {
  return {
    __reject: {
      isAxiosError: true,
      name: "AxiosError",
      message: sentinel,
      config: { data: JSON.stringify({ content: `${sentinel}-QUESTION` }), headers: { Authorization: `Bearer ${sentinel}-TOKEN` } },
      response: { status, data: { detail: code ? { code, message: sentinel } : sentinel, ...extra }, headers: {} },
    },
  };
}

/** Every attribute value and the document title: used to prove that no text lands in an attribute. */
export function allAttributeValues(root: ParentNode = document): string[] {
  const out: string[] = [document.title];
  for (const el of Array.from(root.querySelectorAll("*"))) for (const attr of Array.from(el.attributes)) out.push(attr.value);
  return out;
}

export const CONSOLE_METHODS = ["log", "warn", "error", "info", "debug"] as const;

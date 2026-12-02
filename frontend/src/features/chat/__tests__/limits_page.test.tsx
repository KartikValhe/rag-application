// Step 6b-9: limits and capacity on the chat page. The REAL turn controller over synthetic streams (real stream client, fake fetch),
// a manual clock for the countdown and the polling. Vitest and jsdom. No backend, no provider, no real stream.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createUseChatTurnController } from "../controller/ChatTurnController";
import { chatSession } from "../session/chatSession";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { fillSlots } from "../i18n/format";
import { resetLanguageStore } from "../i18n/languageStore";
import { CLASS_A, CONSOLE_METHODS, SUBJ_MATH, renderChatPage } from "./pageHarness";
import { detail, jsonResponse, settle, type Responder } from "./streamHarness";
import { CITATIONS, META, SERVER_MESSAGE_SENTINEL, STREAMS, wire } from "./chatStreams";
import { makeTurnRig, streamOf, type MessageListItem, type TurnRig } from "./turnRig";

vi.mock("@/features/branding", () => ({
  useBranding: () => ({
    branding: { tenant_id: "t1", name: "Acme Academy", display_name: "Acme Academy", logo_url: null, favicon_url: null, footer_text: "" },
    isLoading: false,
    isCustomTheme: false,
    tenantSlug: "acme",
    refreshBranding: vi.fn(),
  }),
}));
vi.mock("@/theme/ThemeProvider", () => ({
  useTheme: () => ({ theme: "light", setTheme: vi.fn(), resolvedTheme: "light", tenantSlug: "acme" }),
}));

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetLanguageStore();
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  // Nothing logs, in any test of this file (React warnings included).
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

// ---- helpers ----

type ListMessages = NonNullable<Parameters<typeof makeTurnRig>[0]["listMessages"]>;

async function mount(responders: Responder[], listMessages?: ListMessages, userId = "user-1") {
  const rig = makeTurnRig({ responders, listMessages });
  const useController = createUseChatTurnController(rig.deps);
  const utils = renderChatPage({ useController, userId });
  await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
  await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
  return { rig, ...utils };
}

const box = () => screen.getByLabelText(en["aria.composer"]) as HTMLTextAreaElement;
const status = () => screen.getByRole("status", { name: en["aria.status"] });
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const maybeButton = (name: string) => screen.queryByRole("button", { name }) as HTMLButtonElement | null;
/** Text on the page outside the status region (which repeats notices for screen readers). */
const visible = (matcher: string | RegExp): HTMLElement[] => screen.queryAllByText(matcher).filter((el) => !el.closest('[role="status"]'));

async function ask(question: string) {
  await userEvent.type(box(), question);
  await userEvent.keyboard("{Enter}");
}
/** Let the turn finish and the page render it. */
async function settleTurn(rig: TurnRig) {
  await act(async () => {
    for (let i = 0; i < 30; i++) await settle();
    rig.frames.run();
  });
}
/** Move the manual clock, inside act, so React renders what the store published. */
async function tick(rig: TurnRig, ms: number) {
  await act(async () => {
    await rig.time.advance(ms);
    rig.frames.run();
  });
}

const busy = (code: string, seconds?: number): Responder => () => jsonResponse(429, detail(code, SERVER_MESSAGE_SENTINEL, seconds === undefined ? {} : { retry_after_seconds: seconds }));
const retryText = (n: number) => fillSlots(en["limit.retry"], { n });
const STORED: MessageListItem["items"][number] = {
  id: META.message_id,
  role: "assistant",
  content: "A stored answer about props [S1].",
  created_at: "2026-12-01T10:00:00Z",
  route: "rag",
  outcome: "answered",
  language: "en",
  citations: [CITATIONS[0]],
  feedback: null,
  partial: false,
};
const PENDING_ROW = { ...STORED, content: "", outcome: "pending", citations: [] };
const page = (...items: MessageListItem["items"]): MessageListItem => ({ items, has_more: false });
const DIES = streamOf([wire.meta(), wire.token("Props are")]);

// ---- the countdown ----

describe("the countdown on the page", () => {
  it("shows our own reason, the seconds from the server, a disabled Try again, and counts down once per second", async () => {
    const { rig } = await mount([busy("chat_rate_limit_exceeded", 6), streamOf(STREAMS.answered)]);
    await ask("Q?");
    await settleTurn(rig);
    expect(visible(CHAT_ERROR_TEXTS.chat_rate_limit_exceeded.en).length).toBe(1);
    expect(visible(retryText(6)).length).toBe(1);
    expect(button(en["error.retry"]).disabled).toBe(true);
    expect(document.body.innerHTML).not.toContain(SERVER_MESSAGE_SENTINEL);
    expect(maybeButton(en["error.askAgain"])).toBeNull();
    for (const left of [5, 4, 3]) {
      await tick(rig, 1000);
      expect(visible(retryText(left)).length).toBe(1);
      expect(button(en["error.retry"]).disabled).toBe(true);
    }
    expect(rig.fetch.calls.length).toBe(1);
  });

  it("enables Try again when the wait ends, never sends by itself, and Try again sends the SAME id", async () => {
    const { rig } = await mount([busy("chat_busy", 3), streamOf(STREAMS.answered)]);
    await ask("Q?");
    await settleTurn(rig);
    await tick(rig, 2999);
    expect(button(en["error.retry"]).disabled).toBe(true);
    await tick(rig, 1);
    expect(button(en["error.retry"]).disabled).toBe(false);
    expect(visible(en["limit.ready"]).length).toBe(1);
    await tick(rig, 5 * 60_000);
    expect(rig.fetch.calls.length).toBe(1);
    await userEvent.click(button(en["error.retry"]));
    await settleTurn(rig);
    expect(rig.fetch.calls.length).toBe(2);
    expect(rig.requestId(1)).toBe(rig.requestId(0));
    expect(visible(en["limit.ready"]).length).toBe(0);
  });

  it("announces the countdown at the start, then only when it ends, never per second; the countdown text itself is not live", async () => {
    const { rig } = await mount([busy("chat_busy", 10), streamOf(STREAMS.answered)]);
    await ask("Q?");
    await settleTurn(rig);
    const region = status();
    const atStart = region.textContent ?? "";
    expect(atStart).toContain(CHAT_ERROR_TEXTS.chat_busy.en);
    expect(atStart).toContain(retryText(10));
    let changes = 0;
    const observer = new MutationObserver((records) => {
      changes += records.length;
    });
    observer.observe(region, { childList: true, subtree: true, characterData: true });
    for (let i = 0; i < 9; i++) await tick(rig, 1000);
    expect(region.textContent).toBe(atStart);
    await act(async () => {
      await settle();
    });
    expect(changes).toBe(0);
    await tick(rig, 1000);
    expect(region.textContent).toBe(en["limit.ready"]);
    await act(async () => {
      await settle();
    });
    expect(changes).toBeGreaterThan(0);
    observer.disconnect();
    // The visible countdown line is outside every live region. Step 6b-13 (changed): it now sits inside the newest message, which is
    // inside the message log; the log is aria-live="off", so it is still not a live region (and the old check is kept for the rest).
    const line = screen.getByTestId("limit-countdown");
    expect(line.closest('[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"]')).toBeNull();
    expect(line.closest('[role="log"]')?.getAttribute("aria-live")).toBe("off");
    expect(line.closest('[data-testid="message-item"]')).not.toBeNull();
  });

  it("a wait above 120 s shows 'a few minutes' and keeps the button disabled until the real time has passed", async () => {
    const { rig } = await mount([busy("chat_rate_limit_exceeded", 300), streamOf(STREAMS.answered)]);
    await ask("Q?");
    await settleTurn(rig);
    expect(visible(en["limit.retryMinutes"]).length).toBe(1);
    expect(visible(/\d+ seconds/).length).toBe(0);
    await tick(rig, 150_000);
    expect(visible(en["limit.retryMinutes"]).length).toBe(1);
    expect(button(en["error.retry"]).disabled).toBe(true);
    await tick(rig, 31_000); // 119 s left: the number shows
    expect(visible(retryText(119)).length).toBe(1);
    await tick(rig, 118_999);
    expect(button(en["error.retry"]).disabled).toBe(true);
    await tick(rig, 1);
    expect(button(en["error.retry"]).disabled).toBe(false);
  });

  it("Send is disabled while the countdown runs, though the box stays usable; Enter sends nothing", async () => {
    const { rig } = await mount([busy("chat_busy", 5), streamOf(STREAMS.answered)]);
    await ask("first");
    await settleTurn(rig);
    expect(box().disabled).toBe(false);
    await userEvent.type(box(), "an edited question");
    expect(box().value).toBe("an edited question");
    expect(button(en["composer.send"]).disabled).toBe(true);
    await userEvent.keyboard("{Enter}");
    await settleTurn(rig);
    expect(rig.fetch.calls.length).toBe(1);
    expect(box().value).toBe("an edited question");
  });

  it("an edited question: when the wait ends Try again is replaced by Send, and Send uses a NEW id", async () => {
    const { rig } = await mount([busy("chat_busy", 4), streamOf(STREAMS.answered)]);
    await ask("first");
    await settleTurn(rig);
    await userEvent.type(box(), "the edited question");
    expect(maybeButton(en["error.retry"])).not.toBeNull();
    await tick(rig, 4000);
    expect(maybeButton(en["error.retry"])).toBeNull();
    expect(button(en["composer.send"]).disabled).toBe(false);
    await userEvent.click(button(en["composer.send"]));
    await settleTurn(rig);
    expect(rig.fetch.calls.length).toBe(2);
    expect(rig.question(1)).toBe("the edited question");
    expect(rig.requestId(1)).not.toBe(rig.requestId(0));
  });

  it("an untouched question: when the wait ends Try again is on, and Send stays off (the box is empty)", async () => {
    const { rig } = await mount([busy("chat_busy", 2), streamOf(STREAMS.answered)]);
    await ask("first");
    await settleTurn(rig);
    await tick(rig, 2000);
    expect(button(en["error.retry"]).disabled).toBe(false);
    expect(button(en["composer.send"]).disabled).toBe(true);
  });

  const CASES: Array<{ name: string; responder: Responder; code: string; seconds: number }> = [
    { name: "429 chat_rate_limit_exceeded", responder: busy("chat_rate_limit_exceeded", 9), code: "chat_rate_limit_exceeded", seconds: 9 },
    { name: "429 chat_stream_in_progress", responder: busy("chat_stream_in_progress", 4), code: "chat_stream_in_progress", seconds: 4 },
    { name: "429 chat_busy", responder: busy("chat_busy", 11), code: "chat_busy", seconds: 11 },
    { name: "503 service_unavailable", responder: () => jsonResponse(503, detail("service_unavailable", SERVER_MESSAGE_SENTINEL)), code: "service_unavailable", seconds: 60 },
    { name: "500 internal_error", responder: () => jsonResponse(500, detail("internal_error", SERVER_MESSAGE_SENTINEL)), code: "internal_error", seconds: 15 },
  ];
  for (const c of CASES) {
    it(`${c.name}: our own text, a countdown, and never the server's words`, async () => {
      const { rig } = await mount([c.responder, streamOf(STREAMS.answered)]);
      await ask("Q?");
      await settleTurn(rig);
      expect(visible(CHAT_ERROR_TEXTS[c.code].en).length).toBe(1);
      expect(visible(c.seconds > 120 ? en["limit.retryMinutes"] : retryText(c.seconds)).length).toBe(1);
      expect(button(en["error.retry"]).disabled).toBe(true);
      expect(document.body.innerHTML).not.toContain(SERVER_MESSAGE_SENTINEL);
    });
  }

  it("a wait with no retry_after_seconds uses the documented default (503: shown as that many seconds)", async () => {
    const { rig } = await mount([() => jsonResponse(503, detail("service_unavailable", SERVER_MESSAGE_SENTINEL)), streamOf(STREAMS.answered)]);
    await ask("Q?");
    await settleTurn(rig);
    expect(visible(/Try again in \d+ seconds/).length + visible(en["limit.retryMinutes"]).length).toBe(1);
  });

  it("a visible tab after a sleep shows the right remaining time at once", async () => {
    const { rig } = await mount([busy("chat_busy", 90), streamOf(STREAMS.answered)]);
    await ask("Q?");
    await settleTurn(rig);
    expect(visible(retryText(90)).length).toBe(1);
    rig.time.jump(61_000);
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
    });
    expect(visible(retryText(29)).length).toBe(1);
  });

  it("logout (session end) clears the countdown, and a second user sees none of it", async () => {
    const { rig } = await mount([busy("chat_busy", 60)]);
    await ask("Q?");
    await settleTurn(rig);
    expect(visible(retryText(60)).length).toBe(1);
    act(() => chatSession.end());
    await settleTurn(rig);
    expect(visible(/Try again in/).length).toBe(0);
    expect(visible(en["limit.ready"]).length).toBe(0);
    expect(maybeButton(en["error.retry"])).toBeNull();
    expect(rig.time.pending()).toBe(0);
  });

  it("leaving the page leaves no timer", async () => {
    const { rig, unmount } = await mount([busy("chat_busy", 60)]);
    await ask("Q?");
    await settleTurn(rig);
    expect(rig.time.pending()).toBe(1);
    unmount();
    expect(rig.time.pending()).toBe(0);
  });
});

// ---- polling ----

describe("polling for a stored answer", () => {
  it("shows 'Still working on your answer' while it waits, then the stored answer with its source chip", async () => {
    let call = 0;
    const { rig } = await mount([DIES], async () => (++call === 1 ? page(PENDING_ROW) : page(STORED)));
    await ask("What is a prop?");
    await settleTurn(rig);
    expect(visible(en["poll.working"]).length).toBe(1);
    expect(status().textContent).toBe(en["poll.working"]);
    expect(maybeButton(en["error.askAgain"])).toBeNull();
    expect(visible(en["stream.interrupted"]).length).toBe(0);
    await tick(rig, 3000);
    expect(visible(en["poll.working"]).length).toBe(1);
    await tick(rig, 5000);
    await waitFor(() => expect(visible(en["poll.working"]).length).toBe(0));
    expect(screen.getByText(/A stored answer about props/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Source 1" })).toBeTruthy();
    expect(status().textContent).toContain(en["status.ready"]);
  });

  it("gives up at the cap: the interrupted notice and Ask again", async () => {
    const { rig } = await mount([DIES, streamOf(STREAMS.answered)], async () => page(PENDING_ROW));
    await ask("What is a prop?");
    await settleTurn(rig);
    await tick(rig, 200_000);
    expect(visible(en["poll.working"]).length).toBe(0);
    expect(visible(en["stream.interrupted"]).length).toBe(1);
    await userEvent.click(button(en["error.askAgain"]));
    await settleTurn(rig);
    expect(rig.fetch.calls.length).toBe(2);
    expect(rig.requestId(1)).not.toBe(rig.requestId(0));
  });

  it("the question box stays free while polling; sending something new stops the polling", async () => {
    const { rig } = await mount([DIES, streamOf(STREAMS.answered)], async () => page(PENDING_ROW));
    await ask("first");
    await settleTurn(rig);
    expect(button(en["composer.send"]).disabled).toBe(true); // empty box
    await ask("second");
    await settleTurn(rig);
    expect(rig.fetch.calls.length).toBe(2);
    const calls = rig.listCalls.length;
    await tick(rig, 120_000);
    expect(rig.listCalls.length).toBe(calls);
    expect(visible(en["poll.working"]).length).toBe(0);
  });

  it("409 duplicate_request: the stored answer is reloaded and shown; the plain notice is gone", async () => {
    const { rig } = await mount(
      [() => jsonResponse(409, detail("duplicate_request", SERVER_MESSAGE_SENTINEL, { message_id: META.message_id, outcome: "answered" }))],
      async () => page(STORED),
    );
    await ask("What is a prop?");
    await settleTurn(rig);
    await tick(rig, 0);
    await waitFor(() => expect(screen.getByText(/A stored answer about props/)).toBeTruthy());
    expect(visible(en["notice.duplicate"]).length).toBe(0);
    expect(document.body.innerHTML).not.toContain(SERVER_MESSAGE_SENTINEL);
    expect(rig.fetch.calls.length).toBe(1);
  });

  it("a visible tab again polls at once (one call in flight)", async () => {
    let calls = 0;
    const { rig } = await mount([DIES], async () => {
      calls += 1;
      return page(calls >= 2 ? STORED : PENDING_ROW);
    });
    await ask("What is a prop?");
    await settleTurn(rig);
    await tick(rig, 3000);
    expect(calls).toBe(1);
    await tick(rig, 1000);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await settle();
      await settle();
    });
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() => expect(screen.getByText(/A stored answer about props/)).toBeTruthy());
  });

  it("logout while polling stops it and shows nothing of the old chat", async () => {
    const { rig } = await mount([DIES], async () => page(PENDING_ROW));
    await ask("What is a prop?");
    await settleTurn(rig);
    act(() => chatSession.end());
    await settleTurn(rig);
    expect(visible(en["poll.working"]).length).toBe(0);
    expect(screen.queryByText("What is a prop?")).toBeNull();
    const calls = rig.listCalls.length;
    await tick(rig, 120_000);
    expect(rig.listCalls.length).toBe(calls);
    expect(rig.time.pending()).toBe(0);
  });

  it("leaving the page stops it", async () => {
    const { rig, unmount } = await mount([DIES], async () => page(PENDING_ROW));
    await ask("What is a prop?");
    await settleTurn(rig);
    unmount();
    expect(rig.time.pending()).toBe(0);
  });
});

// ---- the labels ----

describe("the new labels", () => {
  it("exist in English and Marathi, with the slot only where a number is shown", () => {
    for (const key of ["limit.retry", "limit.retryMinutes", "limit.ready", "poll.working"] as const) {
      expect(en[key].length).toBeGreaterThan(3);
      expect(mr[key].length).toBeGreaterThan(3);
    }
    expect(en["limit.retry"]).toContain("{n}");
    expect(en["limit.retry"]).toBe("Try again in {n} seconds");
    expect(en["limit.retryMinutes"]).toBe("Try again in a few minutes");
    expect(en["limit.ready"]).toBe("You can try again now");
    expect(en["poll.working"]).toBe("Still working on your answer");
    expect(en["limit.retryMinutes"]).not.toContain("{n}");
  });
});

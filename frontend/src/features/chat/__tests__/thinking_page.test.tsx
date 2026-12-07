// Step 6b-13: the "thinking" state of the chat page. From the moment the student presses Send until the first token arrives, the
// assistant position shows three dots. Vitest and jsdom; a fake controller (state set by hand) and the real controller over
// synthetic streams. No backend, no network, no provider. The 8-second line uses an injected manual clock.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createUseChatTurnController } from "../controller/ChatTurnController";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { resetLanguageStore, setUiLanguage } from "../i18n/languageStore";
import { THINKING_SLOW_MS } from "../page/thinkingRules";
import { CLASS_A, CONSOLE_METHODS, SUBJ_MATH, createFakeController, renderChatPage, turnState, type FakeController } from "./pageHarness";
import { openStream, settle, type ControlledBody, type Responder } from "./streamHarness";
import { STREAMS, errorStream, wire } from "./chatStreams";
import { makeTurnRig, streamOf, type TurnRig } from "./turnRig";
import { createManualTime, type ManualTime } from "./timeRig";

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
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const indicator = () => screen.queryByTestId("thinking-indicator");
const status = () => screen.getByRole("status", { name: en["aria.status"] });
const box = () => screen.getByLabelText(en["aria.composer"]) as HTMLTextAreaElement;

async function chooseScope() {
  await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
  await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
}

/** A page with a fake controller that starts a running turn on Send. The test then moves the turn along by hand. */
async function pageWithFakeTurn(time?: ManualTime): Promise<FakeController> {
  const fake = createFakeController({ startsTurnOnSend: true });
  renderChatPage({ fake, timers: time });
  await chooseScope();
  return fake;
}

async function sendQuestion(question = "What is a prime?") {
  await userEvent.type(box(), question);
  await userEvent.click(screen.getByRole("button", { name: en["composer.send"] }));
}

const turnWith = (over: Parameters<typeof turnState>[0]) => {
  const state = turnState(over);
  return { state, turns: [{ id: "t-1", question: "What is a prime?", turn: state }] };
};

function reduceMotion(reduce: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduce && query.includes("prefers-reduced-motion"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    onchange: null,
    dispatchEvent: () => false,
  }));
}

describe("when it appears", () => {
  it("at once on Send, before any stream event, in the assistant position under the student's message", async () => {
    const fake = await pageWithFakeTurn();
    expect(indicator()).toBeNull();
    await sendQuestion();
    // Nothing was fed to the controller after Send: no event, no token, no frame. The dots are already there.
    expect(fake.sent).toEqual(["What is a prime?"]);
    const dots = indicator();
    expect(dots).not.toBeNull();
    const item = dots!.closest('[data-testid="message-item"]') as HTMLElement;
    expect(item).not.toBeNull();
    const student = within(item).getByTestId("message-student");
    expect(student.textContent).toContain("What is a prime?");
    const assistant = dots!.closest('[data-testid="message-assistant"]') as HTMLElement;
    expect(assistant).not.toBeNull();
    expect(student.compareDocumentPosition(assistant) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(item.querySelector("[data-answer]")).toBeNull();
    expect(within(dots!).getAllByTestId("thinking-dot").length).toBe(3);
  });

  it("is quiet for a screen reader apart from the one status line: the dots are hidden from it and are not a live region", async () => {
    await pageWithFakeTurn();
    await sendQuestion();
    const dots = indicator()!;
    expect(dots.getAttribute("aria-hidden")).toBe("true");
    expect(dots.closest('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])')).toBeNull();
    expect(dots.textContent).toBe("");
  });
});

describe("when it goes away", () => {
  const ENDINGS: Array<[string, Parameters<typeof turnState>[0]]> = [
    ["the first token", { phase: "streaming", text: "A pr", language: "en" }],
    ["a replace (a refusal that arrives at once)", { phase: "streaming", text: "I could not find this.", replaced: true, outcome: "refused_by_model", language: "en" }],
    ["done with an answer", { phase: "done", text: "A prime is a number.", outcome: "answered", language: "en" }],
    ["done with no text at all (a tokenless ending)", { phase: "done", text: "", outcome: "answered", language: "en" }],
    ["an error", { phase: "error", text: "", errorCode: "internal_error" }],
    ["Stop (cancelled)", { phase: "cancelled", text: "" }],
    ["an interrupted stream", { phase: "interrupted", text: "" }],
  ];
  it.each(ENDINGS)("%s", async (_name, over) => {
    const fake = await pageWithFakeTurn();
    await sendQuestion();
    expect(indicator()).not.toBeNull();
    act(() => fake.set(turnWith(over)));
    expect(indicator()).toBeNull();
  });

  it("the meta event alone (the stream is open, no token yet) keeps the dots", async () => {
    const fake = await pageWithFakeTurn();
    await sendQuestion();
    act(() => fake.set(turnWith({ phase: "streaming", text: "", messageId: "m-1", route: "rag", language: "en" })));
    expect(indicator()).not.toBeNull();
  });

  it("the dots belong to the turn that is waiting: an older, finished turn never shows them", async () => {
    const done = turnState({ phase: "done", text: "Earlier answer.", language: "en" });
    const running = turnState({ phase: "connecting" });
    const fake = createFakeController({ state: running, turns: [{ id: "a", question: "First?", turn: done }, { id: "b", question: "Second?", turn: running }] });
    renderChatPage({ fake });
    await screen.findByText("Second?");
    expect(screen.getAllByTestId("thinking-indicator").length).toBe(1);
    const second = screen.getByText("Second?").closest('[data-testid="message-item"]') as HTMLElement;
    expect(within(second).getByTestId("thinking-indicator")).toBeTruthy();
  });
});

describe("with the real controller over a synthetic stream", () => {
  interface Hand {
    body: ControlledBody | null;
    responder: Responder;
  }
  function handFed(): Hand {
    const hand: Hand = {
      body: null,
      responder: (call) => {
        const s = openStream(call.signal);
        hand.body = s.body;
        return s.response;
      },
    };
    return hand;
  }
  async function mount(responders: Responder[]) {
    const rig = makeTurnRig({ responders });
    renderChatPage({ useController: createUseChatTurnController(rig.deps) });
    await chooseScope();
    return rig;
  }
  async function feed(hand: Hand, chunk: string) {
    await waitFor(() => expect(hand.body).not.toBeNull());
    await act(async () => {
      hand.body!.push(chunk);
      await settle();
      await settle();
    });
  }
  async function frame(rig: TurnRig) {
    await act(async () => {
      rig.frames.run();
      await settle();
    });
  }
  async function finish(rig: TurnRig) {
    await act(async () => {
      for (let i = 0; i < 20; i++) await settle();
      rig.frames.run();
    });
  }

  it("shows at once on Send, stays through the meta event, and goes at the first token", async () => {
    const hand = handFed();
    const rig = await mount([hand.responder]);
    await sendQuestion("Why?");
    expect(indicator()).not.toBeNull();
    await feed(hand, wire.meta());
    await frame(rig);
    expect(indicator()).not.toBeNull();
    await feed(hand, wire.token("Because"));
    await frame(rig);
    expect(indicator()).toBeNull();
    expect(screen.getByText(/Because/)).toBeTruthy();
  });

  it("Stop while thinking removes the dots (the Stop button takes the place of Send)", async () => {
    const hand = handFed();
    const rig = await mount([hand.responder]);
    await sendQuestion("Why?");
    expect(indicator()).not.toBeNull();
    // Changed on purpose (step 6b-12b): a pointer tap on Stop in the first 400 ms after a send is ignored (a double tap on Send must not
    // stop the answer it started). This test presses Stop as a deliberate stop, so the clock the guard reads is moved past 400 ms.
    const realNow = performance.now.bind(performance);
    const clock = vi.spyOn(performance, "now").mockImplementation(() => realNow() + 500);
    await userEvent.click(screen.getByRole("button", { name: en["composer.stop"] }));
    clock.mockRestore();
    await finish(rig);
    expect(rig.fetch.calls[0].signal?.aborted).toBe(true);
    expect(indicator()).toBeNull();
  });

  it.each([
    ["a refusal that arrives at once (replace, done)", STREAMS.refused_by_model],
    ["a timetable answer that arrives at once", STREAMS.schedule_answered],
    ["a stream that ends with no token at all", [wire.meta(), wire.done("answered")]],
    ["an error event before any token", errorStream("answer_unavailable", false)],
  ])("%s: the dots are gone when the turn ends", async (_name, script) => {
    const rig = await mount([streamOf(script)]);
    await sendQuestion("Why?");
    await finish(rig);
    expect(indicator()).toBeNull();
  });
});

describe("the 8-second line (injected clock)", () => {
  it("appears after 8 seconds without a token, not before, with no other timer and no delay before the dots", async () => {
    const time = createManualTime();
    await pageWithFakeTurn(time);
    await sendQuestion();
    // No artificial delay: the dots are in the page now, and the only timer is the one for the extra line.
    expect(indicator()).not.toBeNull();
    expect(time.delays).toEqual([THINKING_SLOW_MS]);
    expect(screen.queryByText(en["thinking.slow"])).toBeNull();
    await act(async () => time.advance(THINKING_SLOW_MS - 1));
    expect(screen.queryByText(en["thinking.slow"])).toBeNull();
    await act(async () => time.advance(1));
    const hint = screen.getByText(en["thinking.slow"]);
    expect(hint.closest('[data-testid="message-assistant"]')).not.toBeNull();
    expect(indicator()).not.toBeNull();
    // Quiet: it is not announced.
    expect(hint.closest('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])')).toBeNull();
    expect(status().textContent).not.toContain(en["thinking.slow"]);
  });

  it("goes away with the dots at the first token, and its timer is cleared", async () => {
    const time = createManualTime();
    const fake = await pageWithFakeTurn(time);
    await sendQuestion();
    await act(async () => time.advance(THINKING_SLOW_MS));
    expect(screen.getByText(en["thinking.slow"])).toBeTruthy();
    act(() => fake.set(turnWith({ phase: "streaming", text: "Hel", language: "en" })));
    expect(screen.queryByText(en["thinking.slow"])).toBeNull();
    expect(indicator()).toBeNull();
    expect(time.pending()).toBe(0);
  });

  it("a token before 8 seconds means the line never shows, and no timer is left behind", async () => {
    const time = createManualTime();
    const fake = await pageWithFakeTurn(time);
    await sendQuestion();
    await act(async () => time.advance(3000));
    act(() => fake.set(turnWith({ phase: "streaming", text: "Hel", language: "en" })));
    expect(time.pending()).toBe(0);
    await act(async () => time.advance(20_000));
    expect(screen.queryByText(en["thinking.slow"])).toBeNull();
  });

  it("an end without a token (an error, Stop) clears the timer as well", async () => {
    const time = createManualTime();
    const fake = await pageWithFakeTurn(time);
    await sendQuestion();
    act(() => fake.set(turnWith({ phase: "error", text: "", errorCode: "internal_error" })));
    expect(time.pending()).toBe(0);
    await act(async () => time.advance(20_000));
    expect(screen.queryByText(en["thinking.slow"])).toBeNull();
  });
});

describe("reduced motion", () => {
  it("with no preference the dots carry an animation class (and only the motion-safe form of it)", async () => {
    reduceMotion(false);
    await pageWithFakeTurn();
    await sendQuestion();
    const dots = screen.getAllByTestId("thinking-dot");
    expect(dots.length).toBe(3);
    for (const dot of dots) {
      expect(dot.className).toMatch(/motion-safe:animate-thinking-dot/);
      expect(dot.className).not.toMatch(/(^|\s)animate-/);
    }
  });

  it("with prefers-reduced-motion the dots have no animation class at all, and the texts are the same", async () => {
    reduceMotion(true);
    const time = createManualTime();
    await pageWithFakeTurn(time);
    await sendQuestion();
    const dots = screen.getAllByTestId("thinking-dot");
    expect(dots.length).toBe(3);
    for (const dot of dots) expect(dot.className).not.toMatch(/animate-/);
    expect(indicator()!.className).not.toMatch(/animate-/);
    expect(status().textContent).toBe(en["status.thinking"]);
    await act(async () => time.advance(THINKING_SLOW_MS));
    expect(screen.getByText(en["thinking.slow"])).toBeTruthy();
  });
});

describe("what is announced while waiting", () => {
  it("exactly one polite region exists, it says Thinking once at Send, and nothing is written to it while the wait goes on", async () => {
    const time = createManualTime();
    await pageWithFakeTurn(time);
    expect(status().textContent).toBe("");
    await sendQuestion();
    expect(status().textContent).toBe(en["status.thinking"]);
    const main = screen.getByRole("main");
    const live = main.querySelectorAll('[role="status"], [role="alert"], [aria-live]:not([aria-live="off"])');
    expect(live.length).toBe(1);
    expect(live[0]).toBe(status());
    const writes: string[] = [];
    const observer = new MutationObserver(() => writes.push(status().textContent ?? ""));
    observer.observe(status(), { childList: true, subtree: true, characterData: true });
    for (let i = 0; i < 12; i++) await act(async () => time.advance(1000)); // twelve seconds, past the 8-second line
    await Promise.resolve();
    observer.disconnect();
    expect(writes).toEqual([]);
    expect(status().textContent).toBe(en["status.thinking"]);
  });

  it("the first token and later tokens write nothing into it, and at the end it says the ready line; no text of the answer", async () => {
    const fake = await pageWithFakeTurn();
    await sendQuestion();
    const writes: string[] = [];
    const observer = new MutationObserver(() => writes.push(status().textContent ?? ""));
    observer.observe(status(), { childList: true, subtree: true, characterData: true });
    act(() => fake.set(turnWith({ phase: "streaming", text: "Hel", language: "en" })));
    act(() => fake.set(turnWith({ phase: "streaming", text: "Hello wor", language: "en" })));
    await Promise.resolve();
    observer.disconnect();
    expect(writes).toEqual([]);
    expect(status().textContent).toBe(en["status.thinking"]);
    act(() => fake.set(turnWith({ phase: "done", text: "Hello.", language: "en", outcome: "answered" })));
    expect(status().textContent).toBe(en["status.ready"]);
  });

  it("the texts exist in both languages and the Marathi ones are used when Marathi is on", async () => {
    expect(en["status.thinking"]).not.toBe(mr["status.thinking"]);
    expect(en["thinking.slow"]).not.toBe(mr["thinking.slow"]);
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "true");
    const time = createManualTime();
    await pageWithFakeTurn(time);
    act(() => setUiLanguage("mr"));
    await userEvent.type(screen.getByLabelText(mr["aria.composer"]), "प्रश्न");
    await userEvent.click(screen.getByRole("button", { name: mr["composer.send"] }));
    expect(screen.getByRole("status", { name: mr["aria.status"] }).textContent).toBe(mr["status.thinking"]);
    await act(async () => time.advance(THINKING_SLOW_MS));
    expect(screen.getByText(mr["thinking.slow"])).toBeTruthy();
  });
});

describe("the 6b-9 states take over", () => {
  it("while the app looks for a stored answer the dots are gone, the polling line shows, and the status says so", async () => {
    const fake = await pageWithFakeTurn();
    await sendQuestion();
    expect(indicator()).not.toBeNull();
    act(() => fake.set({ ...turnWith({ phase: "interrupted", text: "" }), polling: true }));
    expect(indicator()).toBeNull();
    expect(screen.getByTestId("poll-working").textContent).toBe(en["poll.working"]);
    expect(status().textContent).toBe(en["poll.working"]);
    // The polling line sits inside the message item, in the flow, under the question.
    expect(screen.getByTestId("poll-working").closest('[data-testid="message-item"]')).not.toBeNull();
  });
});

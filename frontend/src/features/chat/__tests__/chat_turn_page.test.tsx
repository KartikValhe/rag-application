// Step 6b-7: the chat page with the REAL turn controller, over synthetic streams (the real stream client, a fake fetch, a manual
// clock and a manual frame scheduler). No backend, no network, no provider. Vitest and jsdom.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createUseChatTurnController } from "../controller/ChatTurnController";
import { chatSession } from "../session/chatSession";
import { defaultRenderMath } from "../math/defaultMathRenderer";
import { fillRetrySlot } from "../errors/chatErrors";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts";
import { en } from "../i18n/en";
import { resetLanguageStore } from "../i18n/languageStore";
import { CLASS_A, CONSOLE_METHODS, SUBJ_MATH, renderChatPage, setUser } from "./pageHarness";
import { detail, jsonResponse, openStream, settle, type ControlledBody, type Responder } from "./streamHarness";
import { REFUSAL_TEXT, SERVER_MESSAGE_SENTINEL, STREAMS, errorStream, wire } from "./chatStreams";
import { makeTurnRig, streamOf, type TurnRig } from "./turnRig";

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
  // Nothing logs, in any test of this file (React warnings included).
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

// ---- helpers ----

interface Hand {
  body: ControlledBody | null;
  responder: Responder;
}
/** A responder that opens a stream the test feeds by hand. */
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

async function mount(responders: Responder[], options: Parameters<typeof makeTurnRig>[0] extends infer _ ? Partial<Parameters<typeof makeTurnRig>[0]> : never = {}) {
  const rig = makeTurnRig({ responders, ...options });
  const useController = createUseChatTurnController(rig.deps);
  const utils = renderChatPage({ useController });
  await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
  await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
  return { rig, ...utils };
}

/** Text that is on the page but not inside the status region (which repeats notices and errors for screen readers). */
const visibleTexts = (matcher: string | RegExp): HTMLElement[] => screen.queryAllByText(matcher).filter((el) => !el.closest('[role="status"]'));
async function findVisible(matcher: string | RegExp): Promise<HTMLElement> {
  return waitFor(() => {
    const found = visibleTexts(matcher);
    expect(found.length).toBe(1);
    return found[0];
  });
}

const box = () => screen.getByLabelText(en["aria.composer"]) as HTMLTextAreaElement;
const status = () => screen.getByRole("status", { name: en["aria.status"] });
const log = () => screen.getByRole("log");
const button = (name: string) => screen.getByRole("button", { name });
const maybeButton = (name: string) => screen.queryByRole("button", { name });
const stopButton = () => maybeButton(en["composer.stop"]);

async function ask(question: string) {
  await userEvent.type(box(), question);
  await userEvent.keyboard("{Enter}");
}

/** Run the frame that is waiting, inside act, so React renders what the controller published. */
async function frame(rig: TurnRig) {
  await act(async () => {
    rig.frames.run();
    await settle();
  });
}

async function feed(hand: Hand, chunk: string) {
  await waitFor(() => expect(hand.body).not.toBeNull());
  await act(async () => {
    hand.body!.push(chunk);
    await settle();
    await settle();
  });
}

async function finishStream(rig: TurnRig) {
  await act(async () => {
    for (let i = 0; i < 20; i++) await settle();
    rig.frames.run();
  });
}

// ---- the happy path ----

describe("a streamed answer", () => {
  it("shows the question at once, the answer only on frames, and ends with the ready status and the focus on the question box", async () => {
    const hand = handFed();
    const { rig } = await mount([hand.responder]);
    await ask("What is a prop?");
    expect(await screen.findByText("What is a prop?")).toBeTruthy();
    // Step 6b-13 (changed): "Thinking…" replaces "Working on your answer…" as the one running line (announced at Send).
    expect(status().textContent).toBe(en["status.thinking"]);
    expect(log().getAttribute("aria-busy")).toBe("true");
    expect(stopButton()).not.toBeNull();
    // Step 6b-13 (changed): Stop is in the place of Send while the turn runs, so Send is gone (it used to be on screen and disabled).
    expect(maybeButton(en["composer.send"])).toBeNull();

    await feed(hand, wire.meta() + wire.token("A prop is") + wire.token(" an input"));
    // 2 tokens arrived, but nothing is drawn before a frame.
    expect(screen.queryByText(/A prop is an input/)).toBeNull();
    await frame(rig);
    expect(screen.getByText(/A prop is an input/)).toBeTruthy();
    expect(stopButton()).not.toBeNull();

    await feed(hand, wire.token(" [S1].") + wire.citations() + wire.done("answered"));
    await finishStream(rig);
    // Since 6b-8 the [S1] token is a chip (a button), so the sentence is no longer one text node: read the text of the answer.
    expect(document.querySelector("[data-answer]")?.textContent).toContain("A prop is an input [S1].");
    expect(stopButton()).toBeNull();
    expect(status().textContent).toBe(en["status.ready"]);
    expect(log().getAttribute("aria-busy")).not.toBe("true");
    expect(document.activeElement).toBe(box());
    expect(maybeButton(en["error.retry"])).toBeNull();
    expect(maybeButton(en["error.askAgain"])).toBeNull();
  });

  it("the class and subject are locked once the conversation exists", async () => {
    const { rig } = await mount([streamOf(STREAMS.answered)]);
    await ask("Q?");
    await finishStream(rig);
    await waitFor(() => expect(document.querySelector("select")).toBeNull());
  });

  it("the default controller of the page is the real one: no 'not switched on' line, and Send works once a scope is chosen", async () => {
    renderChatPage({ fake: null });
    await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
    await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
    await userEvent.type(box(), "hello");
    expect((button(en["composer.send"]) as HTMLButtonElement).disabled).toBe(false);
    expect(document.body.textContent).not.toMatch(/not switched on/i);
  });

  it("a replace swaps the whole answer: none of the earlier text stays anywhere in the page", async () => {
    const hand = handFed();
    const { rig } = await mount([hand.responder]);
    await ask("Q?");
    await feed(hand, wire.meta() + wire.token("EARLIER-MODEL-TEXT"));
    await frame(rig);
    expect(screen.getByText(/EARLIER-MODEL-TEXT/)).toBeTruthy();
    await feed(hand, wire.replace(REFUSAL_TEXT, "refused_by_model"));
    await waitFor(() => expect(screen.getByText(REFUSAL_TEXT)).toBeTruthy());
    expect(document.body.textContent).not.toContain("EARLIER-MODEL-TEXT");
    await feed(hand, wire.done("refused_by_model"));
    await finishStream(rig);
    expect(document.body.textContent).not.toContain("EARLIER-MODEL-TEXT");
    expect(visibleTexts(en["notice.refused"]).length).toBe(1);
  });
});

// ---- notices and buttons, by outcome ----

describe("outcome notices", () => {
  const rows: Array<{ name: string; script: string[]; notice: string | null; askAgain: boolean }> = [
    { name: "answered", script: STREAMS.answered, notice: null, askAgain: false },
    { name: "not_found", script: STREAMS.not_found, notice: en["notice.refused"], askAgain: true },
    { name: "refused_by_model", script: STREAMS.refused_by_model, notice: en["notice.refused"], askAgain: true },
    { name: "no_valid_citations", script: STREAMS.no_valid_citations, notice: en["notice.refused"], askAgain: true },
    { name: "fallback_retrieval_only", script: STREAMS.fallback_retrieval_only, notice: en["notice.passages_only"], askAgain: false },
    { name: "truncated", script: STREAMS.truncated, notice: en["notice.truncated"], askAgain: false },
    { name: "schedule_answered", script: STREAMS.schedule_answered, notice: en["notice.schedule"], askAgain: false },
    { name: "an unknown outcome", script: STREAMS.unknown_outcome, notice: en["notice.unknown"], askAgain: false },
  ];
  for (const row of rows) {
    it(`${row.name}: ${row.notice ?? "no notice"}, ${row.askAgain ? "Ask again" : "no button"}; announced once, as plain text`, async () => {
      const { rig } = await mount([streamOf(row.script)]);
      await ask("Q?");
      await finishStream(rig);
      await waitFor(() => expect(stopButton()).toBeNull());
      const text = log().textContent ?? "";
      for (const other of [en["notice.refused"], en["notice.passages_only"], en["notice.truncated"], en["notice.schedule"], en["notice.unknown"]]) {
        if (other === row.notice) expect(text).toContain(other);
        else expect(text).not.toContain(other);
      }
      expect(status().textContent).toBe(row.notice ? `${en["status.ready"]} ${row.notice}` : en["status.ready"]);
      expect(Boolean(maybeButton(en["error.askAgain"]))).toBe(row.askAgain);
      expect(maybeButton(en["error.retry"])).toBeNull();
      // Not an error: no alert region and no error text for a refusal.
      expect(screen.queryByRole("alert")).toBeNull();
    });
  }

  it("the refusal's Ask again sends the same question as a NEW turn with a new id", async () => {
    const { rig } = await mount([streamOf(STREAMS.not_found), streamOf(STREAMS.answered)]);
    await ask("Where is Paris?");
    await finishStream(rig);
    await userEvent.click(await screen.findByRole("button", { name: en["error.askAgain"] }));
    await finishStream(rig);
    await waitFor(() => expect(rig.fetch.calls.length).toBe(2));
    expect(rig.requestId(1)).not.toBe(rig.requestId(0));
    expect(rig.question(1)).toBe("Where is Paris?");
    expect(screen.getAllByText("Where is Paris?").length).toBe(2);
    expect(document.activeElement).toBe(box());
  });
});

// ---- errors ----

describe("errors", () => {
  it("a stream error shows OUR text for the code, never the server's message, in the DOM or any attribute", async () => {
    const { rig } = await mount([streamOf(errorStream("answer_unavailable", false)), streamOf(STREAMS.answered)]);
    await ask("Q?");
    await finishStream(rig);
    await findVisible(CHAT_ERROR_TEXTS.answer_unavailable.en);
    expect(document.body.innerHTML).not.toContain(SERVER_MESSAGE_SENTINEL);
    expect(maybeButton(en["error.retry"])).toBeNull();
    expect(button(en["error.askAgain"])).toBeTruthy();
  });

  it("a partial stream error keeps the partial text on screen next to the error text", async () => {
    const { rig } = await mount([streamOf(errorStream("stream_interrupted", true))]);
    await ask("Q?");
    await finishStream(rig);
    await findVisible(CHAT_ERROR_TEXTS.stream_interrupted.en);
    expect(screen.getByText(/Props are inputs \[S1\]/)).toBeTruthy();
  });

  it("429: our own text and a countdown, Try again reuses the SAME id once the wait is over, and the page never shows the server's words", async () => {
    const { rig } = await mount([() => jsonResponse(429, detail("chat_rate_limit_exceeded", SERVER_MESSAGE_SENTINEL, { retry_after_seconds: 7 }), { "retry-after": "7" }), streamOf(STREAMS.answered)]);
    await ask("Q?");
    await finishStream(rig);
    await findVisible(CHAT_ERROR_TEXTS.chat_rate_limit_exceeded.en);
    await findVisible(fillRetrySlot(en["limit.retry"], 7));
    expect(document.body.innerHTML).not.toContain(SERVER_MESSAGE_SENTINEL);
    expect(maybeButton(en["error.askAgain"])).toBeNull();
    expect((button(en["error.retry"]) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      await rig.time.advance(7000);
    });
    expect((button(en["error.retry"]) as HTMLButtonElement).disabled).toBe(false);
    await userEvent.click(button(en["error.retry"]));
    await finishStream(rig);
    await waitFor(() => expect(rig.fetch.calls.length).toBe(2));
    expect(rig.requestId(1)).toBe(rig.requestId(0));
    expect(screen.getAllByText("Q?").length).toBe(1);
    expect(status().textContent).toBe(en["status.ready"]);
  });

  it("409 duplicate without a usable message id: the plain notice, nothing is sent again, the question box is free", async () => {
    // With a usable id the stored answer is reloaded instead (6b-9, limits_page.test.tsx and limitsStore.test.ts).
    const { rig } = await mount([() => jsonResponse(409, detail("duplicate_request", SERVER_MESSAGE_SENTINEL, { message_id: "not-a-uuid", outcome: "answered" })), streamOf(STREAMS.answered)]);
    await ask("Q?");
    await finishStream(rig);
    await findVisible(en["notice.duplicate"]);
    expect(maybeButton(en["error.retry"])).toBeNull();
    expect(maybeButton(en["error.askAgain"])).toBeNull();
    expect(rig.fetch.calls.length).toBe(1);
    await ask("a different question");
    await finishStream(rig);
    await waitFor(() => expect(rig.fetch.calls.length).toBe(2));
    expect(rig.requestId(1)).not.toBe(rig.requestId(0));
  });

  it("422: no button, the box stays free, and the edited question goes out with a new id", async () => {
    const { rig } = await mount([() => jsonResponse(422, detail("invalid_message", SERVER_MESSAGE_SENTINEL)), streamOf(STREAMS.answered)]);
    await ask("first");
    await finishStream(rig);
    await findVisible(CHAT_ERROR_TEXTS.invalid_message.en);
    expect(maybeButton(en["error.retry"])).toBeNull();
    expect(maybeButton(en["error.askAgain"])).toBeNull();
    await ask("first, edited");
    await finishStream(rig);
    await waitFor(() => expect(rig.fetch.calls.length).toBe(2));
    expect(rig.requestId(1)).not.toBe(rig.requestId(0));
  });

  it("503 chat_disabled: the page switches to the 'switched off' state", async () => {
    const { rig } = await mount([() => jsonResponse(503, detail("chat_disabled", SERVER_MESSAGE_SENTINEL))]);
    await ask("Q?");
    await finishStream(rig);
    expect(await screen.findByText(en["chat.disabled.title"])).toBeTruthy();
    expect(document.body.innerHTML).not.toContain(SERVER_MESSAGE_SENTINEL);
  });

  it("the connection dies before any response: connection text, Try again with the same id", async () => {
    const { rig } = await mount([() => Promise.reject(new TypeError("Failed to fetch")), streamOf(STREAMS.answered)]);
    await ask("Q?");
    await finishStream(rig);
    await findVisible(CHAT_ERROR_TEXTS.network_error.en);
    await userEvent.click(button(en["error.retry"]));
    await finishStream(rig);
    await waitFor(() => expect(rig.fetch.calls.length).toBe(2));
    expect(rig.requestId(1)).toBe(rig.requestId(0));
  });

  it("a stream that dies mid-answer: partial text, the interrupted notice, Ask again only", async () => {
    const { rig } = await mount([streamOf([wire.meta(), wire.token("Props are")])]);
    await ask("Q?");
    await finishStream(rig);
    // 6b-9: the stored answer is looked for first. With none found, the poll gives up at its cap and the notice appears.
    await findVisible(en["poll.working"]);
    await act(async () => {
      await rig.time.advance(200_000);
    });
    await findVisible(en["stream.interrupted"]);
    expect(screen.getByText(/Props are/)).toBeTruthy();
    expect(button(en["error.askAgain"])).toBeTruthy();
    expect(maybeButton(en["error.retry"])).toBeNull();
    expect(status().textContent).toContain(en["stream.interrupted"]);
  });

  it("a second 401 ends the session text with no button", async () => {
    const { rig } = await mount([() => jsonResponse(401, detail("invalid_token", "x")), () => jsonResponse(401, detail("invalid_token", "x"))]);
    await ask("Q?");
    await finishStream(rig);
    await findVisible(CHAT_ERROR_TEXTS.invalid_token.en);
    expect(rig.refreshCalls.count).toBe(1);
    expect(maybeButton(en["error.retry"])).toBeNull();
    expect(maybeButton(en["error.askAgain"])).toBeNull();
  });
});

// ---- Stop ----

describe("Stop", () => {
  it("is visible only while a turn runs, is at least 44 px, and works from the keyboard; the partial text and the interrupted notice stay", async () => {
    const hand = handFed();
    const { rig } = await mount([hand.responder, streamOf(STREAMS.answered)]);
    expect(stopButton()).toBeNull();
    await ask("Q?");
    await feed(hand, wire.meta() + wire.token("Partial answer so far"));
    await frame(rig);
    const stop = button(en["composer.stop"]);
    expect(stop.className).toMatch(/min-h-\[44px\]/);
    stop.focus();
    expect(document.activeElement).toBe(stop);
    await userEvent.keyboard("{Enter}");
    expect(rig.fetch.calls[0].signal?.aborted).toBe(true);
    expect(stopButton()).toBeNull();
    expect(screen.getByText(/Partial answer so far/)).toBeTruthy();
    expect(visibleTexts(en["stream.interrupted"]).length).toBe(1);
    expect(status().textContent).toContain(en["stream.interrupted"]);
    expect(maybeButton(en["error.retry"])).toBeNull();
    expect(button(en["error.askAgain"])).toBeTruthy();
    expect(document.activeElement).toBe(box());
    await userEvent.click(button(en["error.askAgain"]));
    await finishStream(rig);
    await waitFor(() => expect(rig.fetch.calls.length).toBe(2));
    expect(rig.requestId(1)).not.toBe(rig.requestId(0));
  });

  it("Space also stops (a real button)", async () => {
    const hand = handFed();
    const { rig } = await mount([hand.responder]);
    await ask("Q?");
    await feed(hand, wire.meta() + wire.token("x"));
    await frame(rig);
    button(en["composer.stop"]).focus();
    await userEvent.keyboard(" ");
    expect(rig.fetch.calls[0].signal?.aborted).toBe(true);
  });
});

// ---- one turn at a time ----

describe("one turn at a time", () => {
  it("a double click on Send and a repeated Enter send once", async () => {
    const hand = handFed();
    const { rig } = await mount([hand.responder, streamOf(STREAMS.answered)]);
    await userEvent.type(box(), "Only once");
    await userEvent.dblClick(button(en["composer.send"]));
    await userEvent.keyboard("{Enter}{Enter}");
    await waitFor(() => expect(rig.fetch.calls.length).toBe(1));
    expect(rig.created.count).toBe(1);
    expect(screen.getAllByText("Only once").length).toBe(1);
  });

  it("while a turn runs, typing and pressing Enter sends nothing and keeps the draft", async () => {
    const hand = handFed();
    const { rig } = await mount([hand.responder]);
    await ask("first");
    await feed(hand, wire.meta());
    await userEvent.type(box(), "second{Enter}");
    expect(rig.fetch.calls.length).toBe(1);
    expect(box().value).toBe("second");
  });
});

// ---- screen readers ----

describe("status for screen readers", () => {
  it("is one polite region; token text is never written into it", async () => {
    const hand = handFed();
    const { rig } = await mount([hand.responder]);
    expect(status().getAttribute("aria-live")).toBe("polite");
    expect(log().getAttribute("aria-live")).toBe("off");
    await ask("Q?");
    await feed(hand, wire.meta());
    const writes: string[] = [];
    const observer = new MutationObserver(() => writes.push(status().textContent ?? ""));
    observer.observe(status(), { childList: true, subtree: true, characterData: true });
    for (const piece of ["Alpha ", "beta ", "gamma ", "delta "]) {
      await feed(hand, wire.token(piece));
      await frame(rig);
    }
    await Promise.resolve();
    observer.disconnect();
    expect(writes).toEqual([]);
    // Step 6b-13 (changed): the same one running line, "Thinking…"; it is not rewritten when the first token arrives.
    expect(status().textContent).toBe(en["status.thinking"]);
    await feed(hand, wire.done("answered"));
    await finishStream(rig);
    expect(status().textContent).toBe(en["status.ready"]);
    for (const word of ["Alpha", "beta", "gamma", "delta"]) expect(status().textContent).not.toContain(word);
  });
});

// ---- hostile text through the streaming path ----

describe("hostile answer text, streamed", () => {
  const ALLOWED_TAGS = new Set(["DIV", "P", "H3", "H4", "H5", "STRONG", "EM", "CODE", "PRE", "UL", "OL", "LI", "BLOCKQUOTE", "BR", "HR", "SPAN"]);
  const ALLOWED_ATTRS = new Set(["class", "lang", "start", "tabindex", "aria-label", "data-math"]);

  it("stays inside the allowlist, frame after frame, and creates no link, image, script, form or handler", async () => {
    const hostile = [
      "Click <script>alert(1)</script> ",
      "<img src=x onerror=alert(1)> and [a link](javascript:alert(1)) ",
      "![pic](http://evil.test/x.png) <a href=\"http://evil.test\">go</a> ",
      "<iframe src=\"http://evil.test\"></iframe> <svg onload=alert(1)> ",
      "**bold [S1]** `code` \\(x^2\\) ",
      "<form action=\"http://evil.test\"><input name=q></form> <style>*{display:none}</style>",
    ];
    const hand = handFed();
    const { rig } = await mount([hand.responder]);
    await ask("Q?");
    await feed(hand, wire.meta());
    for (const piece of hostile) {
      await feed(hand, wire.token(piece));
      await frame(rig);
      const answer = log().querySelector("[data-answer]");
      expect(answer).not.toBeNull();
      for (const el of Array.from(answer!.querySelectorAll("*"))) {
        expect(ALLOWED_TAGS.has(el.tagName), el.tagName).toBe(true);
        for (const attr of Array.from(el.attributes)) expect(ALLOWED_ATTRS.has(attr.name), `${el.tagName}.${attr.name}`).toBe(true);
      }
      expect(answer!.querySelector("a, img, script, iframe, svg, form, input, style, link, button")).toBeNull();
    }
    await feed(hand, wire.done("answered"));
    await finishStream(rig);
    const answer = log().querySelector("[data-answer]")!;
    expect(answer.querySelector("a, img, script, iframe, svg, form, input, style, link, button")).toBeNull();
    // The words stayed words.
    expect(answer.textContent).toContain("alert(1)");
  });
});

// ---- scroll ----

function mockLayout(el: HTMLElement, start: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
  const state = { ...start, writes: [] as number[] };
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => state.scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, get: () => state.clientHeight });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => state.scrollTop,
    set: (v: number) => {
      state.scrollTop = v;
      state.writes.push(v);
    },
  });
  const scrollTo = vi.fn((arg: ScrollToOptions | number) => {
    if (typeof arg === "object" && typeof arg.top === "number") state.scrollTop = arg.top;
  });
  (el as unknown as { scrollTo: typeof scrollTo }).scrollTo = scrollTo;
  return { state, scrollTo };
}

describe("scrolling", () => {
  it("follows the stream while the student is near the bottom, stops when they scroll up, never hijacks, and Jump to latest returns", async () => {
    const hand = handFed();
    const { rig } = await mount([hand.responder]);
    await ask("Q?");
    await feed(hand, wire.meta());
    const layout = mockLayout(log(), { scrollHeight: 1000, clientHeight: 400, scrollTop: 600 });
    expect(maybeButton(en["chat.jumpLatest"])).toBeNull();

    layout.state.scrollHeight = 1200;
    await feed(hand, wire.token("one "));
    await frame(rig);
    expect(layout.state.scrollTop).toBe(1200);
    expect(maybeButton(en["chat.jumpLatest"])).toBeNull();

    // The student scrolls up.
    layout.state.scrollTop = 100;
    fireEvent.scroll(log());
    expect(button(en["chat.jumpLatest"]).className).toMatch(/min-h-\[44px\]/);
    layout.state.writes.length = 0;
    layout.state.scrollHeight = 1500;
    await feed(hand, wire.token("two "));
    await frame(rig);
    await feed(hand, wire.token("three "));
    await frame(rig);
    expect(layout.state.writes).toEqual([]);
    expect(layout.state.scrollTop).toBe(100);

    await userEvent.click(button(en["chat.jumpLatest"]));
    expect(layout.scrollTo).toHaveBeenCalledTimes(1);
    expect(layout.state.scrollTop).toBe(1500);
    fireEvent.scroll(log());
    expect(maybeButton(en["chat.jumpLatest"])).toBeNull();
    layout.state.scrollHeight = 1700;
    await feed(hand, wire.token("four "));
    await frame(rig);
    expect(layout.state.scrollTop).toBe(1700);
  });

  it("Jump to latest scrolls smoothly, but not when the student prefers reduced motion", async () => {
    for (const reduce of [false, true]) {
      cleanup();
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduce && query.includes("prefers-reduced-motion"), media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, onchange: null, dispatchEvent: () => false }));
      const hand = handFed();
      const { rig } = await mount([hand.responder]);
      await ask("Q?");
      await feed(hand, wire.meta() + wire.token("x "));
      await frame(rig);
      const layout = mockLayout(log(), { scrollHeight: 1000, clientHeight: 400, scrollTop: 0 });
      fireEvent.scroll(log());
      await userEvent.click(button(en["chat.jumpLatest"]));
      expect(layout.scrollTo).toHaveBeenCalledTimes(1);
      const arg = layout.scrollTo.mock.calls[0][0] as ScrollToOptions;
      expect(arg.behavior).toBe(reduce ? "auto" : "smooth");
    }
  });

  it("a new question from the student brings the list to the bottom again", async () => {
    const { rig } = await mount([streamOf(STREAMS.answered), streamOf(STREAMS.answered)]);
    await ask("first");
    await finishStream(rig);
    const layout = mockLayout(log(), { scrollHeight: 1000, clientHeight: 400, scrollTop: 0 });
    fireEvent.scroll(log());
    expect(button(en["chat.jumpLatest"])).toBeTruthy();
    layout.state.scrollHeight = 1300;
    await ask("second");
    await finishStream(rig);
    expect(layout.state.scrollTop).toBe(1300);
  });
});

// ---- leaving, logout, another user ----

describe("leaving the page, logout and another user", () => {
  it("unmounting mid-stream aborts the request and later bytes change nothing and log nothing", async () => {
    const hand = handFed();
    const { rig, unmount } = await mount([hand.responder]);
    await ask("Q?");
    await feed(hand, wire.meta() + wire.token("Some text"));
    await frame(rig);
    unmount();
    expect(rig.fetch.calls[0].signal?.aborted).toBe(true);
    hand.body!.push(wire.token(" late") + wire.done("answered"));
    await settle();
    await act(async () => {
      rig.frames.run();
      await rig.scheduler.advance(100_000);
    });
    expect(rig.frames.pending).toBe(0);
  });

  it("a logout (session end) mid-stream aborts, empties the list, clears the maths cache, and a second user sees nothing", async () => {
    const clearSpy = vi.spyOn(defaultRenderMath, "clear");
    const hand = handFed();
    const { rig } = await mount([hand.responder]);
    await ask("A private question about zebras");
    await feed(hand, wire.meta() + wire.token("A private answer about zebras"));
    await frame(rig);
    expect(screen.getAllByText(/zebras/).length).toBeGreaterThan(0);
    act(() => chatSession.end());
    expect(rig.fetch.calls[0].signal?.aborted).toBe(true);
    expect(clearSpy).toHaveBeenCalled();
    await waitFor(() => expect(document.body.textContent).not.toMatch(/zebras/));
    expect(stopButton()).toBeNull();
    expect(document.querySelector("select")).toBeTruthy(); // the picker is free again for the next person
    // Late bytes of the old stream.
    hand.body!.push(wire.token(" late zebras") + wire.done("answered"));
    await settle();
    await act(async () => rig.frames.run());
    expect(document.body.textContent).not.toMatch(/zebras/);
  });

  it("a different signed-in user gets a controller with no turns, and the first user's stream is aborted", async () => {
    const hand = handFed();
    const rig = makeTurnRig({ responders: [hand.responder] });
    const useController = createUseChatTurnController(rig.deps);
    setUser(["student"], "user-1");
    const { result, rerender } = renderHook(() => useController({ classId: CLASS_A, subjectId: SUBJ_MATH }));
    act(() => result.current.send("First user's question"));
    await feed(hand, wire.meta() + wire.token("First user's answer"));
    await frame(rig);
    expect(JSON.stringify(result.current.turns)).toContain("First user's");
    setUser(["student"], "user-2");
    rerender();
    expect(result.current.turns).toEqual([]);
    expect(result.current.state.phase).toBe("idle");
    expect(result.current.conversationStarted).toBe(false);
    expect(JSON.stringify(result.current)).not.toContain("First user's");
    expect(rig.fetch.calls[0].signal?.aborted).toBe(true);
  });
});

// ---- misc ----

describe("layout and privacy", () => {
  it("every control the turn adds is at least 44 px high", async () => {
    const hand = handFed();
    const { rig } = await mount([hand.responder, streamOf(STREAMS.not_found)]);
    await ask("Q?");
    await feed(hand, wire.meta() + wire.token("x"));
    await frame(rig);
    for (const el of within(screen.getByRole("main")).getAllByRole("button")) expect(el.className, el.textContent ?? "").toMatch(/min-h-\[44px\]|\bmin-h-11\b/);
    await userEvent.click(button(en["composer.stop"]));
    for (const el of within(screen.getByRole("main")).getAllByRole("button")) expect(el.className, el.textContent ?? "").toMatch(/min-h-\[44px\]|\bmin-h-11\b/);
  });

  it("no question or answer text lands in an attribute, the title, the address or storage", async () => {
    const { rig } = await mount([streamOf([wire.meta(), wire.token("ANSWER-CANARY-TEXT"), wire.done("answered")])]);
    await ask("QUESTION-CANARY-TEXT");
    await finishStream(rig);
    await screen.findByText(/ANSWER-CANARY-TEXT/);
    const values: string[] = [document.title, window.location.href];
    for (const el of Array.from(document.querySelectorAll("*"))) for (const attr of Array.from(el.attributes)) values.push(attr.value);
    for (const v of values) expect(v).not.toMatch(/CANARY/);
    expect(JSON.stringify({ ...window.localStorage })).not.toMatch(/CANARY/);
    expect(JSON.stringify({ ...window.sessionStorage })).not.toMatch(/CANARY/);
  });
});

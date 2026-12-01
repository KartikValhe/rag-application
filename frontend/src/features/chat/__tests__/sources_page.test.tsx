// Step 6b-8 on the chat page with the REAL turn controller over synthetic streams (the real stream client, a fake fetch, a manual
// clock and a manual frame scheduler). No backend, no network, no provider.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createUseChatTurnController } from "../controller/ChatTurnController";
import { chatSession } from "../session/chatSession";
import { en } from "../i18n/en";
import { resetLanguageStore } from "../i18n/languageStore";
import { CLASS_A, CONSOLE_METHODS, SUBJ_MATH, renderChatPage, setUser } from "./pageHarness";
import { openStream, settle, type ControlledBody, type Responder } from "./streamHarness";
import { CITATIONS, FALLBACK_SENTENCE, STREAMS, wire } from "./chatStreams";
import { makeTurnRig, streamOf, type TurnRig } from "./turnRig";
import { auditPanel, citation } from "./sourcesFixtures";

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
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, writable: true, value: vi.fn() });
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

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
  const useController = createUseChatTurnController(rig.deps);
  const utils = renderChatPage({ useController });
  await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
  await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
  return { rig, ...utils };
}

const box = () => screen.getByLabelText(en["aria.composer"]) as HTMLTextAreaElement;
async function ask(question: string) {
  await userEvent.type(box(), question);
  await userEvent.keyboard("{Enter}");
}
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

const chipNames = (): string[] => screen.queryAllByRole("button", { name: /^Source \d+$/ }).map((b) => b.getAttribute("aria-label") ?? "");
const answerText = (): string => Array.from(document.querySelectorAll("[data-answer]")).map((e) => e.textContent).join("|");
const toggle = () => screen.queryByRole("button", { name: /^Sources \(\d+\)$/ });

describe("a streamed answer with sources", () => {
  it("tokens are plain text while the answer streams, chips after the citations event, and the answer text does not change", async () => {
    const hand = handFed();
    const { rig } = await mount([hand.responder]);
    await ask("What is a prop?");
    await feed(hand, wire.meta() + wire.token("A prop is an input [S1]") + wire.token(" and state is local [S2]."));
    await frame(rig);
    const before = answerText();
    expect(before).toBe("A prop is an input [S1] and state is local [S2].");
    expect(chipNames()).toEqual([]);
    expect(toggle()).toBeNull();

    await feed(hand, wire.citations() + wire.done("answered"));
    await finishStream(rig);
    expect(chipNames()).toEqual(["Source 1", "Source 2"]);
    expect(toggle()).not.toBeNull();
    expect(answerText()).toBe(before);
  });

  it("pressing a chip on the page opens the panel and moves the focus to that source", async () => {
    const { rig } = await mount([streamOf(STREAMS.answered)]);
    await ask("What is a prop?");
    await finishStream(rig);
    await userEvent.click(screen.getByRole("button", { name: "Source 2" }));
    const target = screen.getByRole("listitem", { name: "Source 2" });
    expect(document.activeElement).toBe(target);
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("listitem", { name: "Source 2" }).textContent).toContain(CITATIONS[1].document_title);
    expect(auditPanel(toggle()!.parentElement as HTMLElement, ["Intro to React", "A prop is an input that", "State is data"])).toEqual([]);
  });

  it("a retrieval-only fallback answer gets chips for its [S1] [S2] tokens and a working panel", async () => {
    const { rig } = await mount([streamOf(STREAMS.fallback_retrieval_only)]);
    await ask("Anything?");
    await finishStream(rig);
    expect(answerText()).toBe(FALLBACK_SENTENCE);
    expect(chipNames()).toEqual(["Source 1", "Source 2"]);
    await userEvent.click(screen.getByRole("button", { name: "Source 1" }));
    expect(document.activeElement).toBe(screen.getByRole("listitem", { name: "Source 1" }));
    expect(screen.getByText(en["notice.passages_only"])).toBeTruthy();
  });

  it("a truncated answer with a citation keeps its chip and its notice", async () => {
    const { rig } = await mount([streamOf(STREAMS.truncated)]);
    await ask("Q?");
    await finishStream(rig);
    expect(chipNames()).toEqual(["Source 1"]);
    expect(screen.getByText(en["notice.truncated"])).toBeTruthy();
  });

  it("a turn without citations shows exactly what it showed before: no chip, no toggle", async () => {
    const { rig } = await mount([streamOf(STREAMS.not_found)]);
    await ask("Q?");
    await finishStream(rig);
    expect(chipNames()).toEqual([]);
    expect(toggle()).toBeNull();
    expect(document.querySelector("[aria-controls]")).toBeNull();
  });

  it("a replace that removes the answer leaves no chip and no sources behind", async () => {
    const stream = [wire.meta(), wire.token("Props are inputs [S1]."), wire.replace("I could not find this.", "no_valid_citations"), wire.done("no_valid_citations")];
    const { rig } = await mount([streamOf(stream)]);
    await ask("Q?");
    await finishStream(rig);
    expect(chipNames()).toEqual([]);
    expect(toggle()).toBeNull();
    expect(answerText()).toBe("I could not find this.");
  });

  it("a hostile title and snippet from a stream stay plain text on the page", async () => {
    const hostile = [citation(1, { document_title: '<img src=x onerror="alert(1)">', snippet: "[x](javascript:alert(1)) ![](https://evil.example/t.png) **b**" })];
    const { rig } = await mount([streamOf([wire.meta(), wire.token("A prop [S1]."), wire.citations(hostile), wire.done("answered")])]);
    await ask("Q?");
    await finishStream(rig);
    await userEvent.click(screen.getByRole("button", { name: "Source 1" }));
    const li = screen.getByRole("listitem", { name: "Source 1" });
    expect(li.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(li.querySelector("img, a, strong, script, svg")).toBeNull();
    expect(document.querySelector("img, a[href*='evil'], script")).toBeNull();
    for (const el of Array.from(document.querySelectorAll("*"))) for (const attr of Array.from(el.attributes)) expect(attr.value).not.toMatch(/evil\.example|onerror|javascript:/);
  });
});

describe("privacy", () => {
  it("no title, snippet or heading lands in an attribute, the document title, the address or storage", async () => {
    const cites = [citation(1, { document_title: "TITLE-CANARY-TEXT", snippet: "SNIPPET-CANARY-TEXT", heading_path: "HEADING-CANARY-TEXT", location_kind: "section" })];
    const { rig } = await mount([streamOf([wire.meta(), wire.token("An answer [S1]."), wire.citations(cites), wire.done("answered")])]);
    await ask("Q?");
    await finishStream(rig);
    await userEvent.click(screen.getByRole("button", { name: "Source 1" }));
    expect(document.body.textContent).toContain("TITLE-CANARY-TEXT");
    const values: string[] = [document.title, window.location.href];
    for (const el of Array.from(document.querySelectorAll("*"))) for (const attr of Array.from(el.attributes)) values.push(attr.value);
    for (let i = 0; i < window.localStorage.length; i++) values.push(window.localStorage.key(i) ?? "", window.localStorage.getItem(window.localStorage.key(i) ?? "") ?? "");
    for (let i = 0; i < window.sessionStorage.length; i++) values.push(window.sessionStorage.key(i) ?? "", window.sessionStorage.getItem(window.sessionStorage.key(i) ?? "") ?? "");
    for (const value of values) expect(value).not.toMatch(/CANARY/);
  });

  it("a logout (session end) removes the sources from the screen, and a second user sees none", async () => {
    const { rig } = await mount([streamOf(STREAMS.answered)]);
    await ask("A private question");
    await finishStream(rig);
    await userEvent.click(screen.getByRole("button", { name: "Source 1" }));
    expect(document.body.textContent).toContain("Intro to React");
    act(() => chatSession.end());
    await waitFor(() => expect(document.body.textContent).not.toContain("Intro to React"));
    expect(document.body.textContent).not.toContain("A prop is an input that a parent");
    expect(chipNames()).toEqual([]);
    expect(toggle()).toBeNull();
    expect(screen.queryByRole("listitem", { name: /^Source/ })).toBeNull();
  });

  it("another signed-in user gets a controller with no citations at all", async () => {
    const rig = makeTurnRig({ responders: [streamOf(STREAMS.answered)] });
    const useController = createUseChatTurnController(rig.deps);
    setUser(["student"], "user-1");
    const { result, rerender } = renderHook(() => useController({ classId: CLASS_A, subjectId: SUBJ_MATH }));
    act(() => result.current.send("First user's question"));
    await finishStream(rig);
    expect(JSON.stringify(result.current.turns)).toContain("Intro to React");
    setUser(["student"], "user-2");
    rerender();
    expect(result.current.turns).toEqual([]);
    expect(result.current.state.citations).toEqual([]);
    expect(JSON.stringify(result.current)).not.toContain("Intro to React");
  });
});

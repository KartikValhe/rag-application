// Step 6b-3c: the REAL recorded streams (fixtures/real/*.sse) on the chat page, with the real turn controller, the real stream client and
// the real answer, source and notice components. Only the network (a fake fetch) and the clocks are faked. Each fixture is cut whole, one
// byte at a time and inside every multi-byte character, and the page must show the same thing every time.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createUseChatTurnController } from "../controller/ChatTurnController";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts";
import { en } from "../i18n/en";
import { resetLanguageStore } from "../i18n/languageStore";
import { CLASS_A, CONSOLE_METHODS, SUBJ_MATH, renderChatPage } from "./pageHarness";
import { SSE_HEADERS, settle, streamResponse } from "./streamHarness";
import { makeTurnRig, type TurnRig } from "./turnRig";
import { CHUNKINGS, FIXTURE_NAMES, factsOf, loadWire } from "./realFixtures";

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
  // Nothing logs, in any test of this file (React warnings included).
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const DEVANAGARI = /[ऀ-ॿ]/;

interface Screen {
  /** The notice line under the answer (a fixed text of the label table), or null. */
  notice: string | null;
  askAgain: boolean;
  /** The error row of the chat error table, or null. */
  problem: string | null;
}

// What the student sees, by fixture (written out by hand, like the table of real_stream_contract.test.ts).
const SCREEN: Record<string, Screen> = {
  answered_en: { notice: null, askAgain: false, problem: null },
  answered_mr: { notice: null, askAgain: false, problem: null },
  refused_by_model_en: { notice: en["notice.refused"], askAgain: true, problem: null },
  not_found_mr: { notice: en["notice.refused"], askAgain: true, problem: null },
  not_found_en: { notice: en["notice.refused"], askAgain: true, problem: null },
  schedule_answered: { notice: en["notice.schedule"], askAgain: false, problem: null },
  fallback_retrieval_only_mr: { notice: en["notice.passages_only"], askAgain: false, problem: null },
  error_answer_unavailable: { notice: null, askAgain: true, problem: CHAT_ERROR_TEXTS.answer_unavailable.en },
  error_internal: { notice: null, askAgain: true, problem: CHAT_ERROR_TEXTS.internal_error.en },
};

async function mountWith(chunks: Uint8Array[]) {
  const rig = makeTurnRig({ responders: [(call) => streamResponse(chunks, SSE_HEADERS, call.signal)] });
  const useController = createUseChatTurnController(rig.deps);
  renderChatPage({ useController });
  await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
  await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
  return rig;
}

async function finish(rig: TurnRig): Promise<void> {
  for (let i = 0; i < 300; i++) {
    await act(async () => {
      await settle();
      rig.frames.run();
    });
    if (rig.fetch.calls.length > 0 && screen.queryByRole("button", { name: en["composer.stop"] }) === null) break;
  }
  await act(async () => {
    for (let i = 0; i < 5; i++) await settle();
    rig.frames.run();
  });
}

async function replay(chunks: Uint8Array[]): Promise<TurnRig> {
  const rig = await mountWith(chunks);
  await userEvent.type(screen.getByLabelText(en["aria.composer"]), "a question");
  await userEvent.keyboard("{Enter}");
  await finish(rig);
  return rig;
}

const answerText = (): string => Array.from(document.querySelectorAll("[data-answer]")).map((e) => e.textContent ?? "").join("|");
const chips = (): string[] => screen.queryAllByRole("button", { name: /^Source \d+$/ }).map((b) => b.getAttribute("aria-label") ?? "");
const toggle = () => screen.queryByRole("button", { name: /^Sources \(\d+\)$/ });
/** Text that is on the page but not in the status region (which repeats notices and errors for screen readers). */
const visible = (text: string) => screen.queryAllByText(text).filter((el) => !el.closest('[role="status"]'));
// Block elements (a list, a paragraph) and chips draw spaces and line breaks differently from the text: compare without any white space.
const collapse = (text: string): string => text.replace(/\s+/g, "");

const PAGE_CHUNKINGS = [CHUNKINGS[0], CHUNKINGS[1], CHUNKINGS[2]];

describe("the real streams on the chat page", () => {
  for (const name of FIXTURE_NAMES) {
    it(`${name}: the same screen whole, one byte at a time and cut inside every character`, async () => {
      const wire = loadWire(name);
      const facts = factsOf(wire);
      const want = SCREEN[name];
      for (const chunking of PAGE_CHUNKINGS) {
        cleanup();
        const rig = await replay(chunking.cut(wire));
        const label = `${name}, ${chunking.name}`;
        expect(rig.fetch.calls.length, `${label}: one request`).toBe(1);
        const status = screen.getByRole("status", { name: en["aria.status"] }).textContent ?? "";
        if (want.problem === null) expect(status, `${label}: status`).toContain(en["status.ready"]);
        else expect(status, `${label}: status`).toContain(want.problem);

        if (want.problem === null) {
          // The answer: the recorded text, with nothing lost or changed (a list marker or a line break may be drawn differently).
          const shown = collapse(answerText());
          const plain = collapse(facts.text.replace(/^- /gm, ""));
          expect(shown, `${label}: answer text`).toBe(plain);
          expect(shown.includes("�"), label).toBe(false);
          expect(DEVANAGARI.test(shown), label).toBe(DEVANAGARI.test(facts.text));
          // One chip per label that the text uses and the citations event holds; one sources toggle with the count of the event.
          const used = [...new Set([...facts.text.matchAll(/\[S(\d+)\]/g)].map((m) => `Source ${m[1]}`))];
          const known = facts.citations.map((c) => `Source ${c.label.slice(1)}`);
          expect(chips(), `${label}: chips`).toEqual(used.filter((u) => known.includes(u)));
          if (facts.citations.length > 0) {
            expect(toggle()?.textContent, `${label}: sources toggle`).toContain(`(${facts.citations.length})`);
          } else {
            expect(toggle(), `${label}: no sources panel`).toBeNull();
            expect(chips(), label).toEqual([]);
          }
        } else {
          // A failed turn: our own row, no half answer, nothing of the server's message.
          expect(visible(want.problem).length, `${label}: the error row`).toBe(1);
          expect(document.querySelector("[data-answer]"), `${label}: no answer text`).toBeNull();
          expect(toggle(), label).toBeNull();
        }

        if (want.notice !== null) expect(visible(want.notice).length, `${label}: notice`).toBe(1);
        expect(screen.queryByRole("button", { name: en["error.askAgain"] }) !== null, `${label}: Ask again`).toBe(want.askAgain);
        expect(screen.queryByRole("button", { name: en["error.retry"] }), `${label}: no Try again`).toBeNull();
        expect(screen.queryByRole("button", { name: en["composer.stop"] }), `${label}: no Stop`).toBeNull();
        // Model text is text: no link, no image, no element made from it.
        expect(document.querySelectorAll("[data-answer] a, [data-answer] img, [data-answer] script").length, label).toBe(0);
      }
    });
  }

  it("refused_by_model: the refusal replaces everything, no source of any kind", async () => {
    await replay(CHUNKINGS[0].cut(loadWire("refused_by_model_en")));
    expect(collapse(answerText())).toBe(collapse("I couldn't find this in your class material. Try asking in a different way, or ask your teacher."));
    expect(chips()).toEqual([]);
    expect(toggle()).toBeNull();
  });

  it("schedule_answered: the timetable text with its list line, the timetable notice and no sources panel", async () => {
    await replay(CHUNKINGS[1].cut(loadWire("schedule_answered")));
    expect(answerText()).toContain("Next lecture: Tuesday 2026-12-01");
    expect(answerText()).toContain("09:00-10:00 Mathematics (Class 10-A)");
    expect(document.querySelector("[data-answer] li")).not.toBeNull();
    expect(toggle()).toBeNull();
    expect(visible(en["notice.schedule"]).length).toBe(1);
  });

  it("fallback_retrieval_only: the passages-only line, the chips of the recorded sources, and the sources panel opens", async () => {
    const facts = factsOf(loadWire("fallback_retrieval_only_mr"));
    await replay(CHUNKINGS[0].cut(loadWire("fallback_retrieval_only_mr")));
    expect(visible(en["notice.passages_only"]).length).toBe(1);
    expect(facts.citations.length).toBeGreaterThanOrEqual(2);
    expect(toggle()?.textContent).toContain(`(${facts.citations.length})`);
    await userEvent.click(toggle()!);
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    // A section with a heading path shows the path (the page draws the separator as a single angle mark); a slide shows "Slide n".
    expect(document.body.textContent).toContain((facts.citations[0].heading_path as string).replace(" > ", " › "));
    expect(document.body.textContent).toContain("Slide 46");
  });

  it("answered (a section) and a slide citation: the location line is the heading path, or Slide 46", async () => {
    await replay(CHUNKINGS[0].cut(loadWire("answered_en")));
    await userEvent.click(toggle()!);
    expect(document.body.textContent).toContain("7. Object-Oriented Programming › 7.2 Encapsulation");
  });

  it("error_internal: no technical detail and no code on the page, even when the server message is a stack trace", async () => {
    const CANARY = "CANARY-SERVER-TRACE File app/x.py line 42 asyncpg.exceptions.ConnectionDoesNotExistError";
    const wire = loadWire("error_internal").replace(/"message":"[^"]*"/, `"message":${JSON.stringify(CANARY)}`);
    await replay(CHUNKINGS[1].cut(wire));
    const body = document.body.textContent ?? "";
    expect(body).not.toContain("CANARY");
    expect(body).not.toMatch(/traceback|asyncpg|\.py|internal_error|answer_unavailable/i);
    expect(visible(CHAT_ERROR_TEXTS.internal_error.en).length).toBe(1);
  });

  it("a real stream cut before done is not shown as a finished answer: no sources, and the page looks for the stored answer", async () => {
    const wire = loadWire("answered_en");
    const cut = wire.slice(0, wire.indexOf("event: citations"));
    await replay([new TextEncoder().encode(cut)]);
    expect(toggle()).toBeNull();
    expect(chips()).toEqual([]);
    expect(screen.getByRole("status", { name: en["aria.status"] }).textContent).not.toContain(en["status.ready"]);
    expect(visible(en["poll.working"]).length).toBe(1);
  });
});

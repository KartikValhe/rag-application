// Step 6b-13: the new layout of the chat page: slim top bar with icon buttons and a more menu, one centred column, the scope pill,
// the shape of the student's and the assistant's messages, the history column, and the structural no-overlay rule.
// Vitest and jsdom: layout is checked through class tokens and document structure (jsdom has no layout engine).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { en } from "../i18n/en";
import { resetLanguageStore } from "../i18n/languageStore";
import { CLASS_A, CONSOLE_METHODS, SUBJ_MATH, allAttributeValues, createFakeController, renderChatPage, turnState } from "./pageHarness";
import { mountChat } from "./historyRig";
import { HOSTILE_CHAT_TITLE, HOSTILE_PIECES, answer, conversation, makeFakeRestApi, messagePage, question, uid, CONV_1 } from "./historyFixtures";
import { REFUSAL_TEXT } from "./chatStreams";
import type { ChatTurnView } from "../controller/ChatTurnController";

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
  window.sessionStorage.clear();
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

const PAIR = [question(uid(1), "what is a prop"), answer(uid(2), { content: "A prop is an input [S1]." })];
const openStored = (over: Partial<Parameters<typeof mountChat>[0]> = {}) =>
  mountChat({ route: `/chat/${CONV_1}`, conversations: [conversation(CONV_1, { title: "Props in React" })], messages: { [CONV_1]: messagePage(PAIR) }, ...over });
const header = () => screen.getByTestId("chat-header");
const moreButton = () => screen.getByRole("button", { name: en["menu.more"] });
const deleteItem = () => screen.queryByRole("menuitem", { name: en["delete.action"] });
const box = () => screen.getByLabelText(en["aria.composer"]) as HTMLTextAreaElement;
const POSITIONED = /(^|\s)(?:[a-z0-9-]+:)*(absolute|fixed|sticky)(?=\s|$)/;

async function chooseScope() {
  await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
  await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
}

describe("the frame of the page", () => {
  it("one centred column of about 48rem for the messages and for the composer, the whole page at the dynamic viewport height", async () => {
    const { container } = renderChatPage();
    await screen.findByLabelText(en["aria.composer"]);
    expect((container.firstElementChild as HTMLElement).className).toMatch(/\bh-dvh\b/);
    for (const id of ["message-column", "composer-column"]) {
      const column = screen.getByTestId(id);
      expect(column.className, id).toMatch(/\bmax-w-3xl\b/);
      expect(column.className, id).toMatch(/\bmx-auto\b/);
      expect(column.className, id).toMatch(/\bw-full\b/);
    }
  });

  it("the page keeps one h1 for the structure of the page, and it is visually hidden (the top bar carries the visible title)", async () => {
    renderChatPage();
    const h1 = await screen.findByRole("heading", { level: 1, name: en["chat.title"] });
    expect(h1.className).toMatch(/\bsr-only\b/);
  });
});

describe("the top bar", () => {
  it("has icon buttons only: History, New chat and the more menu, each with a text name, a hidden icon and a 44 px target", async () => {
    openStored();
    await screen.findByText("what is a prop");
    const bar = header();
    // 6b-14: the language switch is gone from the bar, so the icon rule covers every control in it (the group filter is no longer needed).
    const controls = within(bar).getAllByRole("button").concat(within(bar).getAllByRole("link"));
    const names = controls.map((el) => el.getAttribute("aria-label"));
    expect(names).toEqual(expect.arrayContaining([en["history.open"], en["chat.new"], en["menu.more"]]));
    for (const el of controls) {
      expect(el.textContent?.trim(), `${el.getAttribute("aria-label")} has no visible text`).toBe("");
      expect(el.querySelector('svg[aria-hidden="true"]'), `${el.getAttribute("aria-label")} has a hidden icon`).not.toBeNull();
      expect(el.className, el.getAttribute("aria-label") ?? "").toMatch(/min-h-\[44px\]/);
      expect(el.className, el.getAttribute("aria-label") ?? "").toMatch(/min-w-\[44px\]/);
    }
  });

  it("the old row of three text buttons is gone: History, New chat and Delete chat are not written anywhere in the page", async () => {
    openStored();
    await screen.findByText("what is a prop");
    const main = screen.getByRole("main");
    for (const word of [en["history.open"], en["chat.new"], en["delete.action"]]) {
      expect(within(main).queryAllByText(word), `visible text "${word}"`).toEqual([]);
    }
    expect(screen.queryByRole("button", { name: en["delete.action"] })).toBeNull();
    expect(deleteItem()).toBeNull();
  });

  it("History is a toggle with aria-expanded; New chat is a link to /chat", async () => {
    renderChatPage();
    await screen.findByLabelText(en["aria.composer"]);
    const toggle = within(header()).getByRole("button", { name: en["history.open"] });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findByTestId("history-panel")).toBeTruthy();
    expect(within(header()).getByRole("link", { name: en["chat.new"] }).getAttribute("href")).toBe("/chat");
  });

  it("shows the title of an opened chat as one plain clamped text node, and 'New chat' for a chat that has not started", async () => {
    openStored();
    const title = await screen.findByTestId("chat-open-title");
    expect(within(header()).getByTestId("chat-open-title")).toBe(title);
    expect(title.textContent).toBe("Props in React");
    cleanup();
    renderChatPage();
    await screen.findByLabelText(en["aria.composer"]);
    expect(screen.queryByTestId("chat-open-title")).toBeNull();
    expect(within(header()).getByTestId("chat-title-new").textContent).toBe(en["chat.new"]);
  });
});

describe("the more menu", () => {
  it("is a button with aria-haspopup and aria-expanded; the menu opens on press and holds Delete chat only", async () => {
    openStored();
    await screen.findByText("what is a prop");
    const button = moreButton();
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();
    await userEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu", { name: en["menu.more"] });
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual([en["delete.action"]]);
    expect(button.getAttribute("aria-controls")).toBe(menu.id);
    expect(items[0].className).toMatch(/min-h-\[44px\]/);
  });

  it("Delete chat is offered only for an opened, stored chat: a chat that has not started has no menu button at all", async () => {
    const fake = createFakeController();
    renderChatPage({ fake });
    await screen.findByLabelText(en["aria.composer"]);
    expect(screen.queryByRole("button", { name: en["menu.more"] })).toBeNull();
    expect(deleteItem()).toBeNull();
  });

  it("is reachable and usable from the keyboard: Enter opens it with the focus on the first item, Escape closes it and the focus returns to the button", async () => {
    openStored();
    await screen.findByText("what is a prop");
    moreButton().focus();
    await userEvent.keyboard("{Enter}");
    expect(moreButton().getAttribute("aria-expanded")).toBe("true");
    const item = screen.getByRole("menuitem", { name: en["delete.action"] });
    expect(document.activeElement).toBe(item);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(moreButton().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(moreButton());
    // Space opens it as well, and Tab leaves it closed.
    await userEvent.keyboard(" ");
    expect(screen.getByRole("menu")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("an outside press closes it and the focus is on the button again", async () => {
    openStored();
    await screen.findByText("what is a prop");
    await userEvent.click(moreButton());
    expect(screen.getByRole("menu")).toBeTruthy();
    await userEvent.click(document.body);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(moreButton().getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(moreButton()));
  });

  it("a press on the button again closes it", async () => {
    openStored();
    await screen.findByText("what is a prop");
    await userEvent.click(moreButton());
    await userEvent.click(moreButton());
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Delete chat still asks first: the menu closes, the confirmation dialog opens, and nothing is sent until it is confirmed", async () => {
    const { api } = openStored();
    await screen.findByText("what is a prop");
    await userEvent.click(moreButton());
    await userEvent.click(screen.getByRole("menuitem", { name: en["delete.action"] }));
    const dialog = await screen.findByRole("alertdialog");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(api.calls.del).toEqual([]);
    await userEvent.click(within(dialog).getByRole("button", { name: en["delete.confirm.cancel"] }));
    expect(api.calls.del).toEqual([]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // The focus came back to the control that opened it.
    await waitFor(() => expect(document.activeElement).toBe(moreButton()));
    await userEvent.click(moreButton());
    await userEvent.click(screen.getByRole("menuitem", { name: en["delete.action"] }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: en["delete.confirm.yes"] }));
    await waitFor(() => expect(api.calls.del).toEqual([CONV_1]));
  });

  it("while a turn runs the item is there but off (disabled), and pressing it opens nothing", async () => {
    const { rig } = openStored({
      responders: [
        (call) => {
          // A stream that never answers: the turn stays running.
          return new Promise<Response>((_resolve, reject) => call.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
        },
      ],
    });
    await screen.findByText("what is a prop");
    await userEvent.type(box(), "one more");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(rig.fetch.calls.length).toBe(1));
    await userEvent.click(moreButton());
    const item = screen.getByRole("menuitem", { name: en["delete.action"] }) as HTMLButtonElement;
    expect(item.disabled || item.getAttribute("aria-disabled") === "true").toBe(true);
    await userEvent.click(item);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("the scope: pickers in the empty chat, a read-only pill afterwards", () => {
  it("an empty chat shows a short heading and the two selects in the middle, and no pill", async () => {
    renderChatPage();
    const empty = await screen.findByTestId("chat-empty");
    expect(within(empty).getByRole("heading", { level: 2, name: en["state.empty"] })).toBeTruthy();
    expect(within(empty).getByLabelText(en["scope.class.label"]).tagName).toBe("SELECT");
    expect(within(empty).getByLabelText(en["scope.subject.label"]).tagName).toBe("SELECT");
    expect(empty.className).toMatch(/items-center/);
    expect(screen.queryByTestId("scope-pill")).toBeNull();
    // No invented text: no bot name, no marketing line.
    expect(empty.textContent).not.toMatch(/welcome|hello|assistant|bot|ai\b/i);
  });

  it("after the first question the selects are gone and a read-only pill with both names sits in the top bar", async () => {
    const fake = createFakeController({ startsTurnOnSend: true });
    renderChatPage({ fake });
    await chooseScope();
    await userEvent.type(box(), "What is a prime?{Enter}");
    await waitFor(() => expect(fake.sent).toEqual(["What is a prime?"]));
    await waitFor(() => expect(document.querySelector("select")).toBeNull());
    expect(screen.queryByTestId("chat-empty")).toBeNull();
    const pill = within(header()).getByTestId("scope-pill");
    expect((pill.textContent ?? "").replace(/\s+/g, " ").trim()).toBe("Class 10A · Mathematics");
    expect(pill.querySelector("button, a, select, input, textarea, [tabindex]")).toBeNull();
  });

  it("a stored chat opens with the pill, never with selects; a chat with no subject says 'All subjects'", async () => {
    openStored();
    await screen.findByText("what is a prop");
    expect(document.querySelector("select")).toBeNull();
    expect((within(header()).getByTestId("scope-pill").textContent ?? "").replace(/\s+/g, " ").trim()).toBe("Class 10A · Mathematics");
    cleanup();
    openStored({ conversations: [conversation(CONV_1, { subject: null })] });
    await screen.findByText("what is a prop");
    expect((within(header()).getByTestId("scope-pill").textContent ?? "").replace(/\s+/g, " ").trim()).toBe(`Class 10A · ${en["scope.subject.all"]}`);
  });
});

describe("the student's message", () => {
  it("is a soft bubble on the right, at most about 80% of the column, plain text; 'You' is read by screen readers and not shown", async () => {
    openStored();
    await screen.findByText("what is a prop");
    const row = screen.getByTestId("message-student");
    expect(row.className).toMatch(/\bjustify-end\b/);
    const bubble = within(row).getByTestId("student-bubble");
    expect(bubble.className).toMatch(/max-w-\[80%\]/);
    expect(bubble.className).toMatch(/\brounded-2xl\b/);
    expect(bubble.className).toMatch(/\bbg-/);
    expect(bubble.className).toMatch(/whitespace-pre-wrap/);
    expect(bubble.children.length).toBe(0);
    expect(bubble.textContent).toBe("what is a prop");
    const label = within(row).getByText(en["message.you"]);
    expect(label.className).toMatch(/\bsr-only\b/);
    expect(bubble.contains(label)).toBe(false);
  });

  it("no visible 'You' anywhere: every element that holds the word is visually hidden", async () => {
    openStored();
    await screen.findByText("what is a prop");
    const holders = screen.getAllByText(en["message.you"]);
    expect(holders.length).toBeGreaterThan(0);
    for (const el of holders) expect(el.className).toMatch(/\bsr-only\b/);
  });
});

describe("the assistant's message", () => {
  it("is on the left at full width with no bubble, a small round neutral icon, and a hidden 'Study assistant' label", async () => {
    openStored();
    await screen.findByTestId("message-assistant");
    const row = screen.getByTestId("message-assistant");
    expect(row.className).toMatch(/\bflex\b/);
    const icon = within(row).getByTestId("assistant-icon");
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.className).toMatch(/\brounded-full\b/);
    expect(icon.className).toMatch(/\bh-8\b/);
    expect(icon.className).toMatch(/\bw-8\b/);
    expect(icon.textContent).toBe("");
    const content = within(row).getByTestId("assistant-content");
    expect(content.className).toMatch(/\bmin-w-0\b/);
    expect(content.className).toMatch(/\bflex-1\b/);
    // No bubble: no background, no border and no rounding on the container of the answer.
    expect(content.className).not.toMatch(/\bbg-|\bborder\b|\brounded/);
    const label = within(content).getByText(en["chat.title"]);
    expect(label.className).toMatch(/\bsr-only\b/);
    expect(content.querySelector("[data-answer]")).not.toBeNull();
    // No name, no logo, no brand text next to the icon.
    expect(icon.querySelector("img")).toBeNull();
    expect(row.textContent).not.toMatch(/Acme/);
  });

  it("the answer still has its sources chips and its sources panel inside this layout", async () => {
    openStored();
    await screen.findByTestId("message-assistant");
    const content = screen.getByTestId("assistant-content");
    expect(within(content).getByRole("button", { name: /Source 1/ })).toBeTruthy();
    expect(within(content).getByRole("button", { name: new RegExp(en["sources.title"]) })).toBeTruthy();
  });
});

describe("message actions and notices live inside the message, in the flow", () => {
  const refused: ChatTurnView = {
    id: "t1",
    question: "Something odd?",
    turn: turnState({ phase: "done", text: REFUSAL_TEXT, language: "en", outcome: "refused_by_model", messageId: "m-1", userMessageId: "m-0" }),
    notice: "refused",
  };
  const mount = () => {
    const fake = createFakeController({ state: refused.turn, turns: [refused] });
    renderChatPage({ fake, route: `/chat?class=${CLASS_A}` });
  };

  it("the thumbs, the notice and Ask again are all in the same message item, and neither is nested in the other", async () => {
    mount();
    const item = (await screen.findByText("Something odd?")).closest('[data-testid="message-item"]') as HTMLElement;
    expect(item).not.toBeNull();
    const thumbs = within(item).getByTestId("feedback");
    const notices = within(item).getByTestId("message-notices");
    const askAgain = within(notices).getByRole("button", { name: en["error.askAgain"] });
    expect(within(notices).getByText(en["notice.refused"])).toBeTruthy();
    expect(thumbs.contains(notices)).toBe(false);
    expect(notices.contains(thumbs)).toBe(false);
    expect(thumbs.contains(askAgain)).toBe(false);
    expect(askAgain.contains(thumbs)).toBe(false);
    // The thumbs sit directly under the answer, the notice row below them.
    expect(thumbs.compareDocumentPosition(notices) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Ask again is an inline text button, the thumbs are icon buttons.
    expect(askAgain.textContent).toBe(en["error.askAgain"]);
    for (const thumb of within(thumbs).getAllByRole("button", { name: /answer/i })) expect(thumb.textContent?.trim()).toBe("");
  });

  it("both can be reached and pressed: nothing between them and the log is positioned over anything", async () => {
    mount();
    const item = (await screen.findByText("Something odd?")).closest('[data-testid="message-item"]') as HTMLElement;
    const log = screen.getByRole("log");
    for (const target of [within(item).getByRole("button", { name: en["feedback.up"] }), within(item).getByRole("button", { name: en["feedback.down"] }), within(item).getByRole("button", { name: en["error.askAgain"] })]) {
      expect((target as HTMLButtonElement).disabled).toBe(false);
      for (let el: HTMLElement | null = target; el && el !== log.parentElement; el = el.parentElement) {
        expect(el.className, `${target.getAttribute("aria-label") ?? target.textContent}: ancestor <${el.tagName}>`).not.toMatch(POSITIONED);
      }
    }
  });

  it("the feedback row is visible without hover: no hover-only opacity or visibility on the thumbs or on any ancestor", async () => {
    mount();
    const item = (await screen.findByText("Something odd?")).closest('[data-testid="message-item"]') as HTMLElement;
    for (const el of [item, ...Array.from(item.querySelectorAll<HTMLElement>("*"))]) {
      expect(el.className?.toString() ?? "", el.tagName).not.toMatch(/(^|\s)(?:opacity-0|invisible|hidden)(\s|$)|group-hover:|hover:opacity/);
    }
  });

  it("a long conversation puts nothing over the messages: no element inside the log is absolute, fixed or sticky", async () => {
    const turns: ChatTurnView[] = Array.from({ length: 25 }, (_, i) => ({
      id: `t${i}`,
      question: `Question ${i}?`,
      turn: turnState({ phase: "done", text: `Answer number ${i}, with **bold** and a list:\n\n- one\n- two`, language: "en", outcome: i % 5 === 0 ? "truncated" : "answered", messageId: `m-${i}` }),
      notice: i % 5 === 0 ? "truncated" : null,
    }));
    const fake = createFakeController({ state: turns[24].turn, turns });
    renderChatPage({ fake, route: `/chat?class=${CLASS_A}` });
    await screen.findByText("Question 24?");
    const log = screen.getByRole("log");
    expect(log.querySelectorAll('[data-testid="message-item"]').length).toBe(25);
    for (const el of Array.from(log.querySelectorAll<HTMLElement>("[class]"))) expect(el.className.toString(), el.tagName).not.toMatch(POSITIONED);
    expect(log.className).not.toMatch(POSITIONED);
  });
});

describe("Jump to latest", () => {
  it("is a small round arrow button floating just above the composer, outside the log, with a text name and a 44 px target", async () => {
    const turns: ChatTurnView[] = Array.from({ length: 3 }, (_, i) => ({ id: `t${i}`, question: `Q${i}?`, turn: turnState({ phase: "done", text: `A${i}.`, language: "en", messageId: `m-${i}` }) }));
    renderChatPage({ fake: createFakeController({ state: turns[2].turn, turns }), route: `/chat?class=${CLASS_A}` });
    await screen.findByText("Q2?");
    const log = screen.getByRole("log");
    const scroll = { top: 0 };
    Object.defineProperty(log, "scrollHeight", { configurable: true, get: () => 2000 });
    Object.defineProperty(log, "clientHeight", { configurable: true, get: () => 400 });
    Object.defineProperty(log, "scrollTop", { configurable: true, get: () => scroll.top, set: (v: number) => (scroll.top = v) });
    fireEvent.scroll(log);
    const jump = await screen.findByRole("button", { name: en["chat.jumpLatest"] });
    expect(jump.textContent?.trim()).toBe("");
    expect(jump.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(jump.className).toMatch(/\brounded-full\b/);
    expect(jump.className).toMatch(/min-h-\[44px\]/);
    expect(jump.className).toMatch(/min-w-\[44px\]/);
    expect(log.contains(jump)).toBe(false);
    const composer = box().closest("form") as HTMLElement;
    expect(jump.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("the history column", () => {
  it("is closed by default, opens beside the chat on wide screens (lg) and replaces it on narrow ones, and is remembered only in React state", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    mountChat({ conversations: [conversation(CONV_1)] });
    await screen.findByLabelText(en["aria.composer"]);
    expect(screen.queryByTestId("history-panel")).toBeNull();
    await userEvent.click(within(header()).getByRole("button", { name: en["history.open"] }));
    const panel = await screen.findByTestId("history-panel");
    // Narrow: the chat area is hidden and the list takes the whole width. Wide (lg and up): both are shown side by side.
    const area = screen.getByTestId("chat-area");
    expect(area.className).toMatch(/\bhidden\b/);
    expect(area.className).toMatch(/\blg:flex\b/);
    expect(area.className).not.toMatch(/\bmd:flex\b/);
    expect(panel.className).toMatch(/\bw-full\b/);
    expect(panel.className).toMatch(/\blg:w-80\b/);
    expect(panel.className).not.toMatch(POSITIONED);
    // The Back control is for narrow screens only.
    expect(within(panel).getByRole("button", { name: en["history.back"] }).className).toMatch(/\blg:hidden\b/);
    // Collapsible from the top bar.
    await userEvent.click(within(header()).getByRole("button", { name: en["history.open"] }));
    expect(screen.queryByTestId("history-panel")).toBeNull();
    expect(setItem).not.toHaveBeenCalled();
  });
});

// 6b-14 (deliberate change): the compact language switch of 6b-13 is gone from the top bar; the choice lives on the Settings page.
// This test used to pin the switch's size and place. It now pins its absence, and that the New chat link and the menu are still there.
describe("the top bar has no language control", () => {
  it("has the History button, the New chat link and the menu, and no language group, radio or language button", async () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "true");
    openStored();
    await screen.findByText("what is a prop");
    const bar = within(header());
    expect(bar.getByRole("button", { name: en["history.open"] })).toBeTruthy();
    expect(bar.getByRole("link", { name: en["chat.new"] })).toBeTruthy();
    expect(moreButton()).toBeTruthy();
    expect(bar.queryByRole("group", { name: "Language" })).toBeNull();
    expect(bar.queryByRole("radiogroup")).toBeNull();
    expect(bar.queryByRole("radio")).toBeNull();
    expect(bar.queryByRole("button", { name: "मराठी" })).toBeNull();
    expect(bar.queryByRole("button", { name: "English" })).toBeNull();
    expect(document.body.textContent).not.toContain("मराठी");
  });
});

describe("hostile text stays text", () => {
  it("a hostile title and a hostile question and answer add no element, no attribute and no tooltip anywhere in the chat area", async () => {
    const hostileQuestion = '<img src=x onerror="alert(1)"> <script>alert(1)</script> [x](javascript:alert(1)) ![](https://evil.example/t.png) **bold**';
    const api = makeFakeRestApi({ conversations: [conversation(CONV_1, { title: HOSTILE_CHAT_TITLE })] });
    mountChat({
      api,
      route: `/chat/${CONV_1}`,
      messages: { [CONV_1]: messagePage([question(uid(1), hostileQuestion), answer(uid(2), { content: "<img src=x onerror=alert(1)> ok [S1]" })]) },
    });
    const title = await screen.findByTestId("chat-open-title");
    const bubble = await screen.findByTestId("student-bubble");
    for (const node of [title, bubble]) {
      expect(node.children.length).toBe(0);
      expect(node.childNodes.length).toBe(1);
      expect(node.childNodes[0].nodeType).toBe(Node.TEXT_NODE);
    }
    expect(title.textContent).toBe(HOSTILE_CHAT_TITLE);
    expect(bubble.textContent).toBe(hostileQuestion);
    const area = screen.getByTestId("chat-area");
    expect(area.querySelector("img, script, iframe, style, object, embed, math, svg image")).toBeNull();
    expect(area.querySelector("[onerror], [style], [srcset], [title]")).toBeNull();
    for (const a of Array.from(area.querySelectorAll("a[href]"))) expect(a.getAttribute("href")).toMatch(/^[/#]/);
    for (const value of allAttributeValues(area)) for (const piece of HOSTILE_PIECES) expect(value.includes(piece), piece).toBe(false);
    expect(document.title).not.toContain("javascript");
  });
});


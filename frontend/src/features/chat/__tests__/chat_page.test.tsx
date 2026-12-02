// Tests of the student chat page (step 6b-6): states, scope picker, wiring of the composer and the list, errors, language, privacy.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderChatPage, createFakeController, turnState, axiosLikeError, allAttributeValues, LocationLog, CLASS_A, CLASS_B, SUBJ_MATH, SUBJ_PHYS, CONSOLE_METHODS } from "./pageHarness";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts";
import { resetLanguageStore, setUiLanguage } from "../i18n/languageStore";
import { chatKeys } from "../page/chatKeys";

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
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

async function ready() {
  await screen.findByRole("heading", { level: 1, name: en["chat.title"] });
}

describe("page for a student with classes", () => {
  it("shows the title, the picker, an empty log and the composer, in landmarks", async () => {
    renderChatPage();
    await ready();
    expect(screen.getByRole("main")).toBeTruthy();
    expect(await screen.findByLabelText(en["scope.class.label"])).toBeTruthy();
    expect(screen.getByLabelText(en["scope.subject.label"])).toBeTruthy();
    const log = screen.getByRole("log", { name: en["aria.messages"] });
    expect(within(log).getByText(en["state.empty"])).toBeTruthy();
    expect(screen.getByLabelText(en["aria.composer"])).toBeTruthy();
    expect(screen.getByRole("button", { name: en["composer.send"] })).toBeTruthy();
    expect(screen.getByText(en["chat.scopeHint"])).toBeTruthy();
  });

  it("shows a loading skeleton while the classes load, and no composer yet", async () => {
    const { container } = renderChatPage({ classes: "pending" });
    await ready();
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(screen.getByText(en["state.loading"])).toBeTruthy();
    expect(screen.queryByLabelText(en["aria.composer"])).toBeNull();
  });

  it("the class list comes from the user-keyed query (the key holds the user id)", async () => {
    const { client } = renderChatPage({ userId: "user-77" });
    await ready();
    await screen.findByLabelText(en["scope.class.label"]);
    const keys = client.getQueryCache().getAll().map((q) => q.queryKey);
    expect(keys).toContainEqual(chatKeys.scopeClasses("user-77"));
    for (const key of keys) expect(key).toContain("user-77");
  });
});

describe("page without classes", () => {
  it("shows a clear empty state with a visible link to the student's other main page, and no composer", async () => {
    renderChatPage({ classes: [] });
    await screen.findByText(en["chat.noClasses.title"]);
    const link = screen.getByRole("link", { name: en["chat.otherPage"] });
    expect(link.getAttribute("href")).toBe("/student/dashboard");
    expect(screen.queryByLabelText(en["aria.composer"])).toBeNull();
    expect(screen.queryByLabelText(en["scope.class.label"])).toBeNull();
  });

  it("does not redirect anywhere (no loop with the other page)", async () => {
    renderChatPage({ classes: [] });
    await screen.findByText(en["chat.noClasses.title"]);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(new Set(LocationLog.paths)).toEqual(new Set(["/chat"]));
    expect(screen.queryByText("DASHBOARD PAGE")).toBeNull();
  });

  it("the link goes to the other page and that page does not send the student back", async () => {
    renderChatPage({ classes: [] });
    await userEvent.click(await screen.findByRole("link", { name: en["chat.otherPage"] }));
    expect(await screen.findByText("DASHBOARD PAGE")).toBeTruthy();
    expect(LocationLog.paths.at(-1)).toBe("/student/dashboard");
    expect(LocationLog.paths.filter((p) => p === "/chat").length).toBe(1);
  });
});

describe("chat switched off for the tenant (503 chat_disabled)", () => {
  it("from the class query: its own state with the table text and the link, and nothing else", async () => {
    renderChatPage({ classes: axiosLikeError(503, "chat_disabled", "SENTINEL-DISABLED-TEXT") });
    await screen.findByText(en["chat.disabled.title"]);
    expect(screen.getByText(CHAT_ERROR_TEXTS.chat_disabled.en)).toBeTruthy();
    expect(screen.getByRole("link", { name: en["chat.otherPage"] }).getAttribute("href")).toBe("/student/dashboard");
    expect(screen.queryByLabelText(en["aria.composer"])).toBeNull();
    expect(document.body.textContent).not.toContain("SENTINEL-DISABLED-TEXT");
    expect(new Set(LocationLog.paths)).toEqual(new Set(["/chat"]));
  });

  it("from the turn (the controller reports it): the same state replaces the composer", async () => {
    const fake = createFakeController();
    renderChatPage({ fake });
    await screen.findByLabelText(en["aria.composer"]);
    act(() => fake.set({ state: turnState({ phase: "error", errorCode: "chat_disabled" }) }));
    await screen.findByText(en["chat.disabled.title"]);
    expect(screen.getByText(CHAT_ERROR_TEXTS.chat_disabled.en)).toBeTruthy();
    expect(screen.getByRole("link", { name: en["chat.otherPage"] })).toBeTruthy();
    expect(screen.queryByLabelText(en["aria.composer"])).toBeNull();
    expect(new Set(LocationLog.paths)).toEqual(new Set(["/chat"]));
  });
});

describe("errors always pass the chat error mapper", () => {
  const SENTINEL = "SENTINEL-SERVER-TEXT-9f3a";

  it("a failing class query shows the table text; the server text, the request text and the token appear nowhere", async () => {
    const { client } = renderChatPage({ classes: axiosLikeError(500, "internal_error", SENTINEL) });
    await screen.findByText(CHAT_ERROR_TEXTS.internal_error.en);
    expect(screen.getByRole("button", { name: en["error.retry"] })).toBeTruthy();
    expect(screen.getByRole("link", { name: en["chat.otherPage"] })).toBeTruthy();
    const dom = document.documentElement.outerHTML;
    expect(dom).not.toContain(SENTINEL);
    // Not in the query cache either (state, error object, fetch meta).
    const cache = client.getQueryCache().getAll();
    const dump = cache.map((q) => JSON.stringify({ s: q.state, k: q.queryKey, e: q.state.error && Object.getOwnPropertyNames(q.state.error).map((n) => String((q.state.error as never)[n])) }));
    for (const d of dump) expect(d).not.toContain(SENTINEL);
  });

  it("a status with no code (a bare 429) uses the generic table text", async () => {
    renderChatPage({ classes: axiosLikeError(429, null, SENTINEL) });
    await screen.findByText(CHAT_ERROR_TEXTS.rate_limited.en.replace("{n}", "30"));
    expect(document.documentElement.outerHTML).not.toContain(SENTINEL);
  });

  it("an answer that is not a class list is shown as the unexpected-response text", async () => {
    renderChatPage({ classes: { items: SENTINEL } });
    await screen.findByText(CHAT_ERROR_TEXTS.unexpected_response.en);
    expect(document.documentElement.outerHTML).not.toContain(SENTINEL);
  });

  it("a turn error is shown through the table by its code; a code that is not in the table gives the generic text and is not echoed", async () => {
    const fake = createFakeController();
    renderChatPage({ fake });
    await screen.findByLabelText(en["aria.composer"]);
    act(() => fake.set({ state: turnState({ phase: "error", errorCode: "stream_interrupted" }) }));
    // The text is on the page and, once, in the status region for screen readers.
    expect((await screen.findAllByText(CHAT_ERROR_TEXTS.stream_interrupted.en)).length).toBe(2);
    expect(document.documentElement.outerHTML).not.toContain(SENTINEL);
    act(() => fake.set({ state: turnState({ phase: "error", errorCode: `weird_${SENTINEL}` }) }));
    expect((await screen.findAllByText(CHAT_ERROR_TEXTS.unknown_error.en)).length).toBe(2);
    expect(document.documentElement.outerHTML).not.toContain(SENTINEL);
  });

  it("the retry button asks the class query again", async () => {
    const { academicApi } = await import("@/features/academic/api/academicApi");
    renderChatPage({ classes: axiosLikeError(500, "internal_error", SENTINEL) });
    await screen.findByText(CHAT_ERROR_TEXTS.internal_error.en);
    vi.spyOn(academicApi, "getMyClasses").mockResolvedValue([{ id: CLASS_A, name: "Class 10A", kind: "x", subjects: [] }] as never);
    await userEvent.click(screen.getByRole("button", { name: en["error.retry"] }));
    await screen.findByLabelText(en["scope.class.label"]);
  });
});

describe("scope picker on the page", () => {
  it("class first, then that class's subjects; changing the class clears the subject", async () => {
    renderChatPage();
    const cls = (await screen.findByLabelText(en["scope.class.label"])) as HTMLSelectElement;
    const sub = screen.getByLabelText(en["scope.subject.label"]) as HTMLSelectElement;
    expect(sub.disabled).toBe(true);
    await userEvent.selectOptions(cls, CLASS_A);
    expect(sub.disabled).toBe(false);
    expect([...sub.options].map((o) => o.textContent)).toEqual([en["scope.subject.placeholder"], "Mathematics", "Physics"]);
    await userEvent.selectOptions(sub, SUBJ_PHYS);
    expect(sub.value).toBe(SUBJ_PHYS);
    await userEvent.selectOptions(cls, CLASS_B);
    expect(sub.value).toBe("");
    expect([...sub.options].map((o) => o.textContent)).toEqual([en["scope.subject.placeholder"], "Art"]);
  });

  it("the controller gets the scope only when both are chosen; Send stays off until then", async () => {
    const fake = createFakeController();
    renderChatPage({ fake });
    const cls = await screen.findByLabelText(en["scope.class.label"]);
    const box = screen.getByLabelText(en["aria.composer"]);
    await userEvent.type(box, "hello");
    expect((screen.getByRole("button", { name: en["composer.send"] }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.selectOptions(cls, CLASS_A);
    expect((screen.getByRole("button", { name: en["composer.send"] }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
    expect((screen.getByRole("button", { name: en["composer.send"] }) as HTMLButtonElement).disabled).toBe(false);
    expect(fake.scopes.at(-1)).toEqual({ classId: CLASS_A, subjectId: SUBJ_MATH });
    expect(fake.scopes.slice(0, 2).every((s) => s === null)).toBe(true);
  });

  it("?class= preselects that class when the student is enrolled in it", async () => {
    renderChatPage({ route: `/chat?class=${CLASS_B}` });
    const cls = (await screen.findByLabelText(en["scope.class.label"])) as HTMLSelectElement;
    expect(cls.value).toBe(CLASS_B);
  });

  it("?class= with a class the student is not in is ignored, and does not reveal anything", async () => {
    renderChatPage({ route: "/chat?class=cccccccc-cccc-4ccc-8ccc-cccccccccccc" });
    const cls = (await screen.findByLabelText(en["scope.class.label"])) as HTMLSelectElement;
    expect(cls.value).toBe("");
    expect(screen.queryByText(/not found|404/i)).toBeNull();
  });

  it("the picker locks after the first message: no selects, the chosen names as plain text", async () => {
    const fake = createFakeController({ startsTurnOnSend: true });
    renderChatPage({ fake });
    await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
    await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
    await userEvent.type(screen.getByLabelText(en["aria.composer"]), "What is a prime?{Enter}");
    await waitFor(() => expect(fake.sent).toEqual(["What is a prime?"]));
    await waitFor(() => expect(screen.queryByLabelText(en["scope.class.label"])).toBeNull());
    expect(screen.queryByLabelText(en["scope.subject.label"])).toBeNull();
    expect(document.querySelector("select")).toBeNull();
    const locked = screen.getByRole("group", { name: en["aria.scope"] });
    expect(locked.textContent).toContain("Class 10A");
    expect(locked.textContent).toContain("Mathematics");
  });

  it("a chat that already has messages opens locked", async () => {
    const turn = turnState({ phase: "done", text: "An answer.", language: "en" });
    const fake = createFakeController({ turns: [{ id: "t1", question: "Q?", turn }], state: turn });
    renderChatPage({ fake, route: `/chat?class=${CLASS_A}` });
    await ready();
    await screen.findByText("Q?");
    expect(document.querySelector("select")).toBeNull();
  });
});

describe("sending is a seam: the controller", () => {
  it("Send stays off until a class and a subject are chosen, and there is no 'not switched on' line any more", async () => {
    renderChatPage();
    await screen.findByLabelText(en["aria.composer"]);
    expect(document.body.textContent).not.toMatch(/not switched on/i);
    await userEvent.type(screen.getByLabelText(en["aria.composer"]), "hello");
    expect((screen.getByRole("button", { name: en["composer.send"] }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
    await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
    expect((screen.getByRole("button", { name: en["composer.send"] }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a question is passed to send() cleaned, and the draft is cleared", async () => {
    const fake = createFakeController();
    renderChatPage({ fake });
    await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
    await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
    const box = screen.getByLabelText(en["aria.composer"]) as HTMLTextAreaElement;
    await userEvent.type(box, "  what   is   a prime  ");
    await userEvent.click(screen.getByRole("button", { name: en["composer.send"] }));
    expect(fake.sent).toEqual(["what is a prime"]);
    expect(box.value).toBe("");
  });

  it("while a turn is running Send is off and Enter sends nothing", async () => {
    const fake = createFakeController({ startsTurnOnSend: true });
    renderChatPage({ fake });
    await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
    await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
    const box = screen.getByLabelText(en["aria.composer"]);
    await userEvent.type(box, "first{Enter}");
    await waitFor(() => expect(fake.sent).toEqual(["first"]));
    await userEvent.type(box, "second{Enter}");
    expect(fake.sent).toEqual(["first"]);
    // Step 6b-13 (changed): the round Stop button takes the place of Send while a turn runs, so Send is not on screen at all
    // (it used to be on screen and disabled).
    expect(screen.queryByRole("button", { name: en["composer.send"] })).toBeNull();
    expect(screen.getByRole("button", { name: en["composer.stop"] })).toBeTruthy();
  });
});

describe("the message list on the page", () => {
  it("shows the questions and answers from the controller's state, not from the network", async () => {
    const t1 = turnState({ phase: "done", text: "First **answer**.", language: "en" });
    const fake = createFakeController({ turns: [{ id: "t1", question: "First question?", turn: t1 }], state: t1 });
    renderChatPage({ fake });
    await screen.findByText("First question?");
    const log = screen.getByRole("log");
    expect(within(log).getByText("answer").tagName).toBe("STRONG");
  });
});

describe("status for screen readers", () => {
  it("one polite status region; the log itself is not live; tokens do not change the status text", async () => {
    const fake = createFakeController();
    renderChatPage({ fake });
    await screen.findByLabelText(en["aria.composer"]);
    const status = screen.getByRole("status", { name: en["aria.status"] });
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(screen.getByRole("log").getAttribute("aria-live")).toBe("off");
    expect(status.textContent).toBe("");

    const t0 = turnState({ phase: "streaming", text: "Hel" });
    act(() => fake.set({ state: t0, turns: [{ id: "t", question: "Q?", turn: t0 }] }));
    // Step 6b-13 (changed): the running line is "Thinking…" (status.thinking) from Send to the end; status.working is gone.
    expect(status.textContent).toBe(en["status.thinking"]);
    const writes: string[] = [];
    const observer = new MutationObserver(() => writes.push(status.textContent ?? ""));
    observer.observe(status, { childList: true, subtree: true, characterData: true });
    for (const text of ["Hell", "Hello", "Hello wor", "Hello world"]) {
      const t = turnState({ phase: "streaming", text });
      act(() => fake.set({ state: t, turns: [{ id: "t", question: "Q?", turn: t }] }));
    }
    await Promise.resolve();
    observer.disconnect();
    expect(writes).toEqual([]);
    const done = turnState({ phase: "done", text: "Hello world." });
    act(() => fake.set({ state: done, turns: [{ id: "t", question: "Q?", turn: done }] }));
    expect(status.textContent).toBe(en["status.ready"]);
    expect(status.textContent).not.toContain("Hello");
  });
});

describe("accessibility of the page structure", () => {
  it("has a skip link that moves focus past the scope picker to the question box", async () => {
    renderChatPage();
    await screen.findByLabelText(en["scope.class.label"]);
    const skip = screen.getByRole("link", { name: en["chat.skip"] });
    const all = [...document.querySelectorAll<HTMLElement>("a[href], button, select, textarea")].filter((el) => !(el as HTMLButtonElement).disabled);
    const classSelect = screen.getByLabelText(en["scope.class.label"]);
    expect(all.indexOf(skip)).toBeLessThan(all.indexOf(classSelect));
    await userEvent.click(skip);
    expect(document.activeElement).toBe(screen.getByLabelText(en["aria.composer"]));
  });

  it("every interactive control of the page is at least 44 px high (touch target class)", async () => {
    renderChatPage();
    await screen.findByLabelText(en["scope.class.label"]);
    const main = screen.getByRole("main");
    for (const el of main.querySelectorAll<HTMLElement>("button, select, textarea, a[href]")) {
      expect(el.className, el.outerHTML.slice(0, 80)).toMatch(/min-h-\[44px\]|\bmin-h-11\b|\bh-11\b/);
    }
  });

  it("fills the viewport with dvh, keeps the composer at the bottom of its own column, and never scrolls sideways", async () => {
    const { container } = renderChatPage();
    await screen.findByLabelText(en["scope.class.label"]);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toMatch(/\bh-dvh\b/);
    const main = screen.getByRole("main");
    expect(main.className).toMatch(/overflow-hidden/);
    expect(main.className).not.toMatch(/overflow-y-auto/);
    const log = screen.getByRole("log");
    expect(log.className).toMatch(/overflow-y-auto/);
    expect(log.className).toMatch(/overflow-x-hidden/);
    const composer = screen.getByLabelText(en["aria.composer"]).closest("form") as HTMLElement;
    expect(composer.className).toMatch(/safe-area-inset-bottom/);
    expect(composer.className).toMatch(/shrink-0/);
    expect(document.querySelector("[style]")).toBeNull();
  });
});

describe("language", () => {
  // 6b-14 (deliberate change): the language switch is no longer on the chat page. The choice is made on the Settings page, and the chat
  // page only reads it. This test used to click the switch in the header; it now has the page header carry no language control at all,
  // and changes the language through the store (what the Settings radio group does) to prove the labels still follow it.
  it("with the Marathi flag on, the header has no language control, and the labels follow a change made elsewhere", async () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "true");
    renderChatPage();
    await ready();
    const header = within(screen.getByTestId("chat-header"));
    expect(header.queryByRole("group", { name: "Language" })).toBeNull();
    expect(header.queryByRole("radiogroup")).toBeNull();
    expect(header.queryByRole("button", { name: "मराठी" })).toBeNull();
    expect(header.queryByRole("button", { name: "English" })).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    act(() => setUiLanguage("mr"));
    expect(await screen.findByRole("heading", { level: 1, name: mr["chat.title"] })).toBeTruthy();
    expect(screen.getByLabelText(mr["aria.composer"])).toBeTruthy();
    expect(screen.getByText(mr["state.empty"])).toBeTruthy();
  });

  it("with the flag off there is no switch, and a stored Marathi choice is ignored", async () => {
    window.localStorage.setItem("chat_ui_language", "mr");
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "false");
    resetLanguageStore();
    renderChatPage();
    await ready();
    // 6b-14: the key language.label is gone with the switch; the page has no language control of any kind.
    expect(screen.queryByRole("group", { name: "Language" })).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: en["chat.title"] })).toBeTruthy();
    expect(document.body.textContent).not.toContain(mr["chat.title"]);
    expect(document.body.textContent).not.toContain(mr["composer.send"]);
  });

  it("the Marathi flag off also keeps error texts English", async () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "false");
    window.localStorage.setItem("chat_ui_language", "mr");
    resetLanguageStore();
    renderChatPage({ classes: axiosLikeError(500, "internal_error", "S") });
    await screen.findByText(CHAT_ERROR_TEXTS.internal_error.en);
    expect(document.body.textContent).not.toContain(CHAT_ERROR_TEXTS.internal_error.mr);
    setUiLanguage("mr");
  });
});

describe("no text anywhere but the screen", () => {
  const QUESTION = "SENTINEL-QUESTION-TEXT-71c2";
  const ANSWER = "SENTINEL-ANSWER-TEXT-9d0e";

  it("question and answer text are in no attribute, not in the title, not in the address", async () => {
    const turn = turnState({ phase: "done", text: `An answer with ${ANSWER}.`, language: "en" });
    const fake = createFakeController({ turns: [{ id: "t1", question: `Q ${QUESTION}`, turn }], state: turn });
    renderChatPage({ fake });
    await screen.findByText(new RegExp(QUESTION));
    await userEvent.type(screen.getByLabelText(en["aria.composer"]), `draft ${QUESTION}`);
    expect(document.body.textContent).toContain(ANSWER);
    for (const value of allAttributeValues()) {
      expect(value).not.toContain("SENTINEL-");
    }
    expect(document.title).not.toContain("SENTINEL");
    for (const p of LocationLog.paths) expect(p).not.toContain("SENTINEL");
    expect(window.location.href).not.toContain("SENTINEL");
  });

  it("nothing is stored for the draft or the chat: browser storage holds no sentinel", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const fake = createFakeController();
    renderChatPage({ fake });
    await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), CLASS_A);
    await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_MATH);
    await userEvent.type(screen.getByLabelText(en["aria.composer"]), `${QUESTION}{Enter}`);
    expect(setItem).not.toHaveBeenCalled();
    expect(JSON.stringify({ ...window.localStorage })).not.toContain("SENTINEL");
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain("SENTINEL");
  });

  it("no identifiers of documents, providers or models are shown", async () => {
    const turn = turnState({ phase: "done", text: "An answer.", language: "en", messageId: "m-1", userMessageId: "m-0", clientRequestId: "r-1" });
    const fake = createFakeController({ turns: [{ id: "t1", question: "Q?", turn }], state: turn });
    renderChatPage({ fake });
    await screen.findByText("Q?");
    const text = document.body.textContent ?? "";
    for (const bad of ["m-1", "m-0", "r-1", "model", "provider", "document"]) expect(text.toLowerCase()).not.toContain(bad);
  });
});

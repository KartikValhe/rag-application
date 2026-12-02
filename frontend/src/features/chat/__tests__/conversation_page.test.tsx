// Step 6b-10: a stored conversation on /chat/:conversationId, New chat and delete. The REAL turn controller over synthetic streams
// (real stream client, fake fetch), a fake REST api and a manual clock. Vitest and jsdom. No backend, no provider, no real stream.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts";
import { chatKeys } from "../page/chatKeys";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { LABEL_KEYS } from "../i18n/labelKeys";
import { resetLanguageStore } from "../i18n/languageStore";
import { CONSOLE_METHODS, LocationLog } from "./pageHarness";
import { mountChat } from "./historyRig";
import { openStream, settle, type ControlledBody } from "./streamHarness";
import { META, STREAMS, wire } from "./chatStreams";
import { CONV_1, CONV_2, SENTINEL, answer, axiosError, conversation, makeFakeRestApi, messagePage, question, uid } from "./historyFixtures";
import { CONVERSATION_ID } from "./streamHarness";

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
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const PAIR = [question(uid(1), "what is a prop"), answer(uid(2), { content: "A prop is an input [S1]." })];
const route = (id = CONV_1) => `/chat/${id}`;
const box = () => screen.getByLabelText(en["aria.composer"]) as HTMLTextAreaElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const lastPath = () => LocationLog.paths[LocationLog.paths.length - 1];

function openChat(over: Partial<Parameters<typeof mountChat>[0]> = {}) {
  return mountChat({ route: route(), conversations: [conversation(CONV_1)], messages: { [CONV_1]: messagePage(PAIR) }, ...over });
}

/** A stream the test feeds by hand: the turn stays running until `finish()`. */
function handFed() {
  const hand: { body: ControlledBody | null; signal: AbortSignal | null | undefined } = { body: null, signal: undefined };
  return {
    hand,
    responder: (call: { signal?: AbortSignal | null }) => {
      const s = openStream(call.signal);
      hand.body = s.body;
      hand.signal = call.signal;
      return s.response;
    },
  };
}

describe("opening a stored conversation", () => {
  it("loads the stored messages and shows the answer with its citations", async () => {
    openChat();
    expect(await screen.findByText("what is a prop")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText(/A prop is an input/).length).toBeGreaterThan(0));
    expect(screen.getByRole("button", { name: "Source 1" })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Source 1" }));
    expect(await screen.findByText(/Intro to React/)).toBeTruthy();
  });

  it("shows class and subject read-only, with no picker", async () => {
    openChat();
    await screen.findByText("what is a prop");
    const scope = screen.getByRole("group", { name: en["aria.scope"] });
    expect(within(scope).getByText("Class 10A")).toBeTruthy();
    expect(within(scope).getByText("Mathematics")).toBeTruthy();
    expect(screen.queryByLabelText(en["scope.class.label"])).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("a chat with no subject shows 'All subjects'", async () => {
    openChat({ conversations: [conversation(CONV_1, { subject: null })] });
    await screen.findByText("what is a prop");
    expect(within(screen.getByRole("group", { name: en["aria.scope"] })).getByText(en["scope.subject.all"])).toBeTruthy();
  });

  it("shows a skeleton while it loads", async () => {
    openChat({ messages: { [CONV_1]: () => new Promise(() => undefined) } });
    const log = await screen.findByRole("log");
    expect(log.querySelector('[aria-busy="true"]')).toBeTruthy();
  });

  it("'Show earlier messages' loads the older page and puts it in front", async () => {
    const older = [question(uid(11), "an older question"), answer(uid(12), { content: "an older answer" })];
    const newest = [question(uid(13), "the newest question"), answer(uid(14), { content: "the newest answer" })];
    const { rig } = openChat({ messages: { [CONV_1]: [messagePage(newest, true), messagePage(older, false)] } });
    await screen.findByText("the newest question");
    await userEvent.click(await screen.findByRole("button", { name: en["chat.earlier"] }));
    await screen.findByText("an older question");
    const text = screen.getByRole("log").textContent ?? "";
    expect(text.indexOf("an older question")).toBeLessThan(text.indexOf("the newest question"));
    expect(rig.listCalls[1].before).toBe(uid(13));
    expect(screen.queryByRole("button", { name: en["chat.earlier"] })).toBeNull();
  });

  it("continuing uses the normal send path in the same conversation, with the scope locked", async () => {
    const { rig } = openChat({ responders: [(call) => handFedAnswered(call.signal)] });
    await screen.findByText("what is a prop");
    await userEvent.type(box(), "and what is state?");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(rig.fetch.calls.length).toBe(1));
    expect(rig.fetch.calls[0].url).toContain(`/chat/conversations/${CONVERSATION_ID}/messages`);
    expect(rig.created.count).toBe(0);
    await screen.findByText("and what is state?");
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});

function handFedAnswered(signal?: AbortSignal | null): Response {
  const s = openStream(signal);
  void (async () => {
    for (const chunk of STREAMS.answered) s.body.push(chunk);
    s.body.close();
  })();
  return s.response;
}

describe("a chat that cannot be opened", () => {
  const neutral = () => screen.findByTestId("chat-notfound");

  it("an id that is not a uuid shows the neutral state and makes no request at all", async () => {
    const { api, rig } = mountChat({ route: "/chat/not-a-uuid-at-all" });
    const state = await neutral();
    expect(within(state).getByText(en["chat.notFound.title"])).toBeTruthy();
    expect(within(state).getByRole("link", { name: en["chat.new"] })).toBeTruthy();
    expect(api.calls.get.length).toBe(0);
    expect(rig.listCalls.length).toBe(0);
    expect(document.documentElement.outerHTML).not.toContain("not-a-uuid-at-all");
  });

  it("404 and 403 look exactly the same, in every part of the page", async () => {
    const html: string[] = [];
    for (const [status, code] of [[404, "not_found"], [403, "permission_denied"]] as const) {
      const api = makeFakeRestApi();
      api.on.get = async () => {
        throw axiosError(status, code);
      };
      const m = mountChat({ route: route(), api, messages: { [CONV_1]: { reject: axiosError(status, code) } } });
      await neutral();
      await waitFor(() => expect(m.rig.listCalls.length).toBeGreaterThanOrEqual(0));
      html.push(document.body.innerHTML);
      cleanup();
    }
    expect(html[0]).toBe(html[1]);
    expect(html[0]).not.toContain(SENTINEL);
    expect(html[0]).not.toContain(CHAT_ERROR_TEXTS.permission_denied.en);
  });

  it("a 403 on the detail alone (the messages load fine) is the same neutral state as a 404 on the detail alone", async () => {
    const html: string[] = [];
    for (const [status, code] of [[404, "not_found"], [403, "permission_denied"]] as const) {
      const api = makeFakeRestApi();
      api.on.get = async () => {
        throw axiosError(status, code);
      };
      mountChat({ route: route(), api, messages: { [CONV_1]: messagePage(PAIR) } });
      await neutral();
      html.push(document.body.innerHTML);
      cleanup();
    }
    expect(html[0]).toBe(html[1]);
  });

  it("a conversation that is missing and a conversation of someone else (the messages say 404) look the same", async () => {
    const a = mountChat({ route: route(), conversations: [] });
    await neutral();
    const first = document.body.innerHTML;
    a.unmount();
    cleanup();
    mountChat({ route: route(), conversations: [conversation(CONV_1)], messages: { [CONV_1]: { reject: axiosError(404, "not_found") } } });
    await neutral();
    expect(document.body.innerHTML).toBe(first);
  });

  it("a failure that may pass shows the mapped text with Try again, and Try again loads the chat", async () => {
    const api = makeFakeRestApi({ conversations: [conversation(CONV_1)] });
    let fail = true;
    api.on.get = async () => {
      if (fail) throw axiosError(503, "service_unavailable");
      return conversation(CONV_1);
    };
    mountChat({ route: route(), api, messages: { [CONV_1]: messagePage(PAIR) } });
    expect(await screen.findByText(CHAT_ERROR_TEXTS.service_unavailable.en)).toBeTruthy();
    expect(document.documentElement.outerHTML).not.toContain(SENTINEL);
    fail = false;
    await userEvent.click(button(en["error.retry"]));
    expect(await screen.findByText("what is a prop")).toBeTruthy();
  });

  it("offline while loading the messages shows the network text with Try again", async () => {
    const { rig } = openChat({ messages: { [CONV_1]: [{ reject: { isAxiosError: true, name: "AxiosError", message: SENTINEL } }, messagePage(PAIR)] } });
    expect(await screen.findByText(CHAT_ERROR_TEXTS.network_error.en)).toBeTruthy();
    await userEvent.click(button(en["error.retry"]));
    expect(await screen.findByText("what is a prop")).toBeTruthy();
    expect(rig.listCalls.length).toBe(2);
  });
});

describe("stored rows use the same paths as live turns", () => {
  it("a pending answer is looked for by the poller and shows when it is stored", async () => {
    const pending = answer(uid(2), { outcome: "pending", content: "", citations: [] });
    const stored = answer(uid(2), { content: "The finished stored answer." });
    const { rig } = openChat({ messages: { [CONV_1]: [messagePage([question(uid(1), "waiting question"), pending]), messagePage([question(uid(1), "waiting question"), stored])] } });
    await screen.findByText("waiting question");
    expect((await screen.findAllByText(en["poll.working"])).length).toBeGreaterThan(0);
    expect(rig.listCalls.length).toBe(1);
    await act(async () => {
      await rig.time.advance(3000);
    });
    await screen.findByText("The finished stored answer.");
    expect(rig.listCalls.length).toBe(2);
    expect(screen.queryByText(en["poll.working"])).toBeNull();
  });

  it.each([
    ["refused_by_model", "notice.refused"],
    ["truncated", "notice.truncated"],
    ["interrupted", "stream.interrupted"],
    ["fallback_retrieval_only", "notice.passages_only"],
  ] as const)("a stored %s answer shows the shared notice", async (outcome, key) => {
    openChat({ messages: { [CONV_1]: messagePage([question(uid(1), "q"), answer(uid(2), { outcome, partial: outcome === "interrupted" })]) } });
    await screen.findByText("q");
    expect((await screen.findAllByText(en[key])).length).toBeGreaterThan(0);
  });
});

describe("New chat", () => {
  it("from a stored chat leads to a fresh page: an unlocked picker, an empty list, no stored messages", async () => {
    openChat();
    await screen.findByText("what is a prop");
    await userEvent.click(screen.getByRole("link", { name: en["chat.new"] }));
    await screen.findByLabelText(en["scope.class.label"]);
    expect(lastPath()).toBe("/chat");
    expect(screen.queryByText("what is a prop")).toBeNull();
    expect(screen.getByText(en["state.empty"])).toBeTruthy();
  });

  it("with an idle chat on /chat it resets in place and asks nothing", async () => {
    const { rig } = mountChat({ conversations: [], responders: [(call) => handFedAnswered(call.signal)] });
    const { selectOptions } = userEvent;
    await selectOptions(await screen.findByLabelText(en["scope.class.label"]), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    await selectOptions(screen.getByLabelText(en["scope.subject.label"]), "11111111-1111-4111-8111-111111111111");
    await userEvent.type(box(), "hello there");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(rig.fetch.calls.length).toBe(1));
    await screen.findByText(en["status.ready"], { selector: '[role="status"]' });
    expect(screen.queryByLabelText(en["scope.class.label"])).toBeNull();
    await userEvent.click(screen.getByRole("link", { name: en["chat.new"] }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await screen.findByLabelText(en["scope.class.label"]);
    expect(screen.queryByText("hello there")).toBeNull();
    expect((screen.getByLabelText(en["scope.class.label"]) as HTMLSelectElement).value).toBe("");
  });

  it("while a turn runs it asks first; Cancel changes nothing and the turn keeps running", async () => {
    const feed = handFed();
    const { rig } = mountChat({ conversations: [], responders: [feed.responder] });
    await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), "11111111-1111-4111-8111-111111111111");
    await userEvent.type(box(), "a long question");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(rig.fetch.calls.length).toBe(1));
    act(() => feed.hand.body?.push(wire.meta()));
    await userEvent.click(screen.getByRole("link", { name: en["chat.new"] }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(en["chat.newConfirm.title"])).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: en["delete.confirm.cancel"] }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(feed.hand.signal?.aborted).toBe(false);
    expect(screen.getByText("a long question")).toBeTruthy();
    expect(screen.getByRole("button", { name: en["composer.stop"] })).toBeTruthy();
  });

  it("while a turn runs, confirming stops it and starts a fresh chat", async () => {
    const feed = handFed();
    const { rig } = mountChat({ conversations: [], responders: [feed.responder] });
    await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), "11111111-1111-4111-8111-111111111111");
    await userEvent.type(box(), "a long question");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(rig.fetch.calls.length).toBe(1));
    act(() => feed.hand.body?.push(wire.meta()));
    await userEvent.click(screen.getByRole("link", { name: en["chat.new"] }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: en["chat.newConfirm.yes"] }));
    await screen.findByLabelText(en["scope.class.label"]);
    expect(feed.hand.signal?.aborted).toBe(true);
    expect(screen.queryByText("a long question")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("delete", () => {
  // Step 6b-13 (changed): Delete chat used to be a button in a row of buttons under the title. It is now the one item of the more menu
  // in the top bar, so every test opens the menu and presses the item. Everything after that press (the confirmation, the server
  // call, what is removed) is unchanged.
  const chooseDelete = async () => {
    await userEvent.click(screen.getByRole("button", { name: en["menu.more"] }));
    await userEvent.click(screen.getByRole("menuitem", { name: en["delete.action"] }));
  };
  const dialog = () => screen.findByRole("alertdialog");

  it("needs a confirmation: pressing Delete sends nothing, and Cancel does nothing", async () => {
    const { api } = openChat();
    await screen.findByText("what is a prop");
    await chooseDelete();
    const d = await dialog();
    expect(within(d).getByText(en["delete.confirm.title"])).toBeTruthy();
    expect(api.calls.del).toEqual([]);
    await userEvent.click(within(d).getByRole("button", { name: en["delete.confirm.cancel"] }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.calls.del).toEqual([]);
    expect(screen.getByText("what is a prop")).toBeTruthy();
  });

  it("is never done before the server answers; on success the open chat is left for /chat and its cached data is gone", async () => {
    let finish: () => void = () => undefined;
    const api = makeFakeRestApi({ conversations: [conversation(CONV_1)] });
    api.on.del = () => new Promise<void>((resolve) => (finish = resolve));
    const { client } = openChat({ api });
    await screen.findByText("what is a prop");
    expect(client.getQueryCache().find({ queryKey: chatKeys.conversation("user-1", CONV_1) })).toBeTruthy();
    await chooseDelete();
    await userEvent.click(within(await dialog()).getByRole("button", { name: en["delete.confirm.yes"] }));
    await waitFor(() => expect(api.calls.del).toEqual([CONV_1]));
    // The request is out, the server has not answered: nothing was removed yet.
    expect(lastPath()).toBe(route());
    expect(screen.getByText("what is a prop")).toBeTruthy();
    expect(client.getQueryCache().find({ queryKey: chatKeys.conversation("user-1", CONV_1) })).toBeTruthy();
    await act(async () => {
      finish();
      await settle();
    });
    await screen.findByLabelText(en["scope.class.label"]);
    expect(lastPath()).toBe("/chat");
    expect(screen.queryByText("what is a prop")).toBeNull();
    expect(client.getQueryCache().findAll({ queryKey: chatKeys.conversation("user-1", CONV_1) })).toEqual([]);
  });

  it("a failure keeps everything and shows the mapped error, never the server's words", async () => {
    const api = makeFakeRestApi({ conversations: [conversation(CONV_1)] });
    api.on.del = async () => {
      throw axiosError(500, "internal_error");
    };
    openChat({ api });
    await screen.findByText("what is a prop");
    await chooseDelete();
    const d = await dialog();
    await userEvent.click(within(d).getByRole("button", { name: en["delete.confirm.yes"] }));
    expect(await within(d).findByText(CHAT_ERROR_TEXTS.internal_error.en)).toBeTruthy();
    expect(lastPath()).toBe(route());
    expect(screen.getByText("what is a prop")).toBeTruthy();
    expect(document.documentElement.outerHTML).not.toContain(SENTINEL);
  });

  it("a row of the history list: removed after the server says yes, kept after a failure", async () => {
    const api = makeFakeRestApi({ conversations: [conversation(CONV_1, { title: "keep me" }), conversation(CONV_2, { title: "delete me" })] });
    let fail = true;
    api.on.del = async () => {
      if (fail) throw axiosError(503, "service_unavailable");
    };
    const { client } = mountChat({ api });
    await userEvent.click(await screen.findByRole("button", { name: en["history.open"] }));
    await screen.findByText("delete me");
    const row = () => screen.getAllByTestId("history-row")[1];
    await userEvent.click(within(row()).getByRole("button", { name: en["delete.action"] }));
    const d = await dialog();
    await userEvent.click(within(d).getByRole("button", { name: en["delete.confirm.yes"] }));
    expect(await within(d).findByText(CHAT_ERROR_TEXTS.service_unavailable.en)).toBeTruthy();
    expect(screen.getAllByTestId("history-row").length).toBe(2);
    fail = false;
    await userEvent.click(within(d).getByRole("button", { name: en["delete.confirm.yes"] }));
    await waitFor(() => expect(screen.queryByText("delete me")).toBeNull());
    expect(screen.getAllByTestId("history-row").length).toBe(1);
    expect(screen.getByText("keep me")).toBeTruthy();
    expect(api.calls.del).toEqual([CONV_2, CONV_2]);
    expect(client.getQueryCache().findAll({ queryKey: chatKeys.conversation("user-1", CONV_2) })).toEqual([]);
    expect(JSON.stringify(client.getQueryCache().find({ queryKey: chatKeys.conversations("user-1") })?.state.data)).not.toContain("delete me");
  });

  it("is not offered while the conversation has a turn running, and comes back when it ends", async () => {
    const feed = handFed();
    const api = makeFakeRestApi({ conversations: [conversation(CONVERSATION_ID, { title: "this chat" }), conversation(CONV_2, { title: "another chat" })] });
    const { rig } = mountChat({ route: route(CONVERSATION_ID), api, messages: { [CONVERSATION_ID]: messagePage(PAIR) }, responders: [feed.responder] });
    await screen.findByText("what is a prop");
    await userEvent.click(screen.getByRole("button", { name: en["menu.more"] }));
    expect((screen.getByRole("menuitem", { name: en["delete.action"] }) as HTMLButtonElement).disabled).toBe(false);
    await userEvent.keyboard("{Escape}");
    await userEvent.type(box(), "one more question");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(rig.fetch.calls.length).toBe(1));
    act(() => feed.hand.body?.push(wire.meta()));
    // Step 6b-13 (changed): the item of the menu is shown but off while the turn runs (it used to leave the page); no button of the
    // page offers Delete chat any more.
    expect(screen.queryByRole("button", { name: en["delete.action"] })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: en["menu.more"] }));
    expect((screen.getByRole("menuitem", { name: en["delete.action"] }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: en["history.open"] }));
    const rows = await screen.findAllByTestId("history-row");
    expect(within(rows[0]).queryByRole("button", { name: en["delete.action"] })).toBeNull();
    expect(within(rows[1]).getByRole("button", { name: en["delete.action"] })).toBeTruthy();
    act(() => {
      for (const chunk of STREAMS.answered.slice(1)) feed.hand.body?.push(chunk);
      feed.hand.body?.close();
    });
    await waitFor(() => expect(within(screen.getAllByTestId("history-row")[0]).queryByRole("button", { name: en["delete.action"] })).toBeTruthy());
  });

  it("no text anywhere promises a retention period or that data is gone from servers", async () => {
    const forbidden = /retention|retain|\bdays?\b|\bweeks?\b|\bmonths?\b|\bpermanent|\bforever|erase|\bserver|\bbackup|gone for good|cannot be (undone|recovered)|irreversib|wiped|purg/i;
    for (const key of LABEL_KEYS) {
      if (!/^(delete|history|chat\.new|chat\.notFound)/.test(key)) continue;
      expect(en[key], key).not.toMatch(forbidden);
    }
    expect(en["delete.confirm.body"]).toMatch(/removed from your history/i);
    expect(mr["delete.confirm.body"].length).toBeGreaterThan(10);
    openChat();
    await screen.findByText("what is a prop");
    await chooseDelete();
    const d = await dialog();
    expect(d.textContent ?? "").not.toMatch(forbidden);
    await userEvent.click(within(d).getByRole("button", { name: en["delete.confirm.cancel"] }));
    await userEvent.click(screen.getByRole("button", { name: en["history.open"] }));
    expect((await screen.findByTestId("history-panel")).textContent ?? "").not.toMatch(forbidden);
  });
});

describe("a second user", () => {
  it("sees no open conversation, no history and no stored messages of the first", async () => {
    const first = openChat({ userId: "user-1" });
    await screen.findByText("what is a prop");
    const client = first.client;
    first.unmount();
    cleanup();
    client.clear();
    const second = mountChat({ route: route(), userId: "user-2", client, conversations: [], messages: {} });
    await screen.findByTestId("chat-notfound");
    expect(screen.queryByText("what is a prop")).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("A prop is an input");
    expect(second.rig.created.count).toBe(0);
    const keys = client.getQueryCache().getAll().map((q) => JSON.stringify(q.queryKey));
    expect(keys.every((k) => !k.includes("user-1"))).toBe(true);
  });
});

void META;

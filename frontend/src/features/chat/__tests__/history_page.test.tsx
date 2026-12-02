// Step 6b-10: the history list of the chat page. Vitest and jsdom; fake REST api, no backend, no network.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { fillSlots } from "../i18n/format";
import { resetLanguageStore, setUiLanguage } from "../i18n/languageStore";
import { HISTORY_MAX_ROWS, HISTORY_PAGE_SIZE } from "../history/historyData";
import { CONSOLE_METHODS, allAttributeValues } from "./pageHarness";
import { mountChat } from "./historyRig";
import {
  DEVANAGARI_TITLE,
  HOSTILE_CHAT_TITLE,
  HOSTILE_PIECES,
  LONG_TITLE,
  SENTINEL,
  axiosError,
  conversation,
  makeFakeRestApi,
  manyConversations,
  uid,
} from "./historyFixtures";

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
  // Nothing logs, in any test of this file (React warnings included).
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const openHistory = async (label: string = en["history.open"]) => {
  await userEvent.click(await screen.findByRole("button", { name: label }));
  return screen.findByTestId("history-panel");
};
const rows = () => screen.queryAllByTestId("history-row");
const titles = () => screen.queryAllByTestId("history-title");

describe("the list", () => {
  it("opens from a History control and shows the newest chats first, each with title, class, subject and date", async () => {
    mountChat({
      conversations: [
        conversation(uid(1), { title: "first chat", last_message_at: "2026-11-29T13:16:14Z" }),
        conversation(uid(2), { title: "second chat", class: { id: uid(50), name: "Class 9B" }, subject: { id: uid(51), name: "Physics" } }),
      ],
    });
    const panel = await openHistory();
    await waitFor(() => expect(rows().length).toBe(2));
    expect(titles().map((t) => t.textContent)).toEqual(["first chat", "second chat"]);
    const first = rows()[0];
    expect(within(first).getByText("Class 10A")).toBeTruthy();
    expect(within(first).getByText("Mathematics")).toBeTruthy();
    expect(within(first).getByText(/Nov/)).toBeTruthy();
    expect(within(rows()[1]).getByText("Physics")).toBeTruthy();
    expect(within(panel).getByRole("heading", { name: en["history.title"] })).toBeTruthy();
    expect(within(panel).getByRole("list", { name: en["aria.history.list"] })).toBeTruthy();
  });

  it("asks for nothing until it is opened, and then for one page of the fixed size", async () => {
    const { api } = mountChat({ conversations: manyConversations(3) });
    await screen.findByRole("button", { name: en["history.open"] });
    expect(api.calls.list.length).toBe(0);
    await openHistory();
    await waitFor(() => expect(rows().length).toBe(3));
    expect(api.calls.list).toEqual([{ cursor: undefined, limit: HISTORY_PAGE_SIZE }]);
  });

  it("a row opens its conversation through a plain link to /chat/<id>, and the address holds the id only", async () => {
    mountChat({ conversations: [conversation(uid(7), { title: "secret student words" })] });
    await openHistory();
    const link = await screen.findByRole("link", { name: /secret student words/ });
    expect(link.getAttribute("href")).toBe(`/chat/${uid(7)}`);
  });

  it("shows the title as one plain text node: hostile titles add no element and no attribute, and the text stays visible", async () => {
    mountChat({ conversations: [conversation(uid(1), { title: HOSTILE_CHAT_TITLE }), conversation(uid(2), { title: DEVANAGARI_TITLE }), conversation(uid(3), { title: LONG_TITLE })] });
    await openHistory();
    await waitFor(() => expect(rows().length).toBe(3));
    for (const node of titles()) {
      expect(node.children.length, "the title element holds only text").toBe(0);
      expect(node.childNodes.length).toBe(1);
      expect(node.childNodes[0].nodeType).toBe(Node.TEXT_NODE);
      expect(node.querySelectorAll("a, img, script, svg, style, iframe, form, input, [href], [src], [style], [srcset], [onclick]").length).toBe(0);
      expect(node.className).toMatch(/line-clamp-2|truncate/);
      expect(node.className).toMatch(/break-words|overflow-wrap|\[overflow-wrap:anywhere\]/);
    }
    expect(titles()[0].textContent).toBe(HOSTILE_CHAT_TITLE);
    expect(titles()[1].textContent).toBe(DEVANAGARI_TITLE);
    // The page itself has no script, image or inline style because of a title.
    expect(document.querySelectorAll("script, img, iframe, [style], [srcset]").length).toBe(0);
    for (const row of rows()) expect(Array.from(row.querySelectorAll("*")).filter((el) => /^on/i.test(el.getAttributeNames().join(" "))).length).toBe(0);
  });

  it("no attribute, no tooltip and no document title holds a chat title or any piece of hostile text", async () => {
    mountChat({ conversations: [conversation(uid(1), { title: HOSTILE_CHAT_TITLE }), conversation(uid(2), { title: DEVANAGARI_TITLE })] });
    await openHistory();
    await waitFor(() => expect(rows().length).toBe(2));
    const values = allAttributeValues();
    for (const piece of [...HOSTILE_PIECES, DEVANAGARI_TITLE, HOSTILE_CHAT_TITLE]) {
      expect(values.filter((v) => v.includes(piece)), piece).toEqual([]);
    }
    expect(document.title).not.toContain("javascript");
    // The app shell has its own titled buttons; the chat area and the history list have none.
    expect(screen.getByTestId("history-panel").querySelectorAll("[title]").length).toBe(0);
    expect(screen.getByTestId("chat-area").querySelectorAll("[title]").length).toBe(0);
    expect(window.location.href).not.toContain("onerror");
  });

  it("the delete button of a row is named by an id reference, not by the student's title", async () => {
    mountChat({ conversations: [conversation(uid(1), { title: "my private question" })] });
    await openHistory();
    const del = await within(await screen.findByTestId("history-row")).findByRole("button", { name: en["delete.action"] });
    expect(del.getAttribute("aria-label")).toBeNull();
    expect(del.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(del.getAttribute("aria-describedby") ?? "")?.textContent).toBe("my private question");
  });

  it("a chat with no subject shows the read-only 'All subjects' label, and a chat with no title yet says so", async () => {
    mountChat({ conversations: [conversation(uid(1), { subject: null, title: null })] });
    await openHistory();
    const row = await screen.findByTestId("history-row");
    expect(within(row).getByText(en["scope.subject.all"])).toBeTruthy();
    expect(within(row).getByText(en["history.untitled"])).toBeTruthy();
  });

  it("the date uses Latin digits in both languages, in the UI language", async () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "true");
    setUiLanguage("mr");
    mountChat({ conversations: [conversation(uid(1), { last_message_at: "2026-11-29T13:16:14Z" })] });
    await openHistory(mr["history.open"]);
    const row = await screen.findByTestId("history-row");
    const text = row.textContent ?? "";
    expect(text).toMatch(/2026/);
    expect(text).toMatch(/29/);
    expect(text).not.toMatch(/[०-९]/);
    expect(text).toMatch(/[ऀ-ॿ]/);
    expect(within(await screen.findByTestId("history-panel")).getByRole("heading", { name: mr["history.title"] })).toBeTruthy();
  });
});

describe("paging and the caps", () => {
  it("'Show older chats' loads the next page with the cursor the server gave, and appends it", async () => {
    const { api } = mountChat({ conversations: manyConversations(25) });
    await openHistory();
    await waitFor(() => expect(rows().length).toBe(HISTORY_PAGE_SIZE));
    await userEvent.click(screen.getByRole("button", { name: en["history.more"] }));
    await waitFor(() => expect(rows().length).toBe(25));
    expect(api.calls.list[1]).toEqual({ cursor: String(HISTORY_PAGE_SIZE), limit: HISTORY_PAGE_SIZE });
    expect(screen.queryByRole("button", { name: en["history.more"] })).toBeNull();
    expect(screen.queryByText(fillSlots(en["history.capped"], { n: HISTORY_MAX_ROWS }))).toBeNull();
  });

  it("stops at the overall cap, says so, and asks the server for no more", async () => {
    const { api } = mountChat({ conversations: manyConversations(HISTORY_MAX_ROWS + 40) });
    await openHistory();
    for (let page = 1; page < HISTORY_MAX_ROWS / HISTORY_PAGE_SIZE; page++) {
      await waitFor(() => expect(rows().length).toBe(page * HISTORY_PAGE_SIZE));
      await userEvent.click(await screen.findByRole("button", { name: en["history.more"] }));
    }
    await waitFor(() => expect(rows().length).toBe(HISTORY_MAX_ROWS));
    expect(screen.queryByRole("button", { name: en["history.more"] })).toBeNull();
    expect(screen.getByText(fillSlots(en["history.capped"], { n: HISTORY_MAX_ROWS }))).toBeTruthy();
    expect(api.calls.list.length).toBe(HISTORY_MAX_ROWS / HISTORY_PAGE_SIZE);
  });
});

describe("the states", () => {
  it("a skeleton shows while it loads", async () => {
    const api = makeFakeRestApi();
    api.on.list = () => new Promise(() => undefined);
    mountChat({ api });
    const panel = await openHistory();
    expect(panel.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(within(panel).getByText(en["state.loading"])).toBeTruthy();
  });

  it("an empty list says so and offers a new chat", async () => {
    mountChat({ conversations: [] });
    const panel = await openHistory();
    expect(await within(panel).findByText(en["history.empty"])).toBeTruthy();
    expect(within(panel).getByRole("link", { name: en["chat.new"] })).toBeTruthy();
  });

  it("an error shows the mapped text and Try again asks again; the server's words and request never appear", async () => {
    const api = makeFakeRestApi({ conversations: manyConversations(2) });
    let fail = true;
    api.on.list = async (params) => {
      if (fail) throw axiosError(500, "internal_error");
      return { items: manyConversations(2), next_cursor: null, ...(params ? {} : {}) };
    };
    mountChat({ api });
    const panel = await openHistory();
    expect(await within(panel).findByText(CHAT_ERROR_TEXTS.internal_error.en)).toBeTruthy();
    expect(document.documentElement.outerHTML).not.toContain(SENTINEL);
    fail = false;
    await userEvent.click(within(panel).getByRole("button", { name: en["error.retry"] }));
    await waitFor(() => expect(rows().length).toBe(2));
    expect(screen.queryByText(CHAT_ERROR_TEXTS.internal_error.en)).toBeNull();
  });

  it("offline while loading shows the network text with Try again", async () => {
    const api = makeFakeRestApi();
    api.on.list = async () => {
      throw { isAxiosError: true, name: "AxiosError", message: SENTINEL, config: { data: SENTINEL } };
    };
    mountChat({ api });
    const panel = await openHistory();
    expect(await within(panel).findByText(CHAT_ERROR_TEXTS.network_error.en)).toBeTruthy();
    expect(within(panel).getByRole("button", { name: en["error.retry"] })).toBeTruthy();
    expect(document.documentElement.outerHTML).not.toContain(SENTINEL);
  });

  it("a back control closes the history view and returns to the chat area", async () => {
    mountChat({ conversations: manyConversations(1) });
    const panel = await openHistory();
    await userEvent.click(within(panel).getByRole("button", { name: en["history.back"] }));
    expect(screen.queryByTestId("history-panel")).toBeNull();
    expect(screen.getByLabelText(en["aria.composer"])).toBeTruthy();
  });

  it("on a narrow screen the history view replaces the chat area, and on a wide one it sits beside it", async () => {
    mountChat({ conversations: manyConversations(1) });
    await openHistory();
    const area = screen.getByTestId("chat-area");
    expect(area.className).toMatch(/\bhidden\b/);
    // Step 6b-13 (changed): the side-by-side layout starts at lg (1024 px), not md (768 px): the page now has the portal sidebar, the
    // history column and a conversation column of about 48rem, which need the wider screen.
    expect(area.className).toMatch(/lg:flex/);
    expect(screen.getByTestId("history-panel").className).toMatch(/w-full/);
    expect(screen.getByTestId("history-panel").className).toMatch(/lg:w-/);
    expect(screen.getByTestId("history-panel").className).not.toMatch(/\bfixed\b|\babsolute\b/);
  });
});

describe("privacy and the cache", () => {
  it("every query key of the chat carries the user id", async () => {
    const { client } = mountChat({ userId: "user-77", conversations: manyConversations(2) });
    await openHistory();
    await waitFor(() => expect(rows().length).toBe(2));
    const keys = client.getQueryCache().getAll().map((q) => q.queryKey);
    expect(keys.length).toBeGreaterThan(1);
    for (const key of keys) expect(key.slice(0, 2), JSON.stringify(key)).toEqual(["chat", "user-77"]);
  });

  it("a second user on the same cache sees no history of the first", async () => {
    const first = mountChat({ userId: "user-1", conversations: [conversation(uid(1), { title: "first user's private chat" })] });
    await openHistory();
    expect(await screen.findByText("first user's private chat")).toBeTruthy();
    const client = first.client;
    first.unmount();
    cleanup();
    // Logout clears the whole cache (AuthContext); even without it the key differs, so nothing is shared.
    const second = mountChat({ userId: "user-2", client, conversations: [conversation(uid(9), { title: "second user's chat" })] });
    await openHistory();
    expect(await screen.findByText("second user's chat")).toBeTruthy();
    expect(screen.queryByText("first user's private chat")).toBeNull();
    expect(second.api.calls.list.length).toBe(1);
    client.clear();
    expect(client.getQueryCache().getAll().length).toBe(0);
  });

  it("the list and its titles are never written to browser storage", async () => {
    mountChat({ conversations: [conversation(uid(1), { title: "never stored title" })] });
    await openHistory();
    await screen.findByText("never stored title");
    const dump = JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    expect(dump).not.toContain("never stored title");
    expect(window.sessionStorage.length).toBe(0);
  });
});

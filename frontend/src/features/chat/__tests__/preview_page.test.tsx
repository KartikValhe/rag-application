// Step 6b-12a: the teacher and admin preview of the chat page, and the title of an opened chat. Vitest and jsdom; fake REST api.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { resetLanguageStore, setUiLanguage } from "../i18n/languageStore";
import { CLASSES, CONSOLE_METHODS, LocationLog, allAttributeValues, axiosLikeError } from "./pageHarness";
import { mountChat } from "./historyRig";
import { DEVANAGARI_TITLE, HOSTILE_CHAT_TITLE, HOSTILE_PIECES, LONG_TITLE, SENTINEL, answer, conversation, messagePage, question, uid } from "./historyFixtures";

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
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const TEACHER = ["teacher"];
const ADMIN = ["tenant_admin"];
const badge = () => screen.queryByTestId("preview-badge");
const openHistory = async () => {
  await userEvent.click(await screen.findByRole("button", { name: en["history.open"] }));
  return screen.findByTestId("history-panel");
};

// 6b-14: the preview page, like the student page, has no language control; the choice is made on the Settings page.
describe("no language control on the preview page", () => {
  it.each([["teacher", TEACHER], ["tenant admin", ADMIN]])("a %s sees no language group, radio or language button", async (_name, roles) => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "true");
    mountChat({ roles, preview: true });
    await screen.findByTestId("preview-badge");
    expect(screen.queryByRole("group", { name: "Language" })).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: "मराठी" })).toBeNull();
    expect(screen.queryByRole("button", { name: "English" })).toBeNull();
  });
});

describe("the Preview badge", () => {
  it.each([["teacher", TEACHER], ["tenant admin", ADMIN]])("a %s sees a Preview badge and the line about limits in the page header", async (_name, roles) => {
    mountChat({ roles, preview: true });
    const found = await screen.findByTestId("preview-badge");
    expect(within(found).getByText(en["preview.badge"])).toBeTruthy();
    expect(found.textContent).toContain(en["preview.note"]);
    expect(within(screen.getByTestId("chat-header")).getByTestId("preview-badge")).toBe(found);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(en["preview.title"]);
  });

  it("a student on the chat page sees no badge and keeps the study assistant title", async () => {
    mountChat({ roles: ["student"] });
    expect(await screen.findByRole("heading", { level: 1, name: en["chat.title"] })).toBeTruthy();
    expect(badge()).toBeNull();
    expect(document.body.textContent).not.toContain(en["preview.note"]);
  });

  it("the badge cannot be dismissed: it has no button, no link and no close control, and it stays after the history opens and closes", async () => {
    mountChat({ roles: TEACHER, preview: true, conversations: [conversation(uid(1), { title: "a chat" })] });
    const found = await screen.findByTestId("preview-badge");
    expect(found.querySelectorAll("button, a, [role=button], input").length).toBe(0);
    await openHistory();
    expect(badge()).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: en["history.open"] }));
    expect(badge()).not.toBeNull();
  });

  it("the badge and its line exist in Marathi too (when the Marathi flag is on)", async () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "true");
    setUiLanguage("mr");
    mountChat({ roles: TEACHER, preview: true });
    const found = await screen.findByTestId("preview-badge");
    expect(found.textContent).toContain(mr["preview.badge"]);
    expect(found.textContent).toContain(mr["preview.note"]);
    expect(mr["preview.badge"]).not.toBe(en["preview.badge"]);
    expect(mr["preview.note"]).not.toBe(en["preview.note"]);
  });

  it("the line says only what the contract says: the same per-user limits, student-like questions", () => {
    expect(en["preview.note"].toLowerCase()).toContain("student");
    expect(en["preview.note"].toLowerCase()).toContain("limit");
    expect(en["preview.note"].toLowerCase()).not.toContain("unlimited");
    expect(en["preview.note"].toLowerCase()).not.toContain("not count");
  });
});

describe("the scope picker and the empty state", () => {
  it.each([["teacher", TEACHER], ["tenant admin", ADMIN]])("the picker of a %s offers the classes of that role's own list", async (_name, roles) => {
    mountChat({ roles, preview: true });
    const classSelect = (await screen.findAllByRole("combobox"))[0] as HTMLSelectElement;
    const options = Array.from(classSelect.options).map((o) => o.textContent);
    for (const c of CLASSES) expect(options).toContain(c.name);
  });

  it("with no classes the page shows the empty state, a way back to the role's own start page, and still the badge", async () => {
    mountChat({ roles: TEACHER, preview: true, classes: [] });
    expect(await screen.findByText(en["preview.noClasses.title"])).toBeTruthy();
    expect(screen.queryByText(en["chat.noClasses.title"])).toBeNull();
    expect(badge()).not.toBeNull();
    const back = screen.getByRole("link", { name: en["preview.otherPage"] });
    expect(back.getAttribute("href")).toBe("/teacher/dashboard");
    expect(screen.queryByRole("link", { name: en["chat.otherPage"] })).toBeNull();
  });

  it("a tenant admin's way back goes to the admin start page", async () => {
    mountChat({ roles: ADMIN, preview: true, classes: [] });
    const back = await screen.findByRole("link", { name: en["preview.otherPage"] });
    expect(back.getAttribute("href")).toBe("/admin");
  });

  it("a student's empty state still points to the student workspace", async () => {
    mountChat({ roles: ["student"], classes: [] });
    const back = await screen.findByRole("link", { name: en["chat.otherPage"] });
    expect(back.getAttribute("href")).toBe("/student/dashboard");
  });

  it("an error of the class list shows the mapped text, never the server's text, in the preview", async () => {
    mountChat({ roles: TEACHER, preview: true, classes: axiosLikeError(500, "internal_error", SENTINEL) });
    await waitFor(() => expect(screen.getByRole("button", { name: en["error.retry"] })).toBeTruthy());
    expect(document.body.textContent).not.toContain(SENTINEL);
    expect(allAttributeValues().join(" ")).not.toContain(SENTINEL);
  });
});

describe("history in the preview", () => {
  it("rows, New chat and the page itself link inside the preview, never to the student chat", async () => {
    mountChat({ roles: TEACHER, preview: true, conversations: [conversation(uid(1), { title: "my preview chat" })] });
    const panel = await openHistory();
    const row = await within(panel).findByRole("link", { name: /my preview chat/ });
    expect(row.getAttribute("href")).toBe(`/preview/chat/${uid(1)}`);
    expect(within(panel).getByRole("link", { name: en["chat.new"] }).getAttribute("href")).toBe("/preview/chat");
    expect(screen.getAllByRole("link", { name: en["chat.new"] }).every((a) => a.getAttribute("href") === "/preview/chat")).toBe(true);
    for (const a of Array.from(document.querySelectorAll("a"))) expect(a.getAttribute("href")).not.toMatch(/^\/chat(\/|$)/);
  });

  it("the student's links are unchanged: /chat and /chat/:id", async () => {
    mountChat({ roles: ["student"], conversations: [conversation(uid(1), { title: "student chat" })] });
    const panel = await openHistory();
    const row = await within(panel).findByRole("link", { name: /student chat/ });
    expect(row.getAttribute("href")).toBe(`/chat/${uid(1)}`);
    expect(within(panel).getByRole("link", { name: en["chat.new"] }).getAttribute("href")).toBe("/chat");
  });

  it("every query key carries the user id, for a teacher too", async () => {
    const { client } = mountChat({ roles: TEACHER, preview: true, userId: "teacher-77", conversations: [conversation(uid(1))] });
    await openHistory();
    await screen.findByTestId("history-row");
    const keys = client.getQueryCache().getAll().map((q) => q.queryKey);
    expect(keys.length).toBeGreaterThan(1);
    for (const key of keys) expect(key.slice(0, 2), JSON.stringify(key)).toEqual(["chat", "teacher-77"]);
  });

  it("a second user on the same cache sees nothing of the first user's preview chats", async () => {
    const first = mountChat({ roles: TEACHER, preview: true, userId: "teacher-1", conversations: [conversation(uid(1), { title: "first teacher's private chat" })] });
    await openHistory();
    expect(await screen.findByText("first teacher's private chat")).toBeTruthy();
    const client = first.client;
    first.unmount();
    cleanup();
    mountChat({ roles: ADMIN, preview: true, userId: "admin-2", client, conversations: [conversation(uid(9), { title: "admin's own chat" })] });
    await openHistory();
    expect(await screen.findByText("admin's own chat")).toBeTruthy();
    expect(screen.queryByText("first teacher's private chat")).toBeNull();
    client.clear();
    expect(client.getQueryCache().getAll().length).toBe(0);
  });

  it("deleting the open chat goes to a new preview chat, and the server was asked once", async () => {
    const { api } = mountChat({
      roles: TEACHER,
      preview: true,
      route: `/preview/chat/${uid(1)}`,
      conversations: [conversation(uid(1), { title: "to delete" })],
      messages: { [uid(1)]: messagePage([question(uid(11)), answer(uid(12))]) },
    });
    // Step 6b-13 (changed): Delete chat is the item of the more menu in the top bar, not a button of the page.
    await userEvent.click(await screen.findByRole("button", { name: en["menu.more"] }));
    await userEvent.click(await screen.findByRole("menuitem", { name: en["delete.action"] }));
    await userEvent.click(await screen.findByRole("button", { name: en["delete.confirm.yes"] }));
    await waitFor(() => expect(api.calls.del).toEqual([uid(1)]));
    await waitFor(() => expect(LocationLog.paths[LocationLog.paths.length - 1]).toBe("/preview/chat"));
  });
});

describe("the title of an opened chat (B159)", () => {
  const openWith = (title: string | null) =>
    mountChat({
      roles: ["student"],
      route: `/chat/${uid(1)}`,
      conversations: [conversation(uid(1), { title })],
      messages: { [uid(1)]: messagePage([question(uid(11), "q"), answer(uid(12))]) },
    });

  it("shows the stored title in the page header as ONE plain text node, clamped", async () => {
    openWith("Photosynthesis basics");
    const el = await screen.findByTestId("chat-open-title");
    expect(within(screen.getByTestId("chat-header")).getByTestId("chat-open-title")).toBe(el);
    expect(el.textContent).toBe("Photosynthesis basics");
    expect(el.childNodes.length).toBe(1);
    expect(el.childNodes[0].nodeType).toBe(Node.TEXT_NODE);
    expect(el.className).toMatch(/line-clamp-\d/);
    expect(el.className).toContain("overflow-wrap:anywhere");
  });

  it("a hostile title is text only: no element, no attribute, no tooltip, no address, no document title", async () => {
    const before = document.title;
    openWith(HOSTILE_CHAT_TITLE);
    const el = await screen.findByTestId("chat-open-title");
    expect(el.textContent).toBe(HOSTILE_CHAT_TITLE);
    expect(el.children.length).toBe(0);
    expect(el.childNodes.length).toBe(1);
    expect(document.querySelector("img, script, math, iframe")).toBeNull();
    expect(document.querySelector("[onerror]")).toBeNull();
    for (const piece of HOSTILE_PIECES) {
      for (const value of allAttributeValues()) expect(value.includes(piece), `${piece} in an attribute or the document title`).toBe(false);
    }
    expect(document.title).toBe(before);
    expect(LocationLog.paths.join(" ")).not.toContain("evil");
  });

  it.each([["Devanagari", DEVANAGARI_TITLE], ["a very long word", LONG_TITLE]])("%s title: still one text node, clamped, in no attribute", async (_n, title) => {
    openWith(title);
    const el = await screen.findByTestId("chat-open-title");
    expect(el.textContent).toBe(title);
    expect(el.className).toMatch(/line-clamp-\d/);
    for (const value of allAttributeValues()) expect(value.includes(title)).toBe(false);
  });

  it("the title is plain text: markup in it is not drawn, and no answer element holds it", async () => {
    openWith("**bold** [x](javascript:alert(1)) $$x$$");
    const el = await screen.findByTestId("chat-open-title");
    expect(el.querySelector("strong, a, math, em, code")).toBeNull();
    expect(el.closest("[data-answer]")).toBeNull();
  });

  it("a chat with no title shows no title line, and a new chat shows none", async () => {
    openWith(null);
    await screen.findByTestId("chat-area");
    await screen.findByTestId("chat-header");
    await waitFor(() => expect(screen.queryByTestId("chat-notfound")).toBeNull());
    expect(screen.queryByTestId("chat-open-title")).toBeNull();
    cleanup();
    mountChat({ roles: ["student"] });
    await screen.findByTestId("chat-header");
    expect(screen.queryByTestId("chat-open-title")).toBeNull();
  });

  it("works in the preview as well", async () => {
    mountChat({
      roles: ADMIN,
      preview: true,
      route: `/preview/chat/${uid(1)}`,
      conversations: [conversation(uid(1), { title: HOSTILE_CHAT_TITLE })],
      messages: { [uid(1)]: messagePage([question(uid(11), "q"), answer(uid(12))]) },
    });
    const el = await screen.findByTestId("chat-open-title");
    expect(el.textContent).toBe(HOSTILE_CHAT_TITLE);
    expect(badge()).not.toBeNull();
  });
});

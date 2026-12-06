// Step 6b-15, bug 1: "You are not in a class yet" must appear ONLY for a successful, truly empty class list. A student who is in
// classes must never read it: not while the list is loading, not after a failed request, and not from a stale cached empty list
// that is still being refreshed. Every state of the class query is told apart: loading, failed (with Try again), empty, data.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderChatPage, newClient, axiosLikeError, CLASSES, CONSOLE_METHODS } from "./pageHarness";
import { en } from "../i18n/en";
import { resetLanguageStore } from "../i18n/languageStore";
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
  vi.restoreAllMocks();
  resetLanguageStore();
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const NOT_IN_CLASS = en["chat.noClasses.title"];
const PREVIEW_NO_CLASS = en["preview.noClasses.title"];

describe("loading: the empty text is not shown", () => {
  it("while the first request is running", async () => {
    const { container } = renderChatPage({ classes: "pending" });
    await screen.findByRole("heading", { level: 1, name: en["chat.title"] });
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(screen.getByText(en["state.loading"])).toBeTruthy();
    expect(screen.queryByText(NOT_IN_CLASS)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("while a stale cached EMPTY list is being refreshed (the student was enrolled meanwhile)", async () => {
    const client = newClient();
    client.setQueryData(chatKeys.scopeClasses("user-1"), []); // an earlier visit saw no class
    let release: (value: unknown) => void = () => undefined;
    const slow = new Promise((resolve) => {
      release = resolve;
    });
    renderChatPage({ client, classes: () => slow });
    await screen.findByRole("heading", { level: 1, name: en["chat.title"] });
    // The refresh is still running: the cached empty list must not be read as "you are in no class".
    expect(screen.queryByText(NOT_IN_CLASS)).toBeNull();
    expect(screen.getByText(en["state.loading"])).toBeTruthy();
    await act(async () => {
      release(CLASSES);
      await slow;
    });
    expect(await screen.findByLabelText(en["scope.class.label"])).toBeTruthy();
    expect(screen.queryByText(NOT_IN_CLASS)).toBeNull();
  });

  it("a stale cached empty list that is refreshed and is still empty ends on the empty text", async () => {
    const client = newClient();
    client.setQueryData(chatKeys.scopeClasses("user-1"), []);
    renderChatPage({ client, classes: async () => [] });
    expect(await screen.findByText(NOT_IN_CLASS)).toBeTruthy();
  });

  it("a stale cached list WITH classes keeps showing the classes while it refreshes (no flash of loading)", async () => {
    const client = newClient();
    client.setQueryData(chatKeys.scopeClasses("user-1"), CLASSES);
    renderChatPage({ client, classes: () => new Promise(() => undefined) });
    expect(await screen.findByLabelText(en["scope.class.label"])).toBeTruthy();
    expect(screen.queryByText(NOT_IN_CLASS)).toBeNull();
  });
});

describe("failed: a neutral message and Try again, never the empty text", () => {
  const failures: Array<[string, unknown]> = [
    ["a server error (500)", axiosLikeError(500, "internal_error", "SENTINEL-500")],
    ["a refusal (403)", axiosLikeError(403, "permission_denied", "SENTINEL-403")],
    ["a network error", new Error("Network Error")],
    ["an answer of the wrong shape", [{ id: 5 }]],
  ];
  for (const [name, failure] of failures) {
    it(`${name}`, async () => {
      const fail = failure && typeof failure === "object" && "__reject" in (failure as object) ? failure : null;
      if (Array.isArray(failure)) renderChatPage({ classes: failure });
      else renderChatPage({ classes: fail ?? failure });
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(screen.queryByText(NOT_IN_CLASS)).toBeNull();
      expect(screen.getByRole("button", { name: en["error.retry"] })).toBeTruthy();
      expect(screen.queryByLabelText(en["aria.composer"])).toBeNull();
      expect(document.body.textContent).not.toContain("SENTINEL");
    });
  }

  it("Try again asks again; a good answer shows the picker and the empty text never appears on the way", async () => {
    let calls = 0;
    renderChatPage({
      classes: async () => {
        calls += 1;
        if (calls === 1) throw axiosLikeError(500, "internal_error", "SENTINEL").__reject;
        return CLASSES;
      },
    });
    const retry = await screen.findByRole("button", { name: en["error.retry"] });
    const seen: boolean[] = [];
    const observer = new MutationObserver(() => seen.push(screen.queryByText(NOT_IN_CLASS) !== null));
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    await userEvent.click(retry);
    expect(await screen.findByLabelText(en["scope.class.label"])).toBeTruthy();
    observer.disconnect();
    expect(calls).toBe(2);
    expect(seen.some(Boolean)).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Try again that fails again keeps the failed state, with the button still there", async () => {
    renderChatPage({
      classes: async () => {
        throw axiosLikeError(500, "internal_error", "SENTINEL").__reject;
      },
    });
    await userEvent.click(await screen.findByRole("button", { name: en["error.retry"] }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByRole("button", { name: en["error.retry"] })).toBeTruthy();
    expect(screen.queryByText(NOT_IN_CLASS)).toBeNull();
  });

  it("Try again that finds an empty list ends on the calm empty text", async () => {
    let calls = 0;
    renderChatPage({
      classes: async () => {
        calls += 1;
        if (calls === 1) throw new Error("Network Error");
        return [];
      },
    });
    await userEvent.click(await screen.findByRole("button", { name: en["error.retry"] }));
    expect(await screen.findByText(NOT_IN_CLASS)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("empty: only a successful, truly empty list shows the text, calmly", () => {
  it("shows the heading, the explanation and a link on", async () => {
    renderChatPage({ classes: [] });
    expect(await screen.findByText(NOT_IN_CLASS)).toBeTruthy();
    expect(screen.getByText(en["chat.noClasses.body"])).toBeTruthy();
    expect(screen.getByRole("link", { name: en["chat.otherPage"] })).toBeTruthy();
  });

  it("is not styled as an error and is not an alert", async () => {
    renderChatPage({ classes: [] });
    const heading = await screen.findByText(NOT_IN_CLASS);
    expect(screen.queryByRole("alert")).toBeNull();
    // the block that holds the text (the sidebar has a red log-out hover of its own, which is not part of this state)
    const block = heading.closest("div.border-dashed");
    expect(block).toBeTruthy();
    expect(block?.parentElement?.innerHTML).not.toMatch(/danger/);
  });

  it("the preview of a teacher without classes shows its own calm text, only for a successful empty list", async () => {
    renderChatPage({ roles: ["teacher"], route: "/preview/chat", classes: [] });
    expect(await screen.findByText(PREVIEW_NO_CLASS)).toBeTruthy();
    expect(screen.queryByText(NOT_IN_CLASS)).toBeNull();
  });

  it("the preview shows neither empty text while loading or after a failure", async () => {
    renderChatPage({ roles: ["teacher"], route: "/preview/chat", classes: "pending" });
    await screen.findByText(en["state.loading"]);
    expect(screen.queryByText(PREVIEW_NO_CLASS)).toBeNull();
    cleanup();
    renderChatPage({ roles: ["teacher"], route: "/preview/chat", classes: new Error("Network Error") });
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(PREVIEW_NO_CLASS)).toBeNull();
  });
});

describe("data: the classes are shown and the empty text is absent", () => {
  it("shows the picker", async () => {
    renderChatPage({ classes: CLASSES });
    expect(await screen.findByLabelText(en["scope.class.label"])).toBeTruthy();
    expect(screen.queryByText(NOT_IN_CLASS)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a class with no subject is still a class: the student is not told they are in no class", async () => {
    renderChatPage({ classes: [{ id: CLASSES[0].id, name: "BCA", kind: "standard", subjects: [] }] });
    expect(await screen.findByLabelText(en["scope.class.label"])).toBeTruthy();
    expect(screen.queryByText(NOT_IN_CLASS)).toBeNull();
  });
});

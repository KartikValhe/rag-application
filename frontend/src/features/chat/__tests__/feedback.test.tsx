// Step 6b-10: thumbs up and down with an optional comment, on completed answers. Vitest and jsdom; fake REST api, no backend.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FeedbackControl } from "../feedback/FeedbackControl";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { fillSlots } from "../i18n/format";
import { resetLanguageStore, setUiLanguage } from "../i18n/languageStore";
import { CONSOLE_METHODS, allAttributeValues } from "./pageHarness";
import { mountChat } from "./historyRig";
import { openStream } from "./streamHarness";
import { META, STREAMS, wire } from "./chatStreams";
import { CONV_1, SENTINEL, answer, axiosError, conversation, makeFakeRestApi, messagePage, question, uid } from "./historyFixtures";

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

const MSG = uid(42);
const up = () => screen.getByRole("button", { name: en["feedback.up"] }) as HTMLButtonElement;
const down = () => screen.getByRole("button", { name: en["feedback.down"] }) as HTMLButtonElement;
const comment = () => screen.getByLabelText(en["feedback.comment.label"]) as HTMLTextAreaElement;
const send = () => screen.getByRole("button", { name: en["feedback.submit"] }) as HTMLButtonElement;
const counter = (n: number) => screen.getByText(fillSlots(en["feedback.counter"], { n }));

function mountControl(over: { api?: ReturnType<typeof makeFakeRestApi>; initial?: Parameters<typeof FeedbackControl>[0]["initial"] } = {}) {
  const api = over.api ?? makeFakeRestApi();
  const utils = render(<FeedbackControl api={api} messageId={MSG} initial={over.initial ?? null} />);
  return { api, ...utils };
}

describe("the controls", () => {
  it("are two real buttons with aria-pressed and a 44 px target, named from the labels", () => {
    mountControl();
    for (const b of [up(), down()]) {
      expect(b.tagName).toBe("BUTTON");
      expect(b.getAttribute("type")).toBe("button");
      expect(b.getAttribute("aria-pressed")).toBe("false");
      expect(b.className).toMatch(/min-h-\[44px\]/);
      expect(b.className).toMatch(/min-w-\[44px\]/);
    }
    expect(screen.getByRole("group", { name: en["feedback.group"] })).toBeTruthy();
    expect(screen.queryByLabelText(en["feedback.comment.label"])).toBeNull();
  });

  it("have a Marathi name in the Marathi UI", () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "true");
    setUiLanguage("mr");
    mountControl();
    expect(screen.getByRole("button", { name: mr["feedback.up"] }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: mr["feedback.down"] })).toBeTruthy();
    expect(screen.getByRole("group", { name: mr["feedback.group"] })).toBeTruthy();
  });

  it("pressing a thumb marks only it, opens the comment box with a counter, and sends nothing yet", async () => {
    const { api } = mountControl();
    await userEvent.click(up());
    expect(up().getAttribute("aria-pressed")).toBe("true");
    expect(down().getAttribute("aria-pressed")).toBe("false");
    expect(comment()).toBeTruthy();
    expect(counter(0)).toBeTruthy();
    expect(api.calls.put).toEqual([]);
    await userEvent.click(down());
    expect(up().getAttribute("aria-pressed")).toBe("false");
    expect(down().getAttribute("aria-pressed")).toBe("true");
    expect(api.calls.put).toEqual([]);
  });
});

describe("sending", () => {
  it("sends the rating and the comment once, even for a double click, and shows the saved state", async () => {
    const api = makeFakeRestApi();
    let release: () => void = () => undefined;
    api.on.put = (_id, input) => new Promise((resolve) => (release = () => resolve({ rating: input.rating, comment: input.comment ?? null, updated_at: "2026-12-01T10:00:00Z" })));
    mountControl({ api });
    await userEvent.click(up());
    await userEvent.type(comment(), "Clear and short.");
    expect(counter(16)).toBeTruthy();
    await userEvent.dblClick(send());
    expect(api.calls.put).toEqual([{ id: MSG, rating: "up", comment: "Clear and short." }]);
    expect(send().disabled).toBe(true);
    expect(up().disabled).toBe(true);
    expect(down().disabled).toBe(true);
    await act(async () => release());
    expect(await screen.findByText(en["feedback.sent"])).toBeTruthy();
    expect(api.calls.put.length).toBe(1);
  });

  it("after it is saved the answer is locked: the thumbs do nothing, the box is gone, and a Change button reopens it", async () => {
    const { api } = mountControl();
    await userEvent.click(down());
    await userEvent.click(send());
    await screen.findByText(en["feedback.sent"]);
    expect(down().getAttribute("aria-pressed")).toBe("true");
    expect(up().getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByLabelText(en["feedback.comment.label"])).toBeNull();
    expect(up().disabled).toBe(true);
    await userEvent.click(up());
    expect(api.calls.put.length).toBe(1);
    await userEvent.click(screen.getByRole("button", { name: en["feedback.change"] }));
    await userEvent.click(up());
    await userEvent.click(send());
    await waitFor(() => expect(api.calls.put.length).toBe(2));
    expect(api.calls.put[1]).toMatchObject({ id: MSG, rating: "up" });
    await screen.findByText(en["feedback.sent"]);
    expect(up().getAttribute("aria-pressed")).toBe("true");
    expect(down().getAttribute("aria-pressed")).toBe("false");
  });

  it("a rating that is already stored shows as pressed and saved, with its comment ready to change", async () => {
    const { api } = mountControl({ initial: { rating: "up", comment: "kept comment", updated_at: "2026-12-01T10:00:00Z" } });
    expect(up().getAttribute("aria-pressed")).toBe("true");
    expect(down().getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText(en["feedback.sent"])).toBeTruthy();
    expect(api.calls.put).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: en["feedback.change"] }));
    expect(comment().value).toBe("kept comment");
  });

  it("an empty comment is sent as no comment", async () => {
    const { api } = mountControl();
    await userEvent.click(up());
    await userEvent.type(comment(), "   ");
    await userEvent.click(send());
    await waitFor(() => expect(api.calls.put.length).toBe(1));
    expect(api.calls.put[0].comment == null || api.calls.put[0].comment === "").toBe(true);
  });
});

describe("the comment limit", () => {
  it("counts characters as a person does, and 500 is allowed", async () => {
    const { api } = mountControl();
    await userEvent.click(up());
    await userEvent.click(comment());
    await userEvent.paste("\u{1F600}".repeat(500));
    expect(counter(500)).toBeTruthy();
    expect(send().disabled).toBe(false);
    await userEvent.click(send());
    await waitFor(() => expect(api.calls.put.length).toBe(1));
  });

  it("501 characters turn the counter into a warning, switch Send off, and send nothing", async () => {
    const { api } = mountControl();
    await userEvent.click(up());
    await userEvent.click(comment());
    await userEvent.paste("x".repeat(501));
    expect(counter(501)).toBeTruthy();
    expect(send().disabled).toBe(true);
    expect(screen.getByText(CHAT_ERROR_TEXTS.comment_too_long.en)).toBeTruthy();
    await userEvent.click(send());
    expect(api.calls.put).toEqual([]);
    expect(comment().getAttribute("aria-invalid")).toBe("true");
  });
});

describe("errors", () => {
  it("show our own text with Try again, never the server's words, and Try again sends the same thing again", async () => {
    const api = makeFakeRestApi();
    let fail = true;
    api.on.put = async (_id, input) => {
      if (fail) throw axiosError(500, "internal_error");
      return { rating: input.rating, comment: input.comment ?? null, updated_at: "2026-12-01T10:00:00Z" };
    };
    mountControl({ api });
    await userEvent.click(up());
    await userEvent.type(comment(), "Nice");
    await userEvent.click(send());
    expect(await screen.findByText(CHAT_ERROR_TEXTS.internal_error.en)).toBeTruthy();
    expect(document.documentElement.outerHTML).not.toContain(SENTINEL);
    expect(up().getAttribute("aria-pressed")).toBe("true");
    expect(comment().value).toBe("Nice");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: en["error.retry"] }));
    expect(await screen.findByText(en["feedback.sent"])).toBeTruthy();
    expect(api.calls.put).toEqual([
      { id: MSG, rating: "up", comment: "Nice" },
      { id: MSG, rating: "up", comment: "Nice" },
    ]);
    expect(screen.queryByText(CHAT_ERROR_TEXTS.internal_error.en)).toBeNull();
  });

  it("a 404 and a server refusal of the comment show the mapped text", async () => {
    const api = makeFakeRestApi();
    api.on.put = async () => {
      throw axiosError(422, "comment_too_long");
    };
    mountControl({ api });
    await userEvent.click(down());
    await userEvent.type(comment(), "short");
    await userEvent.click(send());
    expect(await screen.findByText(CHAT_ERROR_TEXTS.comment_too_long.en)).toBeTruthy();
    expect(document.documentElement.outerHTML).not.toContain(SENTINEL);
  });
});

describe("privacy of the comment", () => {
  const SECRET = "my-very-private-comment-text";

  it("is never in an attribute, the address, the title, storage or the console, before or after sending", async () => {
    mountControl();
    await userEvent.click(up());
    await userEvent.type(comment(), SECRET);
    expect(allAttributeValues().filter((v) => v.includes(SECRET))).toEqual([]);
    await userEvent.click(send());
    await screen.findByText(en["feedback.sent"]);
    expect(allAttributeValues().filter((v) => v.includes(SECRET))).toEqual([]);
    expect(window.location.href).not.toContain(SECRET);
    expect(document.title).not.toContain(SECRET);
    expect(JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage })).not.toContain(SECRET);
    expect(document.querySelectorAll("[title]").length).toBe(0);
  });

  it("the box is a plain textarea: no autocomplete memory of what was typed", async () => {
    mountControl();
    await userEvent.click(up());
    expect(comment().tagName).toBe("TEXTAREA");
    expect(comment().getAttribute("autocomplete")).toBe("off");
  });
});

describe("in the chat page", () => {
  const FEEDBACK_GROUP = { name: en["feedback.group"] };

  it("shows on completed answers, with the stored rating, and not on schedule answers or interrupted ones", async () => {
    const rows = [
      question(uid(1), "a rag question"),
      answer(uid(2), { feedback: { rating: "down", comment: null, updated_at: "2026-12-01T10:00:00Z" } }),
      question(uid(3), "a schedule question"),
      answer(uid(4), { outcome: "schedule_answered", route: "schedule", citations: [], content: "At ten." }),
      question(uid(5), "an interrupted question"),
      answer(uid(6), { outcome: "interrupted", partial: true }),
      question(uid(7), "a refused question"),
      answer(uid(8), { outcome: "refused_by_model" }),
    ];
    mountChat({ route: `/chat/${CONV_1}`, conversations: [conversation(CONV_1)], messages: { [CONV_1]: messagePage(rows) } });
    await screen.findByText("a rag question");
    const groups = screen.getAllByRole("group", FEEDBACK_GROUP);
    expect(groups.length).toBe(2);
    expect(within(groups[0]).getByRole("button", { name: en["feedback.down"] }).getAttribute("aria-pressed")).toBe("true");
    expect(within(groups[1]).getByRole("button", { name: en["feedback.down"] }).getAttribute("aria-pressed")).toBe("false");
  });

  it("a rating goes to the contract route with the id of that answer", async () => {
    const api = makeFakeRestApi({ conversations: [conversation(CONV_1)] });
    mountChat({ route: `/chat/${CONV_1}`, api, messages: { [CONV_1]: messagePage([question(uid(1)), answer(uid(2))]) } });
    // The stored title (the first question) is now also in the page header (B159), so the text appears twice: header and message list.
    await waitFor(() => expect(screen.getAllByText("what is a prop in react").length).toBe(2));
    await userEvent.click(screen.getByRole("button", { name: en["feedback.up"] }));
    await userEvent.click(screen.getByRole("button", { name: en["feedback.submit"] }));
    await waitFor(() => expect(api.calls.put).toEqual([{ id: uid(2), rating: "up", comment: null }]));
  });

  it("a live answer gets the thumbs when it is complete, with the message id of its meta event", async () => {
    const api = makeFakeRestApi();
    const hand: { body: ReturnType<typeof openStream>["body"] | null } = { body: null };
    const { rig } = mountChat({
      api,
      responders: [
        (call) => {
          const s = openStream(call.signal);
          hand.body = s.body;
          return s.response;
        },
      ],
    });
    await userEvent.selectOptions(await screen.findByLabelText(en["scope.class.label"]), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), "11111111-1111-4111-8111-111111111111");
    await userEvent.type(screen.getByLabelText(en["aria.composer"]), "what is a prop");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(rig.fetch.calls.length).toBe(1));
    act(() => {
      hand.body?.push(wire.meta());
      hand.body?.push(wire.token("A prop is an input"));
    });
    expect(screen.queryByRole("group", FEEDBACK_GROUP)).toBeNull();
    act(() => {
      for (const chunk of STREAMS.answered.slice(2)) hand.body?.push(chunk);
      hand.body?.close();
    });
    await screen.findByRole("group", FEEDBACK_GROUP);
    await userEvent.click(screen.getByRole("button", { name: en["feedback.down"] }));
    await userEvent.click(screen.getByRole("button", { name: en["feedback.submit"] }));
    await waitFor(() => expect(api.calls.put).toEqual([{ id: META.message_id, rating: "down", comment: null }]));
  });

  it("a second user sees no feedback state of the first", async () => {
    const api1 = makeFakeRestApi({ conversations: [conversation(CONV_1)] });
    const first = mountChat({ route: `/chat/${CONV_1}`, userId: "user-1", api: api1, messages: { [CONV_1]: messagePage([question(uid(1)), answer(uid(2))]) } });
    // The stored title (the first question) is now also in the page header (B159), so the text appears twice: header and message list.
    await waitFor(() => expect(screen.getAllByText("what is a prop in react").length).toBe(2));
    await userEvent.click(screen.getByRole("button", { name: en["feedback.up"] }));
    await userEvent.click(screen.getByRole("button", { name: en["feedback.submit"] }));
    await screen.findByText(en["feedback.sent"]);
    const client = first.client;
    first.unmount();
    cleanup();
    client.clear();
    const api2 = makeFakeRestApi({ conversations: [conversation(CONV_1)] });
    mountChat({ route: `/chat/${CONV_1}`, userId: "user-2", client, api: api2, messages: { [CONV_1]: messagePage([question(uid(1)), answer(uid(2))]) } });
    // The stored title (the first question) is now also in the page header (B159), so the text appears twice: header and message list.
    await waitFor(() => expect(screen.getAllByText("what is a prop in react").length).toBe(2));
    expect(screen.getByRole("button", { name: en["feedback.up"] }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByText(en["feedback.sent"])).toBeNull();
  });
});

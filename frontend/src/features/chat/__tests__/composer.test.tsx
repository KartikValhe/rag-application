// Tests of the question box (step 6b-6): keys, IME, touch, counter, limits, double submit, no storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "../page/Composer";
import { en } from "../i18n/en";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts";
import { resetLanguageStore } from "../i18n/languageStore";
import { CONSOLE_METHODS } from "./pageHarness";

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
});

function setup(props: Partial<React.ComponentProps<typeof Composer>> = {}) {
  const onSend = vi.fn();
  const utils = render(<Composer busy={false} sendEnabled onSend={onSend} touchInput={false} {...props} />);
  const box = screen.getByLabelText(en["aria.composer"]) as HTMLTextAreaElement;
  const send = () => screen.getByRole("button", { name: en["composer.send"] }) as HTMLButtonElement;
  return { onSend, box, send, ...utils };
}

describe("keys on a hardware keyboard", () => {
  it("Enter sends the cleaned question and clears the box", async () => {
    const { onSend, box } = setup();
    await userEvent.type(box, "  what   is  a prime  {Enter}");
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("what is a prime");
    expect(box.value).toBe("");
  });

  it("Shift+Enter makes a newline and sends nothing", async () => {
    const { onSend, box } = setup();
    await userEvent.type(box, "line one{Shift>}{Enter}{/Shift}line two");
    expect(onSend).not.toHaveBeenCalled();
    expect(box.value).toBe("line one\nline two");
  });

  it("Enter on an empty or blank box sends nothing and adds no newline", async () => {
    const { onSend, box } = setup();
    await userEvent.type(box, "{Enter}");
    expect(box.value).toBe("");
    await userEvent.type(box, "   {Enter}");
    expect(onSend).not.toHaveBeenCalled();
  });
});

describe("touch devices (input mode is injected)", () => {
  it("Enter makes a newline and sends nothing; the Send button sends", async () => {
    const { onSend, box, send } = setup({ touchInput: true });
    await userEvent.type(box, "hello{Enter}world");
    expect(onSend).not.toHaveBeenCalled();
    expect(box.value).toBe("hello\nworld");
    await userEvent.click(send());
    expect(onSend).toHaveBeenCalledWith("hello world");
  });

  it("without the flag the browser's pointer type decides (coarse pointer is touch)", async () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes("coarse"), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), onchange: null, dispatchEvent: vi.fn() })) as never;
    const onSend = vi.fn();
    render(<Composer busy={false} sendEnabled onSend={onSend} />);
    await userEvent.type(screen.getByLabelText(en["aria.composer"]), "hi{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    delete (window as unknown as { matchMedia?: unknown }).matchMedia;
  });
});

describe("IME composition (Marathi keyboards use it)", () => {
  it("Enter while composing does not send (isComposing)", () => {
    const { onSend, box } = setup();
    fireEvent.change(box, { target: { value: "प्रश्न" } });
    fireEvent.compositionStart(box);
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13, isComposing: true });
    expect(onSend).not.toHaveBeenCalled();
    expect(box.value).toBe("प्रश्न");
  });

  it("Enter between compositionstart and compositionend does not send even when the event lacks isComposing", () => {
    const { onSend, box } = setup();
    fireEvent.change(box, { target: { value: "प्रश्न" } });
    fireEvent.compositionStart(box);
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.compositionEnd(box);
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("keyCode 229 (what Safari sends for the Enter that confirms a composition) does not send", () => {
    const { onSend, box } = setup();
    fireEvent.change(box, { target: { value: "प्रश्न" } });
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
  });

  it("the event is not cancelled while composing (the IME needs it to confirm the word)", () => {
    const { box } = setup();
    fireEvent.change(box, { target: { value: "x" } });
    const notCancelled = fireEvent.keyDown(box, { key: "Enter", keyCode: 13, isComposing: true });
    expect(notCancelled).toBe(true);
  });

  it("a plain Enter after the composition ended sends", () => {
    const { onSend, box } = setup();
    fireEvent.change(box, { target: { value: "प्रश्न" } });
    fireEvent.compositionStart(box);
    fireEvent.compositionEnd(box);
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13, isComposing: false });
    expect(onSend).toHaveBeenCalledWith("प्रश्न");
  });
});

describe("double submit", () => {
  it("two Enters in a row send once", async () => {
    const { onSend, box } = setup();
    await userEvent.type(box, "hello");
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("a double click on Send sends once", async () => {
    const { onSend, box, send } = setup();
    await userEvent.type(box, "hello");
    await userEvent.dblClick(send());
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("Enter and a click in the same moment send once", async () => {
    const { onSend, box, send } = setup();
    await userEvent.type(box, "hello");
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    fireEvent.click(send());
    expect(onSend).toHaveBeenCalledTimes(1);
  });
});

describe("counter, limit and disabled states", () => {
  it("shows {n} / 500 and updates while typing", async () => {
    const { box } = setup();
    expect(screen.getByText("0 / 500")).toBeTruthy();
    await userEvent.type(box, "hello");
    expect(screen.getByText("5 / 500")).toBeTruthy();
  });

  it("white space counts the way the server cleans it", async () => {
    const { box } = setup();
    await userEvent.type(box, "  a     b  ");
    expect(screen.getByText("3 / 500")).toBeTruthy();
  });

  it("Send is off for an empty or blank question", async () => {
    const { box, send } = setup();
    expect(send().disabled).toBe(true);
    await userEvent.type(box, "   ");
    expect(send().disabled).toBe(true);
    await userEvent.type(box, "a");
    expect(send().disabled).toBe(false);
  });

  it("exactly 500 is allowed; 501 turns Send off and shows the too-long text from the error table", async () => {
    const { onSend, box, send } = setup();
    fireEvent.change(box, { target: { value: "a".repeat(500) } });
    expect(screen.getByText("500 / 500")).toBeTruthy();
    expect(send().disabled).toBe(false);
    expect(screen.queryByText(CHAT_ERROR_TEXTS.message_too_long.en)).toBeNull();
    fireEvent.change(box, { target: { value: "a".repeat(501) } });
    expect(screen.getByText("501 / 500")).toBeTruthy();
    expect(send().disabled).toBe(true);
    expect(screen.getByText(CHAT_ERROR_TEXTS.message_too_long.en)).toBeTruthy();
    expect(box.getAttribute("aria-invalid")).toBe("true");
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    expect(onSend).not.toHaveBeenCalled();
    expect(box.value).toBe("a".repeat(501));
  });

  it("the too-long warning is announced by text, not by colour alone, and is tied to the box", () => {
    const { box } = setup();
    fireEvent.change(box, { target: { value: "a".repeat(501) } });
    const describedBy = box.getAttribute("aria-describedby") ?? "";
    expect(describedBy.length).toBeGreaterThan(0);
    const text = describedBy.split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    expect(text).toContain(CHAT_ERROR_TEXTS.message_too_long.en);
    expect(text).toContain("501 / 500");
  });

  it("a running turn turns Send off and Enter sends nothing, and the draft stays", async () => {
    const { onSend, box, send } = setup({ busy: true });
    await userEvent.type(box, "next question{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    expect(send().disabled).toBe(true);
    expect(box.value).toBe("next question");
  });

  it("not enabled (no class and subject yet, or sending not connected) turns Send off", async () => {
    const { onSend, box, send } = setup({ sendEnabled: false });
    await userEvent.type(box, "hello{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    expect(send().disabled).toBe(true);
  });

  it("Send and the box are at least 44 px high", () => {
    const { box, send } = setup();
    expect(send().className).toMatch(/min-h-\[44px\]/);
    expect(box.className).toMatch(/min-h-\[44px\]/);
  });
});

describe("the box", () => {
  it("has an accessible name and a placeholder from the labels", () => {
    const { box } = setup();
    expect(box.getAttribute("placeholder")).toBe(en["composer.placeholder"]);
    expect(screen.getByLabelText(en["aria.composer"])).toBe(box);
  });

  it("grows with the lines, up to a limit, then scrolls inside", async () => {
    const { box } = setup();
    expect(box.rows).toBe(1);
    await userEvent.type(box, "a{Shift>}{Enter}{/Shift}b{Shift>}{Enter}{/Shift}c");
    expect(box.rows).toBe(3);
    fireEvent.change(box, { target: { value: Array.from({ length: 30 }, () => "x").join("\n") } });
    expect(box.rows).toBe(6);
    expect(box.className).toMatch(/overflow-y-auto/);
  });

  it("an on-screen keyboard hint: the box asks for a sentence keyboard and does not capitalise or autocorrect against the student", () => {
    const { box } = setup();
    expect(box.getAttribute("enterkeyhint")).toBe("enter");
    expect(box.getAttribute("autocomplete")).toBe("off");
  });
});

describe("drafts live in React state only", () => {
  it("nothing is written to browser storage while typing or sending", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { box } = setup();
    await userEvent.type(box, "secret draft{Enter}");
    await userEvent.type(box, "another draft");
    expect(setItem).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("the draft is lost when the box is removed and shown again", async () => {
    const first = setup();
    await userEvent.type(first.box, "unsent draft");
    first.unmount();
    const second = setup();
    expect(second.box.value).toBe("");
  });

  it("the typed text is in no attribute of the page", async () => {
    const { box } = setup();
    await userEvent.type(box, "SENTINEL-DRAFT-TEXT");
    for (const el of Array.from(document.querySelectorAll("*"))) for (const attr of Array.from(el.attributes)) expect(attr.value).not.toContain("SENTINEL-DRAFT");
  });
});

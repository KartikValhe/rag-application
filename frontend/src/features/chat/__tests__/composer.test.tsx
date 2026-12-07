// Tests of the question box (step 6b-6): keys, IME, touch, counter, limits, double submit, no storage.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
  // Step 6b-13 (changed): the counter used to show from the first character ("0 / 500", "5 / 500"). It now shows only at 80% of the
  // limit and above, so a short question has no number next to it. Once it shows, it reads and updates as before.
  it("shows {n} / 500 from 80% of the limit (400) and updates while typing; it is not there below that", async () => {
    const { box } = setup();
    expect(screen.queryByText(/\/ 500/)).toBeNull();
    await userEvent.type(box, "hello");
    expect(screen.queryByText(/\/ 500/)).toBeNull();
    fireEvent.change(box, { target: { value: "a".repeat(399) } });
    expect(screen.queryByText(/\/ 500/)).toBeNull();
    fireEvent.change(box, { target: { value: "a".repeat(400) } });
    expect(screen.getByText("400 / 500")).toBeTruthy();
    fireEvent.change(box, { target: { value: "a".repeat(450) } });
    expect(screen.getByText("450 / 500")).toBeTruthy();
    fireEvent.change(box, { target: { value: "a".repeat(300) } });
    expect(screen.queryByText(/\/ 500/)).toBeNull();
  });

  // Step 6b-13 (changed): the number is only on screen from 400, so the white-space check is made around that line: 398 letters plus a
  // lot of white space count as 400 and bring the counter in; the raw length (over 500) does not matter.
  it("white space counts the way the server cleans it", async () => {
    const { box } = setup();
    fireEvent.change(box, { target: { value: `  ${"a".repeat(398)}     b  ` } });
    expect(screen.getByText("400 / 500")).toBeTruthy();
    fireEvent.change(box, { target: { value: `  ${"a".repeat(100)}${" ".repeat(600)}b  ` } });
    expect(screen.queryByText(/\/ 500/)).toBeNull();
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

  // Step 6b-13 (changed): while a turn runs the Send button is no longer on screen (the round Stop button is in its place), so the
  // check is that Send is gone and Enter still sends nothing. The draft stays, as before.
  it("a running turn takes Send away and Enter sends nothing, and the draft stays", async () => {
    const { onSend, box } = setup({ busy: true, onStop: vi.fn() });
    await userEvent.type(box, "next question{Enter}");
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: en["composer.send"] })).toBeNull();
    expect(box.value).toBe("next question");
  });

  // Step 6b-13 (new): without a Stop handler (nothing can be stopped) a running turn keeps a disabled Send, so the box is never left
  // with no button.
  it("a running turn with no Stop handler keeps a disabled Send", async () => {
    const { box, send } = setup({ busy: true });
    await userEvent.type(box, "next{Enter}");
    expect(send().disabled).toBe(true);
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
    expect(send().className).toMatch(/min-w-\[44px\]/);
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

// ---- Step 6b-13: the pill, the round icon buttons, Stop in the place of Send ----

describe("the pill", () => {
  it("is one rounded container that holds the box and the round icon Send button inside it, at the right", () => {
    const { box, send } = setup();
    const pill = screen.getByTestId("composer-pill");
    expect(pill.className).toMatch(/\brounded-(3xl|full|\[)/);
    expect(pill.className).toMatch(/\bborder\b/);
    expect(pill.contains(box)).toBe(true);
    expect(pill.contains(send())).toBe(true);
    expect(box.compareDocumentPosition(send()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The box does not draw a second frame inside the pill.
    expect(box.className).toMatch(/\bborder-0\b|\bborder-transparent\b/);
    expect(box.className).toMatch(/\bbg-transparent\b/);
  });

  it("Send is a round icon button: a text name, a hidden icon, no visible text", () => {
    const { send } = setup();
    expect(send().className).toMatch(/\brounded-full\b/);
    expect(send().textContent?.trim()).toBe("");
    expect(send().querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it("the pill sits in a centred column of about 48rem, pinned at the bottom with the safe-area inset", () => {
    setup();
    const column = screen.getByTestId("composer-column");
    expect(column.className).toMatch(/\bmax-w-3xl\b/);
    expect(column.className).toMatch(/\bmx-auto\b/);
    const form = column.closest("form") as HTMLElement;
    expect(form.className).toMatch(/safe-area-inset-bottom/);
    expect(form.className).toMatch(/\bshrink-0\b/);
    expect(form.className).not.toMatch(/\b(absolute|fixed|sticky)\b/);
  });
});

describe("Stop takes the place of Send", () => {
  it("while a turn runs the same slot holds a round icon Stop button with the Stop name, and Send is gone; it swaps back at the end", () => {
    const onStop = vi.fn();
    const onSend = vi.fn();
    const { rerender } = render(<Composer busy={false} sendEnabled onSend={onSend} onStop={onStop} touchInput={false} />);
    const slot = screen.getByTestId("composer-action");
    const sendButton = screen.getByRole("button", { name: en["composer.send"] });
    expect(sendButton.parentElement).toBe(slot);
    expect(Array.from(slot.children).indexOf(sendButton)).toBe(0);
    rerender(<Composer busy sendEnabled onSend={onSend} onStop={onStop} touchInput={false} />);
    expect(screen.queryByRole("button", { name: en["composer.send"] })).toBeNull();
    const stop = screen.getByRole("button", { name: en["composer.stop"] });
    expect(stop.parentElement).toBe(slot);
    expect(Array.from(slot.children).indexOf(stop)).toBe(0);
    expect(screen.getByTestId("composer-action")).toBe(slot);
    expect(stop.className).toMatch(/\brounded-full\b/);
    expect(stop.className).toMatch(/min-h-\[44px\]/);
    expect(stop.className).toMatch(/min-w-\[44px\]/);
    expect(stop.textContent?.trim()).toBe("");
    expect(stop.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect((stop as HTMLButtonElement).type).toBe("button");
    // Exactly one button in the pill: the old separate Stop beside Send is gone.
    expect(within(screen.getByTestId("composer-pill")).getAllByRole("button").length).toBe(1);
    rerender(<Composer busy={false} sendEnabled onSend={onSend} onStop={onStop} touchInput={false} />);
    expect(screen.queryByRole("button", { name: en["composer.stop"] })).toBeNull();
    expect(screen.getByRole("button", { name: en["composer.send"] }).parentElement).toBe(slot);
  });

  it("pressing it, or Enter or Space on it, stops the turn", async () => {
    const onStop = vi.fn();
    render(<Composer busy sendEnabled onSend={vi.fn()} onStop={onStop} touchInput={false} />);
    const stop = screen.getByRole("button", { name: en["composer.stop"] });
    await userEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
    stop.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard(" ");
    expect(onStop).toHaveBeenCalledTimes(3);
  });

  // The Stop button sits where Send was. The second click of a double click on Send would land on it, so a click that is the second of
  // a double click (detail 2 or more) does not stop anything. A keyboard press (detail 0) and a single click (detail 1) do.
  it("the second click of a double click on Send does not stop the turn it just started", () => {
    const onStop = vi.fn();
    render(<Composer busy sendEnabled onSend={vi.fn()} onStop={onStop} touchInput={false} />);
    const stop = screen.getByRole("button", { name: en["composer.stop"] });
    fireEvent.click(stop, { detail: 2 });
    expect(onStop).not.toHaveBeenCalled();
    fireEvent.click(stop, { detail: 1 });
    expect(onStop).toHaveBeenCalledTimes(1);
    fireEvent.click(stop, { detail: 0 });
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  // Step 6b-12b. A double tap on a phone can give two first clicks, so the click count is not enough: a pointer tap on Stop in the first
  // 400 ms after Send is ignored. The clock is controlled through performance.now.
  it("a Stop tap within 400 ms of a send from this box is ignored, even as a first click; later it stops; the keyboard is never ignored", async () => {
    let clock = 10_000;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    const onStop = vi.fn();
    const onSend = vi.fn();
    const { rerender } = render(<Composer busy={false} sendEnabled onSend={onSend} onStop={onStop} touchInput={false} />);
    await userEvent.type(screen.getByLabelText(en["aria.composer"]), "A question");
    fireEvent.click(screen.getByRole("button", { name: en["composer.send"] }), { detail: 1 });
    expect(onSend).toHaveBeenCalledTimes(1);
    rerender(<Composer busy sendEnabled onSend={onSend} onStop={onStop} touchInput={false} />);
    const stop = screen.getByRole("button", { name: en["composer.stop"] });
    clock = 10_000 + 150;
    fireEvent.click(stop, { detail: 1 });
    expect(onStop).not.toHaveBeenCalled();
    fireEvent.click(stop, { detail: 0 });
    expect(onStop).toHaveBeenCalledTimes(1);
    clock = 10_000 + 450;
    fireEvent.click(stop, { detail: 1 });
    expect(onStop).toHaveBeenCalledTimes(2);
  });

  it("a Stop tap is not ignored when the turn did not start from this box (it was already running when the box appeared)", () => {
    vi.spyOn(performance, "now").mockImplementation(() => 20_000);
    const onStop = vi.fn();
    render(<Composer busy sendEnabled onSend={vi.fn()} onStop={onStop} touchInput={false} />);
    fireEvent.click(screen.getByRole("button", { name: en["composer.stop"] }), { detail: 1 });
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("is not shown when no turn runs", () => {
    setup({ onStop: vi.fn() });
    expect(screen.queryByRole("button", { name: en["composer.stop"] })).toBeNull();
  });
});

// Tests of the scope picker and the read-only scope display (step 6b-6).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ScopePicker } from "../page/ScopePicker";
import { ScopeReadOnly } from "../page/ScopeReadOnly";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { resetLanguageStore, setUiLanguage } from "../i18n/languageStore";
import { CLASS_A, CLASS_B, SUBJ_MATH, SUBJ_PHYS, SUBJ_ART, CONSOLE_METHODS } from "./pageHarness";

const CLASSES = [
  { id: CLASS_A, name: "Class 10A", subjects: [{ id: SUBJ_MATH, name: "Mathematics" }, { id: SUBJ_PHYS, name: "Physics" }] },
  { id: CLASS_B, name: "Class 9B", subjects: [{ id: SUBJ_ART, name: "Art" }] },
];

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

describe("ScopePicker", () => {
  it("explains itself: labelled fields, placeholders, and the hint", () => {
    render(<ScopePicker classes={CLASSES} classId={null} subjectId={null} locked={false} onChange={vi.fn()} />);
    expect(screen.getByLabelText(en["scope.class.label"])).toBeTruthy();
    expect(screen.getByLabelText(en["scope.subject.label"])).toBeTruthy();
    expect(screen.getByRole("option", { name: en["scope.class.placeholder"] })).toBeTruthy();
    expect(screen.getByText(en["chat.scopeHint"])).toBeTruthy();
    expect(screen.getByRole("group", { name: en["aria.scope"] })).toBeTruthy();
  });

  it("reports the class with no subject, then the subject with the class", async () => {
    const onChange = vi.fn();
    const { rerender } = render(<ScopePicker classes={CLASSES} classId={null} subjectId={null} locked={false} onChange={onChange} />);
    await userEvent.selectOptions(screen.getByLabelText(en["scope.class.label"]), CLASS_A);
    expect(onChange).toHaveBeenLastCalledWith({ classId: CLASS_A, subjectId: null });
    rerender(<ScopePicker classes={CLASSES} classId={CLASS_A} subjectId={null} locked={false} onChange={onChange} />);
    await userEvent.selectOptions(screen.getByLabelText(en["scope.subject.label"]), SUBJ_PHYS);
    expect(onChange).toHaveBeenLastCalledWith({ classId: CLASS_A, subjectId: SUBJ_PHYS });
  });

  it("a subject that does not belong to the chosen class is not shown as selected", () => {
    render(<ScopePicker classes={CLASSES} classId={CLASS_B} subjectId={SUBJ_MATH} locked={false} onChange={vi.fn()} />);
    expect((screen.getByLabelText(en["scope.subject.label"]) as HTMLSelectElement).value).toBe("");
  });

  it("locked: no field can be changed; the chosen names are plain text", () => {
    const { container } = render(<ScopePicker classes={CLASSES} classId={CLASS_A} subjectId={SUBJ_MATH} locked onChange={vi.fn()} />);
    expect(container.querySelector("select, input, textarea, button")).toBeNull();
    const group = screen.getByRole("group", { name: en["aria.scope"] });
    expect(group.textContent).toContain("Class 10A");
    expect(group.textContent).toContain("Mathematics");
    expect(screen.queryByText(en["chat.scopeHint"])).toBeNull();
  });

  it("every field is at least 44 px high", () => {
    render(<ScopePicker classes={CLASSES} classId={null} subjectId={null} locked={false} onChange={vi.fn()} />);
    for (const select of screen.getAllByRole("combobox")) expect(select.className).toMatch(/min-h-\[44px\]/);
  });

  it("class and subject names are shown as text only: a hostile name makes no element", () => {
    const hostile = [{ id: CLASS_A, name: "<img src=x onerror=alert(1)>", subjects: [{ id: SUBJ_MATH, name: "<script>alert(1)</script>" }] }];
    const { container } = render(<ScopePicker classes={hostile} classId={CLASS_A} subjectId={SUBJ_MATH} locked={false} onChange={vi.fn()} />);
    expect(container.querySelector("img, script")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("Marathi labels when the language is Marathi (flag on)", () => {
    setUiLanguage("mr");
    render(<ScopePicker classes={CLASSES} classId={null} subjectId={null} locked={false} onChange={vi.fn()} />);
    expect(screen.getByLabelText(mr["scope.class.label"])).toBeTruthy();
  });
});

describe("ScopeReadOnly (rows with no subject, from history in later steps)", () => {
  it("a null subject shows the label All subjects, as plain text with no control", () => {
    const { container } = render(<ScopeReadOnly classTitle="Class 10A" subjectName={null} />);
    expect(screen.getByText(en["scope.subject.all"])).toBeTruthy();
    expect(en["scope.subject.all"]).toBe("All subjects");
    expect(container.querySelector("select, input, textarea, button, a")).toBeNull();
    expect(container.textContent).toContain("Class 10A");
  });

  it("a named subject is shown as it is", () => {
    render(<ScopeReadOnly classTitle="Class 10A" subjectName="Physics" />);
    expect(screen.getByText("Physics")).toBeTruthy();
    expect(screen.queryByText(en["scope.subject.all"])).toBeNull();
  });

  it("the label is in Marathi when the language is Marathi", () => {
    setUiLanguage("mr");
    render(<ScopeReadOnly classTitle="Class 10A" subjectName={null} />);
    expect(screen.getByText(mr["scope.subject.all"])).toBeTruthy();
  });

  // Step 6b-13 (changed): the read-only scope is now a small pill, "Class 10A \u00b7 Physics". The field names (Class, Subject) are no longer
  // repeated inside it: the group is named "Class and subject" (aria.scope) and its text is the two names, in that order.
  it("is a pill: a group named Class and subject, with the class and then the subject, and no field names repeated inside", () => {
    render(<ScopeReadOnly classTitle="Class 10A" subjectName="Physics" />);
    const group = screen.getByRole("group", { name: en["aria.scope"] });
    expect((group.textContent ?? "").replace(/\s+/g, " ").trim()).toBe("Class 10A \u00b7 Physics");
    expect(group.getAttribute("data-testid")).toBe("scope-pill");
    expect(group.textContent).not.toContain(en["scope.subject.label"]);
  });
});

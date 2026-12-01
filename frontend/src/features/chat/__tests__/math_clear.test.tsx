// Step 6b-7 (B135): the maths plug-in can forget what it drew. Logout calls clear() so the next person on this browser inherits no formula.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { AnswerView } from "../render/AnswerView";
import type { AstRoot } from "../markdown/ast.ts";
import { createMathRenderer } from "../math/mathRenderer";
import { defaultRenderMath } from "../math/defaultMathRenderer";
import type { MathLibrary } from "../math/settings.ts";
import { resetLanguageStore } from "../i18n/languageStore";

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
  resetLanguageStore();
  consoleSpies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

const treeFor = (tex: string): AstRoot => ({ type: "root", children: [{ type: "paragraph", children: [{ type: "math", text: tex, display: false }] }] }) as unknown as AstRoot;

function countingLibrary() {
  const calls: string[] = [];
  const lib: MathLibrary = {
    renderToString: (tex: string) => {
      calls.push(tex);
      return "<math><mi>x</mi></math>";
    },
  };
  return { lib, calls };
}

async function draw(renderMath: ReturnType<typeof createMathRenderer>, tex: string) {
  const view = render(<AnswerView tree={treeFor(tex)} renderMath={renderMath} />);
  await waitFor(() => expect(view.container.querySelector("math")).not.toBeNull());
  view.unmount();
}

describe("the maths plug-in clear()", () => {
  it("the shared plug-in has a clear() function", () => {
    expect(typeof defaultRenderMath.clear).toBe("function");
    expect(typeof createMathRenderer().clear).toBe("function");
  });

  it("without clear() a formula is drawn from the cache; after clear() the library draws it again", async () => {
    const { lib, calls } = countingLibrary();
    const renderMath = createMathRenderer({ loadLibrary: () => Promise.resolve(lib), supportsMathML: () => true });
    await draw(renderMath, "x");
    const afterFirst = calls.length;
    expect(afterFirst).toBeGreaterThan(0);
    await draw(renderMath, "x");
    expect(calls.length).toBe(afterFirst);
    renderMath.clear();
    await draw(renderMath, "x");
    expect(calls.length).toBe(afterFirst + 1);
  });

  it("clear() twice is harmless, and the plug-in still works afterwards", async () => {
    const { lib } = countingLibrary();
    const renderMath = createMathRenderer({ loadLibrary: () => Promise.resolve(lib), supportsMathML: () => true });
    renderMath.clear();
    renderMath.clear();
    await draw(renderMath, "y");
  });

  it("clear() does not log and never throws, also before the library has loaded", () => {
    const renderMath = createMathRenderer({ loadLibrary: () => Promise.reject(new Error("no")), supportsMathML: () => true });
    expect(() => renderMath.clear()).not.toThrow();
  });
});

import React, { useMemo, useState } from "react";
import type { AstRoot } from "../markdown/ast.ts";
import { createMathRenderer } from "../math/mathRenderer.tsx";
import type { RenderMath } from "../render/renderNodes.tsx";
import { supportsMathML } from "../math/supportsMathML.ts";
import { AnswerView } from "../render/AnswerView";
import { hostile, ordinary, MATH_CORPUS_MARKER, type MathSample } from "../__tests__/fixtures/mathCorpus.ts";

// DEVELOPMENT-ONLY section of the render lab: the maths renderer on the whole ordinary corpus, inline and display side by side with
// the raw TeX beneath each, on text you type, and with a switch to see the fallback (step 6b-5c). No backend, no storage, no
// logging. It lives under lab/, which a production build does not contain.
const MATH_RENDERING_LAB_MARKER = "MATH_RENDERING_LAB_MARKER";

const FIELD = "min-h-[44px] w-full rounded-md border border-border bg-surface px-3 text-sm text-text";
const BUTTON = "min-h-[44px] rounded-md border border-border px-4 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";
const TEXT_CELL = "min-w-0 rounded-md border border-border-subtle bg-surface p-2";
const RAW = "mt-1 block break-all font-mono text-xs text-text-muted";

/** A one-formula answer: a paragraph with one maths node, built directly so the display flag is exactly what the lab shows. */
function treeOf(tex: string, display: boolean): AstRoot {
  return { type: "root", children: [{ type: "paragraph", children: [{ type: "math", text: tex, display }] }] };
}

/** Devanagari in the TeX means the sample is Marathi (or Hindi): the answer container then carries lang so the 6b-4 typography applies. */
function hasDevanagari(tex: string): boolean {
  for (let i = 0; i < tex.length; i++) {
    const c = tex.charCodeAt(i);
    if (c >= 0x0900 && c <= 0x097f) return true;
  }
  return false;
}

interface RowProps {
  sample: Pick<MathSample, "id" | "why" | "tex">;
  /** The maths plug-in, or undefined to show the fallback (the raw TeX). */
  renderMath: RenderMath | undefined;
}

const Row: React.FC<RowProps> = ({ sample, renderMath }) => {
  const language = hasDevanagari(sample.tex) ? "mr" : "en";
  const inline = useMemo(() => treeOf(sample.tex, false), [sample.tex]);
  const display = useMemo(() => treeOf(sample.tex, true), [sample.tex]);
  return (
    <li data-lab-math-sample={sample.id} className="rounded-md border border-border-subtle p-2">
      <p className="mb-1 text-xs font-semibold text-text-muted">
        {sample.id} <span className="font-normal">({sample.why})</span>
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <div data-lab-math-cell="inline" className={TEXT_CELL}>
          <p className="mb-1 text-xs text-text-subtle">Inline</p>
          <AnswerView tree={inline} language={language} renderMath={renderMath} />
          <code className={RAW}>{sample.tex}</code>
        </div>
        <div data-lab-math-cell="display" className={TEXT_CELL}>
          <p className="mb-1 text-xs text-text-subtle">Display</p>
          <AnswerView tree={display} language={language} renderMath={renderMath} />
          <code className={RAW}>{sample.tex}</code>
        </div>
      </div>
    </li>
  );
};

const MathRenderingLab: React.FC = () => {
  const [fallback, setFallback] = useState(false);
  const [mine, setMine] = useState("\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}");
  const [showHostile, setShowHostile] = useState(false);
  const supported = supportsMathML();
  // One renderer for this section (a stable identity, so rows are not rebuilt on every keystroke of the text area).
  const renderMath = useMemo(() => createMathRenderer(), []);
  const plugin = fallback ? undefined : renderMath;

  return (
    <section data-lab-section={MATH_RENDERING_LAB_MARKER} data-lab-corpus={MATH_CORPUS_MARKER} className="mb-8 rounded-lg border border-border bg-surface-card p-4">
      <h2 className="mb-3 text-lg font-semibold text-text">Maths</h2>
      <p className="mb-2 text-sm text-text-muted">
        The maths renderer on the ordinary corpus ({ordinary.length} formulas), each inline and as display maths, with the raw TeX beneath. The browser
        draws the maths itself (MathML); nothing is downloaded but the library, on the first formula.
      </p>
      <p data-lab="math-support" className="mb-2 text-sm text-text">
        {supported
          ? "This browser draws MathML: formulas should look like maths."
          : "This browser does not draw MathML, so every formula shows its TeX source. That is the fallback working as designed."}
      </p>
      <p data-lab="math-size-note" className="mb-4 text-sm text-text-muted">
        Text size: a formula follows the font size of the text around it. On a phone, change the system text size (or zoom the page) and check that
        formulas grow with the text, nothing is cut off, and a wide formula scrolls sideways inside its own box instead of widening the page.
      </p>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button type="button" aria-pressed={fallback} onClick={() => setFallback((v) => !v)} className={`${BUTTON} ${fallback ? "bg-primary text-primary-foreground" : "bg-surface text-text"}`}>
          Show the fallback (raw TeX only)
        </button>
        <button type="button" aria-pressed={showHostile} onClick={() => setShowHostile((v) => !v)} className={`${BUTTON} ${showHostile ? "bg-primary text-primary-foreground" : "bg-surface text-text"}`}>
          Show the hostile samples
        </button>
      </div>

      <div className="mb-6 grid gap-2">
        <label className="grid gap-1 text-sm">
          <span className="font-medium text-text">Try your own TeX (no delimiters; over 1,000 characters shows as source)</span>
          <textarea aria-label="Your own TeX" className={`${FIELD} min-h-[6rem] py-2 font-mono`} value={mine} onChange={(e) => setMine(e.target.value)} />
        </label>
        <ul data-lab="math-mine" className="grid gap-2">
          <Row sample={{ id: "your TeX", why: "from the text area", tex: mine }} renderMath={plugin} />
        </ul>
      </div>

      <h3 className="mb-2 text-sm font-semibold uppercase text-text-muted">Ordinary corpus</h3>
      <ul data-lab="math-ordinary" className="grid gap-3">
        {ordinary.map((sample) => (
          <Row key={sample.id} sample={sample} renderMath={plugin} />
        ))}
      </ul>

      {showHostile ? (
        <>
          <h3 className="mb-2 mt-6 text-sm font-semibold uppercase text-text-muted">Hostile corpus (must never show a link, an image or a style)</h3>
          <ul data-lab="math-hostile" className="grid gap-3">
            {hostile.map((sample) => (
              <Row key={sample.id} sample={sample} renderMath={plugin} />
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
};

export default MathRenderingLab;

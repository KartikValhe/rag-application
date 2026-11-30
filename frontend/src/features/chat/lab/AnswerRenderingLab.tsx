import React, { useEffect, useMemo, useState } from "react";
import { AnswerView } from "../render/AnswerView";
import { createMathRenderer } from "../math/mathRenderer.tsx";
import { ANSWER_LAB_SAMPLES, ANSWER_LAB_SAMPLES_MARKER, SPEED_MS, type Speed } from "./answerSamples";

// DEVELOPMENT-ONLY section of the render lab: the answer renderer on samples, on pasted text and on a stream (step 6b-5b).
// No backend, no storage, no logging. It lives under lab/, which a production build does not contain.
const ANSWER_RENDERING_LAB_MARKER = "ANSWER_RENDERING_LAB_MARKER";

type LangChoice = "en" | "mr" | "unknown";
const LANG_CHOICES: LangChoice[] = ["en", "mr", "unknown"];
const SPEEDS = Object.keys(SPEED_MS) as Speed[];

const FIELD = "min-h-[44px] w-full rounded-md border border-border bg-surface px-3 text-sm text-text";
const BUTTON = "min-h-[44px] rounded-md border border-border px-4 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

const AnswerRenderingLab: React.FC = () => {
  // One maths renderer for this section: stable between renders, so finished blocks stay memoised while a stream grows.
  const renderMath = useMemo(() => createMathRenderer(), []);
  const first = ANSWER_LAB_SAMPLES[0];
  const [sampleId, setSampleId] = useState(first.id);
  const [text, setText] = useState(first.text);
  const [speed, setSpeed] = useState<Speed>("normal");
  const [lang, setLang] = useState<LangChoice>("en");
  const [streaming, setStreaming] = useState(false);
  const [shown, setShown] = useState(0);

  // One interval while a stream runs. It is cleared when the stream ends, when the speed changes and when the page goes away.
  useEffect(() => {
    if (!streaming) return undefined;
    const id = setInterval(() => setShown((n) => n + 1), SPEED_MS[speed]);
    return () => clearInterval(id);
  }, [streaming, speed]);

  const done = streaming && shown >= text.length;
  useEffect(() => {
    if (done) setStreaming(false);
  }, [done]);

  const displayed = streaming ? text.slice(0, shown) : text;

  const pickSample = (id: string) => {
    const sample = ANSWER_LAB_SAMPLES.find((s) => s.id === id);
    if (!sample) return;
    setStreaming(false);
    setSampleId(id);
    setText(sample.text);
  };

  const edit = (value: string) => {
    setStreaming(false);
    setText(value);
  };

  const startStream = () => {
    setShown(0);
    setStreaming(true);
  };

  return (
    <section data-lab-section={ANSWER_RENDERING_LAB_MARKER} data-lab-samples={ANSWER_LAB_SAMPLES_MARKER} className="mb-8 rounded-lg border border-border bg-surface-card p-4">
      <h2 className="mb-3 text-lg font-semibold text-text">Answer rendering</h2>
      <p className="mb-4 text-sm text-text-muted">
        The answer renderer on samples, on text you paste, and on a stream. Maths is drawn by the real maths renderer (6b-5c; a browser without MathML shows the TeX source), and cites show [S1] (no cite plug-in yet).
        On a phone, judge flicker and layout jumps with Stream it.
      </p>

      <div className="mb-4 grid gap-3">
        <label className="grid gap-1 text-sm">
          <span className="font-medium text-text">Sample answer</span>
          <select aria-label="Sample answer" className={FIELD} value={sampleId} onChange={(e) => pickSample(e.target.value)}>
            {ANSWER_LAB_SAMPLES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>

        <label className="grid gap-1 text-sm">
          <span className="font-medium text-text">Answer text (paste any answer here)</span>
          <textarea aria-label="Answer text" className={`${FIELD} min-h-[8rem] py-2 font-mono`} value={text} onChange={(e) => edit(e.target.value)} />
        </label>

        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-sm">
            <span className="font-medium text-text">Speed</span>
            <select aria-label="Stream speed" className={FIELD} value={speed} onChange={(e) => setSpeed(e.target.value as Speed)}>
              {SPEEDS.map((s) => (
                <option key={s} value={s}>
                  {s} ({SPEED_MS[s]} ms per character)
                </option>
              ))}
            </select>
          </label>
          <button type="button" className={`${BUTTON} bg-primary text-primary-foreground`} onClick={startStream}>
            Stream it
          </button>
          <button type="button" className={`${BUTTON} bg-surface text-text`} onClick={() => setStreaming(false)}>
            Show all
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="font-medium text-text">Language attribute</span>
          <div role="group" aria-label="Language attribute of the answer" className="inline-flex overflow-hidden rounded-md border border-border">
            {LANG_CHOICES.map((code) => (
              <button
                key={code}
                type="button"
                aria-pressed={lang === code}
                onClick={() => setLang(code)}
                className={`min-h-[44px] min-w-[44px] px-4 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  lang === code ? "bg-primary text-primary-foreground" : "bg-surface text-text hover:bg-surface-hover"
                }`}
              >
                {code}
              </button>
            ))}
          </div>
          <span className="text-text-muted">
            {streaming ? `streaming ${Math.min(shown, text.length)} / ${text.length}` : `${text.length} characters`}
          </span>
        </div>
      </div>

      <div data-lab="answer-preview" className="rounded-md border border-border-subtle bg-surface p-3">
        <AnswerView text={displayed} language={lang} renderMath={renderMath} />
      </div>
    </section>
  );
};

export default AnswerRenderingLab;

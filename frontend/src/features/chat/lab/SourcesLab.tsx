import React, { useState } from "react";
import { AnswerWithSources } from "../sources/AnswerWithSources";
import { SOURCE_SAMPLES, type SourceSample } from "./sourceSamples";

// DEVELOPMENT-ONLY section of the render lab: the number chips and the sources panel on made-up answers (step 6b-8).
// No backend, no storage, no logging. It lives under lab/, which a production build does not contain.
const SOURCES_LAB_MARKER = "SOURCES_LAB_MARKER";

const BUTTON = "min-h-[44px] rounded-md border border-border px-4 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

const Sample: React.FC<{ sample: SourceSample }> = ({ sample }) => {
  // The streaming sample starts with no citations; the button delivers them, the way the citations event does.
  const [delivered, setDelivered] = useState(!sample.streaming);
  return (
    <li data-lab-sources-sample={sample.id} className="rounded-md border border-border-subtle p-3">
      <p className="mb-2 text-xs font-semibold text-text-muted">
        {sample.id} <span className="font-normal">({sample.why})</span>
      </p>
      {sample.streaming ? (
        <button type="button" className={`${BUTTON} mb-2`} disabled={delivered} onClick={() => setDelivered(true)}>
          Deliver the citations event
        </button>
      ) : null}
      <AnswerWithSources text={sample.text} language={sample.language} citations={delivered ? sample.citations : []} />
    </li>
  );
};

const SourcesLab: React.FC = () => (
  <section data-marker={SOURCES_LAB_MARKER} className="mb-8 rounded-lg border border-border bg-surface-card p-4">
    <h2 className="mb-1 text-lg font-semibold text-text">Sources (chips and panel)</h2>
    <p className="mb-3 text-sm text-text-muted">
      Press a chip: the panel opens, that source is highlighted and gets the focus. Check on a phone: the chip is easy to hit, nothing widens the page, the page does not jump.
    </p>
    <ul className="space-y-4">
      {SOURCE_SAMPLES.map((sample) => (
        <Sample key={sample.id} sample={sample} />
      ))}
    </ul>
  </section>
);

export default SourcesLab;

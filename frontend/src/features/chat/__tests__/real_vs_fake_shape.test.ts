// Step 6b-3c: the synthetic streams of chatStreams.ts (used by most chat tests) compared with the REAL recordings of fixtures/real.
// The real wire is the truth. Every kind of event, field, value type, event order and line format that a real stream has must also
// be in the synthetic ones, so the synthetic tests cannot drift away from what the server sends. Where a difference is known and
// only a matter of the recording (not of the server), it is written down here as a known difference.
import test from "node:test";
import assert from "node:assert/strict";
import { createSseParser } from "../sse/parseSse.ts";
import { STREAMS, errorStream, wire, CITATIONS_REAL_SHAPE } from "./chatStreams.ts";
import { recordedStreams } from "./chunking.ts";
import { FIXTURE_NAMES, loadWire, parseWhole, factsOf, type ParsedEvent } from "./realFixtures.ts";
import { makeTurnRig, SCOPE, untilIdle } from "./turnRig.ts";
import { SSE_HEADERS, streamResponse } from "./streamHarness.ts";

// A value's shape: the type of every field in the order the server writes them. null is its own type; arrays show their first item.
function shape(value: unknown): unknown {
  if (Array.isArray(value)) return value.length === 0 ? [] : [shape(value[0])];
  if (value === null) return "null";
  if (typeof value === "object") return Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, shape(v)]));
  return typeof value;
}

const syntheticStreams: Record<string, string> = {
  ...Object.fromEntries(Object.entries(STREAMS).map(([k, v]) => [`fake ${k}`, v.join("")])),
  "fake error partial": errorStream("stream_interrupted", true).join(""),
  "fake error": errorStream("answer_unavailable", false).join(""),
  ...Object.fromEntries(Object.entries(recordedStreams()).map(([k, v]) => [`doc ${k}`, v])),
};
const realStreams: Record<string, string> = Object.fromEntries(FIXTURE_NAMES.map((n) => [`real ${n}`, loadWire(n)]));

function shapesByEvent(streams: Record<string, string>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const wireText of Object.values(streams)) {
    for (const event of parseWhole(wireText)) {
      const set = out.get(event.name) ?? new Set<string>();
      set.add(JSON.stringify(shape(event.data)));
      out.set(event.name, set);
    }
  }
  return out;
}

const initials = (events: ParsedEvent[]): string => events.map((e) => e.name[0]).join("").replace(/t+/g, "t");

test("every shape of every event type in the real streams (field names, order, value types) is also in the synthetic streams", () => {
  const fake = shapesByEvent(syntheticStreams);
  const real = shapesByEvent(realStreams);
  assert.deepEqual([...real.keys()].sort(), ["citations", "done", "error", "meta", "replace", "token"]);
  for (const [name, shapes] of real) {
    for (const s of shapes) assert.equal(fake.get(name)?.has(s), true, `event ${name}: the real shape ${s} is missing from the synthetic streams`);
  }
});

test("a citation of the real streams: the kinds, null page numbers for a section, no heading path for a slide, all in the synthetic ones", () => {
  const kinds = (streams: Record<string, string>) =>
    new Set(
      Object.values(streams).flatMap((w) =>
        factsOf(w).citations.map((c) => [c.location_kind, c.page_start === null ? "no-page" : "page", c.heading_path === null ? "no-path" : "path"].join("/")),
      ),
    );
  const real = kinds(realStreams);
  assert.deepEqual([...real].sort(), ["section/no-page/path", "slide/page/no-path"]);
  for (const k of real) assert.equal(kinds(syntheticStreams).has(k), true, k);
  assert.equal(CITATIONS_REAL_SHAPE.length, 2);
});

test("every event order of the real streams is also an order of the synthetic streams (a replace with no token before it included)", () => {
  const real = new Set(Object.values(realStreams).map((w) => initials(parseWhole(w))));
  const fake = new Set(Object.values(syntheticStreams).map((w) => initials(parseWhole(w))));
  assert.deepEqual([...real].sort(), ["mcd".replace("mcd", "mtcd"), "me", "mrd", "mtcd", "mtd"].filter((v, i, a) => a.indexOf(v) === i).sort());
  for (const order of real) assert.equal(fake.has(order), true, `order ${order}`);
});

test("line format: only 'event: name' and 'data: {json}' lines, one space after the colon, LF only, every event closed by a blank line", () => {
  for (const [name, text] of Object.entries({ ...syntheticStreams, ...realStreams })) {
    assert.equal(text.includes("\r"), false, name);
    assert.equal(text.endsWith("}\n\n") || text.endsWith("\n\n"), true, name);
    const lines = text.replace(/\n\n$/, "").split(/\n/);
    for (const line of lines) {
      if (line === "" || line.startsWith(":")) continue;
      assert.match(line, /^(event: (meta|token|replace|citations|error|done)|data: \{.*\})$/, `${name}: ${line.slice(0, 20)}`);
    }
  }
});

test("known difference, not the server's: the probe puts the comment line ': SAMPLE DATA ONLY' before the first event, in the same block", () => {
  for (const text of Object.values(realStreams)) assert.equal(text.startsWith(": SAMPLE DATA ONLY\nevent: meta\n"), true);
  for (const [name, text] of Object.entries(syntheticStreams)) assert.equal(text.startsWith(": SAMPLE DATA ONLY"), false, name);
  // The production parser reads the synthetic stream the same way with that line added.
  const plain = STREAMS.answered.join("");
  const events = (text: string) => createSseParser().push(new TextEncoder().encode(text));
  assert.deepEqual(events(`: SAMPLE DATA ONLY\n${plain}`), events(plain));
});

test("what the real streams have that the first synthetic ones lacked is in the synthetic ones now: split words, glued labels, non-ASCII, newlines", () => {
  const facts = factsOf(syntheticStreams["fake answered_real_shape"]);
  assert.equal(facts.text.includes("Encapsulation"), true);
  assert.equal(facts.names.filter((n) => n === "token").length > 10, true);
  assert.match(facts.text, /methods\[S1\] and slides\[S2\]$/);
  assert.match(factsOf(syntheticStreams["fake answered_marathi"]).text, /^जावा ही भाषा आहे\[S1\]$/);
  assert.equal(factsOf(syntheticStreams["fake answered_marathi"]).language, "mr");
  assert.equal(wire.token("a\nb").includes("\\n"), true, "a line break travels as an escape in the JSON, not as a real line break");
});

// The three new synthetic streams go through the real store like the recorded ones.
async function run(chunks: string[]) {
  const rig = makeTurnRig({ responders: [(call) => streamResponse(chunks, SSE_HEADERS, call.signal)] });
  rig.store.send("a question", SCOPE);
  await untilIdle(rig);
  return rig.store.getSnapshot();
}

test("the new synthetic streams end as the real ones do", async () => {
  const shaped = await run(STREAMS.answered_real_shape);
  assert.equal(shaped.state.phase, "done");
  assert.equal(shaped.state.citations.length, 2);
  assert.deepEqual(shaped.state.citations, CITATIONS_REAL_SHAPE);
  assert.match(shaped.state.text, /^Encapsulation keeps state private\. It exposes methods\[S1\] and slides\[S2\]$/);
  const replaced = await run(STREAMS.refused_replace_only);
  assert.equal(replaced.state.outcome, "refused_by_model");
  assert.equal(replaced.presentation.notice, "refused");
  const mr = await run(STREAMS.answered_marathi);
  assert.equal(mr.state.text, "जावा ही भाषा आहे[S1]");
  assert.equal(mr.state.language, "mr");
});

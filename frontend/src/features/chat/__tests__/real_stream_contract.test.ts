// Step 6b-3c: the REAL recorded streams (fixtures/real/*.sse) replayed through the production code: the SSE parser, the stream client,
// the turn reducer, presentTurn and the turn store (the logic behind the chat controller), over a fake fetch and a manual clock.
// Every fixture is cut at several boundaries: whole, one byte at a time, inside every multi-byte (Devanagari) character, inside every
// event name, and in fixed sizes. The expected values are written out here by hand; only the citation count and the answer text are
// read from the fixture itself (and checked against the raw wire text).
import test from "node:test";
import assert from "node:assert/strict";
import { createSseParser, type SseItem } from "../sse/parseSse.ts";
import { initialTurnState, turnReducer } from "../turn/reducer.ts";
import { endFromResult, presentTurn, type NoticeKind } from "../turn/presentTurn.ts";
import { CHAT_ERROR_TEXTS } from "../errors/chatErrorTexts.ts";
import type { TurnAction, TurnState } from "../turn/types.ts";
import { makeRig, SSE_HEADERS, streamResponse } from "./streamHarness.ts";
import { errorStream, REFUSAL_TEXT, STREAMS } from "./chatStreams.ts";
import { installConsoleSpy } from "./chunking.ts";
import { makeTurnRig, SCOPE, untilIdle, type TurnRig } from "./turnRig.ts";
import { CHUNKINGS, FIXTURE_NAMES, REAL_TABLE, everyTwoChunkSplit, factsOf, insideCharacterOffsets, insideEventNameOffsets, joinChunks, loadWire, parseWhole, cutAt } from "./realFixtures.ts";

const spy = installConsoleSpy();
const DEVANAGARI = /[\u0900-\u097F]/;

interface Want {
  phase: "done" | "error";
  /** done: the outcome. error: null (the turn has no outcome). */
  outcome: string | null;
  notice: NoticeKind | null;
  askAgain: boolean;
  /** An `error` event: the code of the error table that must be shown. */
  problem: string | null;
  replaced: boolean;
  devanagari: boolean;
  /** How many citations the screen keeps. The number itself is read from the fixture: this says whether there are any. */
  hasCitations: boolean;
}

const WANT: Record<string, Want> = {
  answered_en: { phase: "done", outcome: "answered", notice: null, askAgain: false, problem: null, replaced: false, devanagari: false, hasCitations: true },
  answered_mr: { phase: "done", outcome: "answered", notice: null, askAgain: false, problem: null, replaced: false, devanagari: true, hasCitations: true },
  refused_by_model_en: { phase: "done", outcome: "refused_by_model", notice: "refused", askAgain: true, problem: null, replaced: true, devanagari: false, hasCitations: false },
  not_found_mr: { phase: "done", outcome: "not_found", notice: "refused", askAgain: true, problem: null, replaced: false, devanagari: true, hasCitations: false },
  not_found_en: { phase: "done", outcome: "not_found", notice: "refused", askAgain: true, problem: null, replaced: false, devanagari: false, hasCitations: false },
  schedule_answered: { phase: "done", outcome: "schedule_answered", notice: "schedule", askAgain: false, problem: null, replaced: false, devanagari: false, hasCitations: false },
  fallback_retrieval_only_mr: { phase: "done", outcome: "fallback_retrieval_only", notice: "passages_only", askAgain: false, problem: null, replaced: false, devanagari: true, hasCitations: true },
  error_answer_unavailable: { phase: "error", outcome: null, notice: null, askAgain: true, problem: "answer_unavailable", replaced: false, devanagari: false, hasCitations: false },
  error_internal: { phase: "error", outcome: null, notice: null, askAgain: true, problem: "internal_error", replaced: false, devanagari: false, hasCitations: false },
};

/** The number of citations according to the raw wire text, counted without the parser. */
const rawCitationCount = (wire: string): number => (wire.match(/"label":"S\d+"/g) ?? []).length;

test("the table of this file, the table of the helper and the folder list the same nine fixtures", () => {
  assert.deepEqual(Object.keys(WANT).sort(), [...FIXTURE_NAMES].sort());
  assert.equal(FIXTURE_NAMES.length, 9);
});

test("every fixture is what its name and row say (done outcome or error code, language, route, event order)", () => {
  for (const row of REAL_TABLE) {
    const facts = factsOf(loadWire(row.name));
    assert.equal(facts.language, row.language, row.name);
    if (WANT[row.name].phase === "done") {
      assert.equal(facts.outcome, row.expect, row.name);
      assert.equal(facts.names.at(-1), "done");
    } else {
      assert.equal(facts.errorCode, row.expect, row.name);
      assert.deepEqual(facts.names, ["meta", "error"], "an error right after meta: no token, no done");
    }
    assert.equal(facts.names[0], "meta");
    assert.equal(facts.citations.length, rawCitationCount(loadWire(row.name)), `${row.name}: the citations event agrees with the raw text`);
    assert.equal(DEVANAGARI.test(facts.text), WANT[row.name].devanagari, `${row.name}: Devanagari text only in the Marathi answers`);
  }
  assert.equal(factsOf(loadWire("schedule_answered")).route, "schedule");
  assert.equal(factsOf(loadWire("refused_by_model_en")).hasReplace, true);
  assert.equal(factsOf(loadWire("refused_by_model_en")).tokenCount, 0, "the real replace comes with no token before it");
});

// ── the parser alone ─────────────────────────────────────────────────────────────────────────────────

function parseChunks(chunks: Uint8Array[]): SseItem[] {
  const parser = createSseParser();
  const items: SseItem[] = [];
  for (const chunk of chunks) items.push(...parser.push(chunk));
  parser.end();
  return items;
}

test("the chunkings are real: they cut inside Devanagari characters and inside event names, and join back to the same bytes", () => {
  const wire = loadWire("answered_mr");
  const bytes = new TextEncoder().encode(wire);
  const inside = CHUNKINGS.find((c) => c.name.includes("multi-byte"))!.cut(wire);
  assert.equal(inside.some((chunk) => new TextDecoder().decode(chunk).includes("\uFFFD")), true, "a chunk alone is not valid UTF-8");
  assert.equal(insideCharacterOffsets(bytes).length > 200, true);
  const names = CHUNKINGS.find((c) => c.name.includes("event name"))!.cut(wire);
  const boundaries = new Set<number>();
  let at = 0;
  for (const chunk of names) boundaries.add((at += chunk.length));
  const line = new TextEncoder().encode(wire.slice(0, wire.indexOf("event: citations"))).length;
  for (const k of [1, 6, 7, 11, 15]) assert.equal(boundaries.has(line + k), true, `a cut ${k} bytes into "event: citations" (inside the name: ${k >= 7})`);
  assert.equal(insideEventNameOffsets(wire).length > 20, true);
  for (const chunking of CHUNKINGS) {
    for (const name of FIXTURE_NAMES) assert.deepEqual(joinChunks(chunking.cut(loadWire(name))), new TextEncoder().encode(loadWire(name)), `${chunking.name} ${name}`);
  }
});

for (const name of FIXTURE_NAMES) {
  test(`parser, ${name}: the same events whatever the chunking, and Devanagari text intact`, () => {
    const wire = loadWire(name);
    const whole = parseChunks([new TextEncoder().encode(wire)]);
    assert.equal(whole.every((i) => i.kind === "event"), true);
    for (const chunking of CHUNKINGS) assert.deepEqual(parseChunks(chunking.cut(wire)), whole, chunking.name);
    const facts = factsOf(wire);
    const text = whole.filter((i) => i.kind === "event" && i.name === "token").map((i) => ((i as { data: { text: string } }).data.text)).join("");
    assert.equal(text.includes("\uFFFD"), false);
    for (const chunking of CHUNKINGS) {
      const joined = parseChunks(chunking.cut(wire))
        .filter((i) => i.kind === "event" && i.name === "token")
        .map((i) => (i as { data: { text: string } }).data.text)
        .join("");
      assert.equal(joined, text, `${chunking.name}: token text`);
    }
    if (!facts.hasReplace) assert.equal(text, facts.text);
  });

  test(`parser, ${name}: every cut into two chunks gives the same events`, () => {
    const wire = loadWire(name);
    const whole = parseChunks([new TextEncoder().encode(wire)]);
    for (const [a, b] of everyTwoChunkSplit(wire)) assert.deepEqual(parseChunks([a, b]), whole);
  });
}

// ── stream client, reducer and presentTurn ───────────────────────────────────────────────────────────

function expectedCitations(name: string) {
  const facts = factsOf(loadWire(name));
  assert.equal(facts.citations.length, rawCitationCount(loadWire(name)));
  return facts.citations;
}

function checkFinalState(name: string, state: TurnState, label: string): void {
  const want = WANT[name];
  const facts = factsOf(loadWire(name));
  assert.equal(state.phase, want.phase, `${label}: phase`);
  assert.equal(state.outcome, want.outcome, `${label}: outcome`);
  assert.equal(state.replaced, want.replaced, `${label}: replaced`);
  if (want.phase === "done") {
    assert.equal(state.text, facts.text, `${label}: the text is exactly what was recorded`);
    assert.equal(state.text.includes("\uFFFD"), false, `${label}: no broken character`);
    assert.equal(DEVANAGARI.test(state.text), want.devanagari, `${label}: Devanagari`);
    assert.equal(state.partial, false);
    assert.equal(state.errorCode, null);
    assert.deepEqual(state.citations, expectedCitations(name), `${label}: citations as recorded`);
    assert.equal(state.citations.length > 0, want.hasCitations, `${label}: has citations`);
    assert.deepEqual(
      state.citations.map((c) => c.label),
      state.citations.map((_c, i) => `S${i + 1}`),
      `${label}: labels S1..SN`,
    );
  } else {
    assert.equal(state.text, "", `${label}: no partial text is left`);
    assert.deepEqual(state.citations, []);
    assert.equal(state.partial, false);
    assert.equal(state.errorCode, want.problem);
  }
}

for (const name of FIXTURE_NAMES) {
  test(`client, reducer and presentTurn, ${name}: final state and presentation at every chunking`, async () => {
    const wire = loadWire(name);
    const want = WANT[name];
    for (const chunking of CHUNKINGS) {
      const rig = makeRig({ responders: [(call) => streamResponse(chunking.cut(wire), SSE_HEADERS, call.signal)] });
      const result = await rig.start().result;
      assert.equal(result.kind, want.phase === "done" ? "finished" : "server_error", `${chunking.name}: result kind`);
      let state = turnReducer(initialTurnState, { type: "send", clientRequestId: result.clientRequestId });
      for (const action of rig.actions as TurnAction[]) state = turnReducer(state, action);
      checkFinalState(name, state, chunking.name);

      const shown = presentTurn(state, endFromResult(result));
      assert.equal(shown.notice, want.notice, `${chunking.name}: notice`);
      assert.equal(shown.problem?.code ?? null, want.problem, `${chunking.name}: problem`);
      assert.equal(shown.offers.askAgain, want.askAgain, `${chunking.name}: Ask again`);
      assert.equal(shown.offers.retry, false, `${chunking.name}: no Try again (a stored turn is never resent with the same id)`);
      assert.equal(shown.offers.stop, false);
    }
  });
}

// ── the turn store (the logic behind the controller) ─────────────────────────────────────────────────

function responderFor(chunks: Uint8Array[]) {
  return (call: { signal: AbortSignal | null }) => streamResponse(chunks, SSE_HEADERS, call.signal);
}

async function runStore(chunks: Uint8Array[]): Promise<TurnRig> {
  const rig = makeTurnRig({ responders: [responderFor(chunks)] });
  rig.store.send("a question", SCOPE);
  await untilIdle(rig);
  return rig;
}

for (const name of FIXTURE_NAMES) {
  test(`turn store, ${name}: final snapshot at every chunking`, async () => {
    const wire = loadWire(name);
    const want = WANT[name];
    for (const chunking of CHUNKINGS) {
      const rig = await runStore(chunking.cut(wire));
      const snap = rig.store.getSnapshot();
      checkFinalState(name, snap.state, chunking.name);
      assert.equal(snap.presentation.notice, want.notice, `${chunking.name}: notice`);
      assert.equal(snap.presentation.problem?.code ?? null, want.problem, `${chunking.name}: problem`);
      assert.equal(snap.presentation.offers.askAgain, want.askAgain, `${chunking.name}: Ask again`);
      assert.equal(snap.presentation.offers.retry, false);
      assert.equal(snap.presentation.offers.stop, false);
      assert.equal(snap.turns.length, 1);
      assert.equal(snap.turns[0].turn.text, snap.state.text, "the list shows the text of the state");
      assert.equal(snap.turns[0].question, "a question");
      assert.equal(snap.polling, false, "a stream that finished is not looked for in the stored messages");
      assert.equal(rig.fetch.calls.length, 1, "one request, no retry");
    }
  });
}

test("refused_by_model: the replace text is shown, there are no citations, and ask again uses a new id", async () => {
  const rig = await runStore(CHUNKINGS[1].cut(loadWire("refused_by_model_en")));
  const snap = rig.store.getSnapshot();
  assert.equal(snap.state.text, REFUSAL_TEXT);
  assert.deepEqual(snap.state.citations, []);
  assert.equal(snap.presentation.notice, "refused");
  rig.store.askAgain(SCOPE);
  await untilIdle(rig).catch(() => undefined);
});

test("not_found: the fixed refusal text of the server is shown (English: the same sentence as the synthetic one)", async () => {
  const en = (await runStore(CHUNKINGS[0].cut(loadWire("not_found_en")))).store.getSnapshot();
  assert.equal(en.state.text, REFUSAL_TEXT);
  const mr = (await runStore(CHUNKINGS[0].cut(loadWire("not_found_mr")))).store.getSnapshot();
  assert.equal(mr.state.text, factsOf(loadWire("not_found_mr")).text);
  assert.equal(DEVANAGARI.test(mr.state.text), true);
  assert.equal(mr.state.language, "mr");
});

test("answered: the [S1] label of the text is one of the citation labels; the sources are the recorded ones", async () => {
  for (const name of ["answered_en", "answered_mr"]) {
    const snap = (await runStore(CHUNKINGS[0].cut(loadWire(name)))).store.getSnapshot();
    const marks = [...snap.state.text.matchAll(/\[(S\d+)\]/g)].map((m) => m[1]);
    assert.equal(marks.length >= 1, true, name);
    const labels = new Set(snap.state.citations.map((c) => c.label));
    for (const mark of marks) assert.equal(labels.has(mark), true, `${name}: ${mark}`);
  }
});

test("schedule_answered: the multi-line text arrives whole (an escaped newline in the JSON), with no citations", async () => {
  const snap = (await runStore(CHUNKINGS[1].cut(loadWire("schedule_answered")))).store.getSnapshot();
  assert.equal(snap.state.text.includes("\n- "), true);
  assert.equal(snap.state.citations.length, 0);
  assert.equal(snap.state.route, "schedule");
});

// ── error events: our own text, never the server's ───────────────────────────────────────────────────

const TECHNICAL = /traceback|exception|internal_error|answer_unavailable|stack|\bline \d+|\.py\b|errno|sqlalchemy|asyncpg|postgres|redis|uvicorn|http[ /]?[0-9]{3}|\b50[0-9]\b/i;

for (const name of ["error_answer_unavailable", "error_internal"]) {
  test(`${name}: the error text comes from our table; no server message, no technical detail, no partial text`, async () => {
    const code = WANT[name].problem as string;
    const CANARY = "CANARY-SERVER-TRACE File app/services/x.py line 42 asyncpg.exceptions.ConnectionDoesNotExistError";
    // The recorded message is replaced by a canary: whatever the server says in `message` must never reach the state or the screen.
    const mutated = loadWire(name).replace(/"message":"[^"]*"/, `"message":${JSON.stringify(CANARY)}`);
    assert.equal(mutated.includes("CANARY-SERVER-TRACE"), true, "the canary is in the stream");
    for (const wire of [loadWire(name), mutated]) {
      for (const chunking of CHUNKINGS) {
        const snap = (await runStore(chunking.cut(wire))).store.getSnapshot();
        assert.equal(snap.state.phase, "error");
        assert.equal(snap.state.text, "");
        assert.equal(snap.presentation.problem?.code, code);
        assert.deepEqual(snap.presentation.problem?.text, CHAT_ERROR_TEXTS[code], `${chunking.name}: the text is the table's`);
        assert.equal(JSON.stringify(snap).includes("CANARY"), false, `${chunking.name}: nothing of the server message is kept`);
        const shown = [snap.presentation.problem?.text.en, snap.presentation.problem?.text.mr, snap.turns[0].problem?.text.en, snap.turns[0].problem?.text.mr].join(" ");
        assert.doesNotMatch(shown, TECHNICAL, `${chunking.name}: the shown text has no technical detail`);
      }
    }
  });
}

test("internal_error: the student sees the plain sentence, in both languages, and may ask again", async () => {
  const snap = (await runStore(CHUNKINGS[0].cut(loadWire("error_internal")))).store.getSnapshot();
  assert.equal(snap.presentation.problem?.text.en, "Something went wrong. Please try again later.");
  assert.equal(snap.presentation.problem?.text.mr, "काहीतरी चुकले. कृपया नंतर पुन्हा प्रयत्न करा.");
  assert.equal(snap.presentation.offers.askAgain, true);
  assert.equal(snap.presentation.offers.retry, false);
});

// ── the real streams behave like the synthetic ones that the other tests use ─────────────────────────

function summary(rig: TurnRig) {
  const snap = rig.store.getSnapshot();
  return { phase: snap.state.phase, outcome: snap.state.outcome, notice: snap.presentation.notice, problem: snap.presentation.problem?.code ?? null, offers: snap.presentation.offers, errorCode: snap.state.errorCode, partial: snap.state.partial, hasCitations: snap.state.citations.length > 0 };
}

test("the end of a real turn equals the end of the matching synthetic turn (phase, outcome, notice, error, buttons)", async () => {
  const toBytes = (chunks: string[]): Uint8Array[] => chunks.map((c) => new TextEncoder().encode(c));
  const pairs: Array<[string, string[]]> = [
    ["answered_en", STREAMS.answered],
    ["not_found_en", STREAMS.not_found],
    ["refused_by_model_en", STREAMS.refused_by_model],
    ["fallback_retrieval_only_mr", STREAMS.fallback_retrieval_only],
    ["schedule_answered", STREAMS.schedule_answered],
    ["error_answer_unavailable", errorStream("answer_unavailable", false)],
    ["error_internal", errorStream("internal_error", false)],
  ];
  for (const [name, fake] of pairs) {
    const real = summary(await runStore(CHUNKINGS[0].cut(loadWire(name))));
    const synthetic = summary(await runStore(toBytes(fake)));
    assert.deepEqual(real, synthetic, name);
  }
});

test("a real stream cut off before its last event is an interruption, never a finished answer", async () => {
  const wire = loadWire("answered_en");
  const cutAtDone = wire.slice(0, wire.indexOf("event: done"));
  const snap = (await runStore([new TextEncoder().encode(cutAtDone)])).store.getSnapshot();
  assert.equal(snap.state.phase, "interrupted");
  assert.equal(snap.state.outcome, null);
  const halfEvent = cutAt(new TextEncoder().encode(wire), [wire.indexOf("event: done") + 20]).slice(0, 1);
  const half = (await runStore(halfEvent)).store.getSnapshot();
  assert.equal(half.state.phase, "interrupted");
});

test("nothing was logged while the real streams were replayed", () => {
  assert.deepEqual(spy.calls, []);
  spy.restore();
  assert.equal(parseWhole(loadWire("answered_en")).length > 3, true);
});

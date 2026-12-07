// Synthetic streams built from the contract (docs/api/phase6.md section 4.2), for the 6b-7 tests.
// Not recorded from a real backend: real transcripts become fixtures in 6b-3c. Not a test file (no .test suffix).
import { sse } from "./chunking.ts";

export const META = {
  message_id: "68d57458-1a36-4854-a971-6e3b805168b9",
  user_message_id: "f764aa9f-7526-400c-aed6-65e32c0abcd7",
  route: "rag",
  language: "en",
};

export const CITATIONS = [
  {
    label: "S1",
    document_title: "Intro to React",
    location_kind: "page",
    page_start: 3,
    page_end: 3,
    heading_path: "Components > Props",
    snippet: "A prop is an input that a parent component passes to a child component.",
  },
  {
    label: "S2",
    document_title: "Intro to React",
    location_kind: "page",
    page_start: 4,
    page_end: 5,
    heading_path: null,
    snippet: "State is data that one component owns and changes over time.",
  },
];

// Shapes that the REAL recordings (fixtures/real, step 6b-3c) have and the first synthetic citations did not: a section citation
// has no page numbers, a slide citation has numbers and no heading path, snippets hold line breaks and code.
export const CITATIONS_REAL_SHAPE = [
  {
    label: "S1",
    document_title: "Java",
    location_kind: "section",
    page_start: null,
    page_end: null,
    heading_path: "7. Object-Oriented Programming > 7.2 Encapsulation",
    snippet: "Encapsulation keeps an object's internal state protected.\nclass BankAccount { private double balance; }",
  },
  {
    label: "S2",
    document_title: "React notes",
    location_kind: "slide",
    page_start: 46,
    page_end: 46,
    heading_path: null,
    snippet: "Interview questions\nREVISION\n• What is JSX?",
  },
];

// The server sends a fixed text in `error.message`. These sentinels stand in for it: they must never be shown.
export const SERVER_MESSAGE_SENTINEL = "SERVER-MESSAGE-SENTINEL-must-not-be-shown";

export const REFUSAL_TEXT = "I couldn't find this in your class material. Try asking in a different way, or ask your teacher.";
export const FALLBACK_SENTENCE = "I may not be able to answer this, but these passages from your class material might help. [S1] [S2]";

const USAGE = { prompt_tokens: 900, completion_tokens: 120, estimated: false };
const LATENCY = { first_token: 1500, total: 1600 };

export const wire = {
  meta: (over: Partial<typeof META> = {}) => sse("meta", { ...META, ...over }),
  token: (text: string) => sse("token", { text }),
  replace: (text: string, outcome: string) => sse("replace", { text, outcome }),
  citations: (items: unknown[] = CITATIONS) => sse("citations", { items }),
  error: (code: string, partial: boolean, message = SERVER_MESSAGE_SENTINEL) => sse("error", { code, message, partial }),
  done: (outcome: string, partial = false) => sse("done", { outcome, partial, usage: USAGE, latency_ms: LATENCY }),
  ping: () => ": ping\n\n",
};

/** The chunks of a stream. Each entry is delivered as ONE chunk, so a whole entry is parsed in one synchronous loop. */
export type StreamScript = string[];

export const STREAMS = {
  answered: [wire.meta(), wire.token("A prop is an input"), wire.token(" [S1]"), wire.token(" and state is local [S2]."), wire.citations(), wire.done("answered")],
  not_found: [wire.meta(), wire.token(REFUSAL_TEXT), wire.done("not_found")],
  // As recorded (6b-3c): tokens cut inside words, the label glued to the word (no space), no period after it, real-shaped citations.
  answered_real_shape: [
    wire.meta(),
    wire.token("Enc"),
    wire.token("apsulation"),
    wire.token(" keeps"),
    wire.token(" state"),
    wire.token(" private"),
    wire.token("."),
    wire.token(" It"),
    wire.token(" exposes"),
    wire.token(" methods"),
    wire.token("[S1]"),
    wire.token(" and"),
    wire.token(" slides"),
    wire.token("[S2]"),
    wire.citations(CITATIONS_REAL_SHAPE),
    wire.done("answered"),
  ],
  // As recorded: a replace right after meta, with no token before it.
  refused_replace_only: [wire.meta(), wire.replace(REFUSAL_TEXT, "refused_by_model"), wire.done("refused_by_model")],
  // As recorded: Devanagari text, tokens cut between a letter and its vowel sign, the label glued to the word.
  answered_marathi: [wire.meta({ language: "mr" }), wire.token("ज"), wire.token("ावा"), wire.token(" ही"), wire.token(" भाषा"), wire.token(" आहे"), wire.token("[S1]"), wire.citations(CITATIONS_REAL_SHAPE.slice(0, 1)), wire.done("answered")],
  refused_by_model: [wire.meta(), wire.token("Props are inputs."), wire.token(" Nothing cited."), wire.replace(REFUSAL_TEXT, "refused_by_model"), wire.done("refused_by_model")],
  no_valid_citations: [wire.meta(), wire.token("Props are inputs."), wire.replace(REFUSAL_TEXT, "no_valid_citations"), wire.done("no_valid_citations")],
  fallback_retrieval_only: [wire.meta(), wire.token(FALLBACK_SENTENCE), wire.citations(), wire.done("fallback_retrieval_only")],
  budget_retrieval_only: [wire.meta(), wire.token(FALLBACK_SENTENCE), wire.citations(), wire.done("budget_retrieval_only")],
  truncated: [wire.meta(), wire.token("A long answer that"), wire.token(" stops here [S1]"), wire.citations(), wire.done("truncated")],
  schedule_answered: [wire.meta({ route: "schedule" }), wire.token("Your next lecture is Mathematics at 10:00."), wire.done("schedule_answered")],
  schedule_no_timetable: [wire.meta({ route: "schedule" }), wire.token("There is no timetable for your class yet."), wire.done("schedule_no_timetable")],
  clarify: [wire.meta({ route: "clarify" }), wire.token("Do you mean today or this week?"), wire.done("clarify")],
  unknown_outcome: [wire.meta(), wire.token("An answer."), wire.done("some_future_outcome")],
} satisfies Record<string, StreamScript>;

/** An error event after some text (partial) or before any (not partial). */
export function errorStream(code: string, partial: boolean): StreamScript {
  return partial ? [wire.meta(), wire.token("Props are"), wire.token(" inputs [S1]"), wire.error(code, true)] : [wire.meta(), wire.error(code, false)];
}

/** Every `error` code of contract section 5.2 and whether it comes with text. */
export const STREAM_ERROR_CODES: Array<{ code: string; partial: boolean }> = [
  { code: "schedule_unavailable", partial: false },
  { code: "answer_unavailable", partial: false },
  { code: "stream_interrupted", partial: true },
  { code: "internal_error", partial: false },
  { code: "search_unavailable", partial: false },
  { code: "search_busy", partial: false },
  { code: "search_timeout", partial: false },
];

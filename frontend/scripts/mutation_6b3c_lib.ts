// The table of the break-and-restore harness of step 6b-3c (run it with scripts/mutation_6b3c.ts). Every entry breaks one place of the
// PRODUCTION chat code that the real-stream replay is meant to guard; the suites below (the new replay suites only) must go red.
// The engine (refuses to start unless the unmutated suites are green, restores every file, checks its SHA-256) is runMatrix of
// mutation_6b15_lib.ts.
import type { Mutation } from "./mutation_6b15_lib.ts";

export const NODE_SUITES = [
  "src/features/chat/__tests__/real_fixture_guard.test.ts",
  "src/features/chat/__tests__/real_stream_contract.test.ts",
  "src/features/chat/__tests__/real_vs_fake_shape.test.ts",
] as const;
export const COMPONENT_SUITES = ["src/features/chat/__tests__/real_stream_page.test.tsx"] as const;

const C = "src/features/chat";

export const MUTATIONS: readonly Mutation[] = [
  { id: "M1", what: "a replace event no longer swaps the answer text", file: `${C}/turn/reducer.ts`, find: "        text: cut(event.data.text, MAX_ANSWER_CHARS),", replace: "        text: state.text," },
  { id: "M2", what: "the citations event is ignored", file: `${C}/turn/reducer.ts`, find: "      return { ...state, citations: event.data.items };", replace: "      return state;" },
  { id: "M3", what: "a multi-byte character split between two chunks is broken (the decoder stops streaming)", file: `${C}/sse/parseSse.ts`, find: "process(decoder.decode(chunk, { stream: true }), out);", replace: "process(decoder.decode(chunk, { stream: false }), out);" },
  { id: "M4", what: "a line that is cut between two chunks is dropped (a cut inside an event name)", file: `${C}/sse/parseSse.ts`, find: "      if (failed) return [];\n      const out: SseItem[] = [];", replace: '      if (failed) return [];\n      line = "";\n      const out: SseItem[] = [];' },
  { id: "M5", what: "the language of the stream is ignored (always English)", file: `${C}/turn/reducer.ts`, find: "language: normalizeLanguage(event.data.language),", replace: 'language: "en",' },
  { id: "M6", what: "the error text shown is the server message instead of our own table text", file: `${C}/stream/streamClient.ts`, find: 'finish({ kind: "server_error", error: mapChatStreamError(event.data.code), partial: event.data.partial });', replace: 'finish({ kind: "server_error", error: { ...mapChatStreamError(event.data.code), text: { en: event.data.message, mr: event.data.message } }, partial: event.data.partial });' },
  { id: "M7", what: "the internal_error text shows technical detail", file: `${C}/errors/chatErrorTexts.ts`, find: '  internal_error: {\n    en: "Something went wrong. Please try again later.",', replace: '  internal_error: {\n    en: "Internal server error (internal_error) in app/services/chat.py. Please try again later.",' },
  { id: "M8", what: "a stream error code is not mapped (every one reads as unknown)", file: `${C}/errors/chatErrors.ts`, find: "  if (typeof code === \"string\" && CODE_RE.test(code) && has(CHAT_ERROR_TABLE, code) && CHAT_ERROR_TABLE[code].stream) return build(code);", replace: '  if (typeof code === "string" && code === "no_such_code") return build(code);' },
  { id: "M9", what: "a retrieval-only answer has no notice", file: `${C}/turn/presentTurn.ts`, find: '      return "passages_only";', replace: "      return null;" },
  { id: "M10", what: "a schedule answer has no notice", file: `${C}/turn/presentTurn.ts`, find: '      return "schedule";', replace: "      return null;" },
  { id: "M11", what: "Ask again is never offered", file: `${C}/turn/presentTurn.ts`, find: 'askAgain: d.clientRequestId === "new" && d.send === "yes",', replace: "askAgain: false," },
  { id: "M12", what: "a [S1] label glued to the word before it is not a chip", file: `${C}/markdown/inline.ts`, find: "        const cite = citeAt(s, i, hi);\n        if (cite) {", replace: "        const cite = i > 0 && s.charCodeAt(i - 1) !== 32 ? null : citeAt(s, i, hi);\n        if (cite) {" },
  { id: "M13", what: "a slide source is shown as a page", file: `${C}/sources/location.ts`, find: 'const single = loc.kind === "page" ? "sources.page" : "sources.slide";', replace: 'const single = "sources.page";' },
];

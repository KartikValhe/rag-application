// Zod mirrors of the answer-stream events (docs/api/phase6.md section 4.2) and a validator that never logs.
// Unknown extra fields are tolerated (Zod drops them). Strings that the server may extend later
// (outcome, language, route) are kept as strings, with helpers that map them to the known set.
import { z } from "zod";

export const CitationSchema = z.object({
  label: z.string().min(1),
  document_title: z.string(),
  location_kind: z.string(),
  page_start: z.number().nullable(),
  page_end: z.number().nullable(),
  heading_path: z.string().nullable(),
  snippet: z.string(),
});

export const SseMetaSchema = z.object({
  message_id: z.string().min(1),
  user_message_id: z.string().min(1),
  route: z.string(),
  language: z.string(),
});

export const SseTokenSchema = z.object({ text: z.string() });

export const SseReplaceSchema = z.object({ text: z.string(), outcome: z.string() });

export const SseCitationsSchema = z.object({ items: z.array(CitationSchema) });

export const SseErrorSchema = z.object({ code: z.string(), message: z.string(), partial: z.boolean() });

export const SseDoneSchema = z.object({
  outcome: z.string(),
  partial: z.boolean(),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number(), estimated: z.boolean() }),
  latency_ms: z.object({ first_token: z.number(), total: z.number() }),
});

export type Citation = z.infer<typeof CitationSchema>;
export type SseMeta = z.infer<typeof SseMetaSchema>;
export type SseToken = z.infer<typeof SseTokenSchema>;
export type SseReplace = z.infer<typeof SseReplaceSchema>;
export type SseCitations = z.infer<typeof SseCitationsSchema>;
export type SseError = z.infer<typeof SseErrorSchema>;
export type SseDone = z.infer<typeof SseDoneSchema>;

export type ChatSseEvent =
  | { name: "meta"; data: SseMeta }
  | { name: "token"; data: SseToken }
  | { name: "replace"; data: SseReplace }
  | { name: "citations"; data: SseCitations }
  | { name: "error"; data: SseError }
  | { name: "done"; data: SseDone };

export type SseValidationError = { code: "schema_mismatch"; event: string };
export type SseValidation = { ok: true; event: ChatSseEvent } | { ok: false; error: SseValidationError };

const KNOWN_EVENT_NAMES = ["meta", "token", "replace", "citations", "error", "done"] as const;

function mismatch(name: string): SseValidation {
  // Only a known event name is repeated; nothing of the payload or of Zod's messages is kept.
  const known = (KNOWN_EVENT_NAMES as readonly string[]).includes(name) ? name : "unknown";
  return { ok: false, error: { code: "schema_mismatch", event: known } };
}

/** Validate one parsed event. Returns a result value. It never throws and never logs. */
export function validateSseEvent(name: string, data: unknown): SseValidation {
  switch (name) {
    case "meta": {
      const r = SseMetaSchema.safeParse(data);
      return r.success ? { ok: true, event: { name, data: r.data } } : mismatch(name);
    }
    case "token": {
      const r = SseTokenSchema.safeParse(data);
      return r.success ? { ok: true, event: { name, data: r.data } } : mismatch(name);
    }
    case "replace": {
      const r = SseReplaceSchema.safeParse(data);
      return r.success ? { ok: true, event: { name, data: r.data } } : mismatch(name);
    }
    case "citations": {
      const r = SseCitationsSchema.safeParse(data);
      return r.success ? { ok: true, event: { name, data: r.data } } : mismatch(name);
    }
    case "error": {
      const r = SseErrorSchema.safeParse(data);
      return r.success ? { ok: true, event: { name, data: r.data } } : mismatch(name);
    }
    case "done": {
      const r = SseDoneSchema.safeParse(data);
      return r.success ? { ok: true, event: { name, data: r.data } } : mismatch(name);
    }
    default:
      return mismatch(name);
  }
}

// Outcomes of docs/api/phase6.md section 4.5.
export const KNOWN_OUTCOMES = [
  "pending",
  "answered",
  "truncated",
  "not_found",
  "refused_by_model",
  "no_valid_citations",
  "fallback_retrieval_only",
  "budget_retrieval_only",
  "schedule_answered",
  "schedule_no_timetable",
  "clarify",
  "interrupted",
  "cancelled",
  "blocked_leak",
  "error",
] as const;
export type KnownOutcome = (typeof KNOWN_OUTCOMES)[number];
export type Outcome = KnownOutcome | "unknown";

const OUTCOME_SET: ReadonlySet<string> = new Set(KNOWN_OUTCOMES);

export function normalizeOutcome(value: string): Outcome {
  return OUTCOME_SET.has(value) ? (value as KnownOutcome) : "unknown";
}

export type ChatLanguage = "en" | "mr" | "hi" | "unknown";

export function normalizeLanguage(value: string): ChatLanguage {
  return value === "en" || value === "mr" || value === "hi" ? value : "unknown";
}

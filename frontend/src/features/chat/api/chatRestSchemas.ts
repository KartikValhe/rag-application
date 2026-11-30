// Zod schemas for the REST routes of docs/api/phase6.md (sections 3.1, 3.3 and 3.4).
// Zod objects drop unknown keys, so staff-only fields and ids the UI must not see can never pass through.
// The validator returns a result value. It never logs and never puts payload text in an error.
import { z } from "zod";
import { CitationSchema } from "./chatSchemas.ts";

const IdName = z.object({ id: z.string().min(1), name: z.string() });

/** Section 3.1. `subject` is nullable in the contract; v1 never creates a conversation without one. */
export const ConversationSchema = z.object({
  id: z.string().min(1),
  class: IdName,
  subject: IdName.nullable(),
  title: z.string().nullable(),
  created_at: z.string(),
  last_message_at: z.string(),
  message_count: z.number(),
});

export const ConversationListSchema = z.object({
  items: z.array(ConversationSchema),
  next_cursor: z.string().nullable(),
});

/** Section 3.4. */
export const FeedbackSchema = z.object({
  rating: z.enum(["up", "down"]),
  comment: z.string().nullable(),
  updated_at: z.string(),
});

/** Section 3.3. route, outcome and language stay strings (the server may add values); helpers in chatSchemas.ts map them. */
export const MessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  created_at: z.string(),
  route: z.string().nullable(),
  outcome: z.string().nullable(),
  language: z.string().nullable(),
  citations: z.array(CitationSchema),
  feedback: FeedbackSchema.nullable(),
  partial: z.boolean(),
});

export const MessageListSchema = z.object({
  items: z.array(MessageSchema),
  has_more: z.boolean(),
});

export type ConversationItem = z.infer<typeof ConversationSchema>;
export type ConversationListItem = z.infer<typeof ConversationListSchema>;
export type FeedbackItem = z.infer<typeof FeedbackSchema>;
export type MessageItem = z.infer<typeof MessageSchema>;
export type MessageListItem = z.infer<typeof MessageListSchema>;

export type ChatValidation<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: "schema_mismatch"; what: string } };

/** Parse a response. `what` is a fixed label chosen by the caller; nothing of the payload or of Zod's messages is kept. */
export function validateChatResponse<S extends z.ZodTypeAny>(schema: S, data: unknown, what: string): ChatValidation<z.infer<S>> {
  const r = schema.safeParse(data);
  return r.success ? { ok: true, data: r.data } : { ok: false, error: { code: "schema_mismatch", what } };
}

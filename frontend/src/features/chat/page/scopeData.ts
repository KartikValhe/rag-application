// The class list of the picker (step 6b-6): validation, and error mapping BEFORE React sees an error.
//
// Requirement from 6b-3a: an AxiosError carries the student's request (config.data) and the server's text. Every error leaves this
// file as a ChatQueryError that holds a ChatErrorInfo (a code, a kind, fixed texts from the table) and nothing else: no message,
// no cause, no response, no request. React state, the query cache and the error boundary never see the original, and there is nothing to print.
import { z } from "zod";
import { validateChatResponse } from "../api/chatRestSchemas.ts";
import { ChatSchemaError } from "../api/chatClientErrors.ts";
import { mapChatHttpError, type ChatErrorInfo } from "../errors/chatErrors.ts";

// What the picker needs of GET /me/classes. Zod drops every other field (the kind, a subject code).
const ScopeSubjectSchema = z.object({ id: z.string().min(1), name: z.string() });
const ScopeClassSchema = z.object({ id: z.string().min(1), name: z.string(), subjects: z.array(ScopeSubjectSchema) });
export const ScopeClassesSchema = z.array(ScopeClassSchema);

export type ScopeSubject = z.infer<typeof ScopeSubjectSchema>;
export type ScopeClass = z.infer<typeof ScopeClassSchema>;

/** The only error a chat query throws. Its message is fixed text; the mapped information is in `info`. */
export class ChatQueryError extends Error {
  readonly info: ChatErrorInfo;
  constructor(info: ChatErrorInfo) {
    super("chat_query_failed");
    this.name = "ChatQueryError";
    this.info = info;
  }
}

/** Loads and validates the class list. Never throws anything but a ChatQueryError. */
export async function loadScopeClasses(fetcher: () => Promise<unknown>): Promise<ScopeClass[]> {
  try {
    const raw = await fetcher();
    const result = validateChatResponse(ScopeClassesSchema, raw, "my_classes");
    if (!result.ok) throw new ChatSchemaError("my_classes");
    return result.data;
  } catch (err) {
    throw new ChatQueryError(mapChatHttpError(err));
  }
}

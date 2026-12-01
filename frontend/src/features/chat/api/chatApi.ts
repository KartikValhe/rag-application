// REST client for the chat routes of docs/api/phase6.md. Authentication and the tenant header come from
// the axios instance that is passed in (src/api/client.ts); nothing here touches tokens.
// The answer stream (POST .../messages) is a fetch call and lives in the stream client (step 6b-3);
// this file only builds its body (buildMessageBody) so the local checks live in one place.
import type { AxiosInstance } from "axios";
import type { z } from "zod";
import {
  ConversationSchema,
  ConversationListSchema,
  MessageListSchema,
  FeedbackSchema,
  validateChatResponse,
  type ConversationItem,
  type ConversationListItem,
  type MessageListItem,
  type FeedbackItem,
} from "./chatRestSchemas.ts";
import { ChatInputError, ChatSchemaError } from "./chatClientErrors.ts";

/** Section 3.2 and section 6: the question is 1 to 500 characters after cleaning. */
export const QUESTION_MAX_CHARS = 500;
/** Section 3.4 and section 6: the feedback comment is 0 to 500 characters after cleaning. */
export const FEEDBACK_COMMENT_MAX_CHARS = 500;
/** Section 2: `limit` is 1 to 50 on both list routes. */
export const LIST_LIMIT_MIN = 1;
export const LIST_LIMIT_MAX = 50;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CURSOR_CHARS = 1024;

function requireId(value: unknown): string {
  if (typeof value !== "string" || !UUID_RE.test(value)) throw new ChatInputError("invalid_request");
  return value;
}

function optionalLimit(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < LIST_LIMIT_MIN || value > LIST_LIMIT_MAX) {
    throw new ChatInputError("invalid_request");
  }
  return value;
}

function optionalCursor(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_CURSOR_CHARS) throw new ChatInputError("invalid_request");
  return value;
}

/** Characters as a person counts them (code points), not UTF-16 units. */
function charCount(text: string): number {
  return [...text].length;
}

function collapse(text: string): string {
  return String(text).replace(/\s+/gu, " ").trim();
}

/** The length the rule below counts: characters of the cleaned question. The composer's counter uses it, so there is one count. */
export function questionLength(text: string): number {
  return charCount(collapse(text));
}

/**
 * Section 3.2: trim and collapse white space like the server does, refuse an empty question, refuse more
 * than 500 characters. The server cleans a little more (control and zero-width characters) and stays the
 * authority: its 422 invalid_message or message_too_long is mapped by the error table.
 */
export function prepareQuestion(text: string): string {
  const cleaned = collapse(text);
  if (cleaned.length === 0) throw new ChatInputError("invalid_message");
  if (charCount(cleaned) > QUESTION_MAX_CHARS) throw new ChatInputError("message_too_long");
  return cleaned;
}

/** Section 3.2: the JSON body of POST .../messages. `clientRequestId` is chosen once per question (section 7). */
export function buildMessageBody(text: string, clientRequestId: string): { content: string; client_request_id: string } {
  const content = prepareQuestion(text);
  return { content, client_request_id: requireId(clientRequestId) };
}

/** Section 3.4: empty or blank becomes null (the server stores it as null too), more than 500 characters is refused. */
function prepareComment(comment: string | null | undefined): string | null {
  if (comment === undefined || comment === null) return null;
  const cleaned = collapse(comment);
  if (cleaned.length === 0) return null;
  if (charCount(cleaned) > FEEDBACK_COMMENT_MAX_CHARS) throw new ChatInputError("comment_too_long");
  return cleaned;
}

/** v1: class and subject are both required, so the type offers no null subject. */
export interface CreateConversationInput {
  class_id: string;
  subject_id: string;
}

export interface ListConversationsParams {
  class_id?: string;
  cursor?: string;
  limit?: number;
}

export interface ListMessagesParams {
  /** Id of the first (oldest) message already shown. */
  before?: string;
  limit?: number;
}

export interface FeedbackInput {
  rating: "up" | "down";
  comment?: string | null;
}

export function createChatApi(client: AxiosInstance) {
  async function parsed<S extends z.ZodTypeAny>(request: Promise<{ data: unknown }>, schema: S, what: string): Promise<z.infer<S>> {
    const response = await request;
    const result = validateChatResponse(schema, response.data, what);
    if (!result.ok) throw new ChatSchemaError(what);
    return result.data;
  }

  return {
    /** Contract 2 and 3.1: POST /chat/conversations, 201. The class and subject pair is fixed for the life of the conversation. */
    async createConversation(input: CreateConversationInput): Promise<ConversationItem> {
      const body = { class_id: requireId(input?.class_id), subject_id: requireId(input?.subject_id) };
      return parsed(client.post("/chat/conversations", body), ConversationSchema, "conversation");
    },

    /** Contract 2 and 3.1: GET /chat/conversations, own conversations, newest activity first. Pass next_cursor back unchanged. */
    async listConversations(params: ListConversationsParams = {}): Promise<ConversationListItem> {
      const query: Record<string, string | number> = {};
      if (params.class_id !== undefined) query.class_id = requireId(params.class_id);
      const cursor = optionalCursor(params.cursor);
      if (cursor !== undefined) query.cursor = cursor;
      const limit = optionalLimit(params.limit);
      if (limit !== undefined) query.limit = limit;
      return parsed(client.get("/chat/conversations", { params: query }), ConversationListSchema, "conversation_list");
    },

    /** Contract 2 and 3.1: GET /chat/conversations/{conversation_id}. A 404 is the same for "missing" and "not yours". */
    async getConversation(conversationId: string): Promise<ConversationItem> {
      const id = requireId(conversationId);
      return parsed(client.get(`/chat/conversations/${id}`), ConversationSchema, "conversation");
    },

    /** Contract 2: DELETE /chat/conversations/{conversation_id}, 204. A hard delete: messages, citations and feedback go too. */
    async deleteConversation(conversationId: string): Promise<void> {
      const id = requireId(conversationId);
      await client.delete(`/chat/conversations/${id}`);
    },

    /**
     * Contract 2 and 3.3: GET /chat/conversations/{conversation_id}/messages. A page is oldest first.
     * For older messages pass the id of the first item as `before`. A 404 here can also mean the class
     * or subject left the caller's read scope (section 11.5): treat it as not found and do not retry.
     */
    async listMessages(conversationId: string, params: ListMessagesParams = {}): Promise<MessageListItem> {
      const id = requireId(conversationId);
      const query: Record<string, string | number> = {};
      if (params.before !== undefined) query.before = requireId(params.before);
      const limit = optionalLimit(params.limit);
      if (limit !== undefined) query.limit = limit;
      return parsed(client.get(`/chat/conversations/${id}/messages`, { params: query }), MessageListSchema, "message_list");
    },

    /** Contract 2 and 3.4: PUT /chat/messages/{message_id}/feedback, 200, an upsert. Comment at most 500 characters. */
    async putFeedback(messageId: string, input: FeedbackInput): Promise<FeedbackItem> {
      const id = requireId(messageId);
      if (input?.rating !== "up" && input?.rating !== "down") throw new ChatInputError("invalid_request");
      const body = { rating: input.rating, comment: prepareComment(input.comment) };
      return parsed(client.put(`/chat/messages/${id}/feedback`, body), FeedbackSchema, "feedback");
    },

    /** Contract 2: DELETE /chat/messages/{message_id}/feedback, 204 (also when there was no rating). */
    async deleteFeedback(messageId: string): Promise<void> {
      const id = requireId(messageId);
      await client.delete(`/chat/messages/${id}/feedback`);
    },
  };
}

export type ChatApi = ReturnType<typeof createChatApi>;

/** The calls of the history, the stored chat, delete and feedback (step 6b-10). The pages work against this seam; tests pass a fake. */
export type ChatRestApi = Pick<ChatApi, "listConversations" | "getConversation" | "deleteConversation" | "putFeedback">;

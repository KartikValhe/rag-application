// Shared data for the 6b-10 tests (history, stored chats, delete, feedback). Not a test file (no .test suffix).
// Plain TypeScript, no JSX, so node:test and Vitest can both use it. Special characters are built from code points.
import type { ConversationItem, MessageItem, MessageListItem, FeedbackItem } from "../api/chatRestSchemas.ts";
import type { ChatRestApi } from "../api/chatApi.ts";
import { CONVERSATION_ID } from "./streamHarness.ts";

export const CONV_1 = CONVERSATION_ID;
export const CONV_2 = "7a94fb23-8299-4628-a686-20fbb42514ce";
export const CONV_3 = "8b05fb23-8299-4628-a686-20fbb42514cf";
export const CLASS_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const SUBJECT_ID = "11111111-1111-4111-8111-111111111111";

const ch = (code: number): string => String.fromCharCode(code);

/** Student text that tries to become markup, a link, an image, maths, an attribute or an unseen character. */
export const HOSTILE_CHAT_TITLE = `<img src=x onerror="alert(1)"> **bold** [t](javascript:alert(1)) ![pixel](https://evil.example/p.png) $$x^2$$ <script>alert(2)</script> ${ch(0x202e)}rtl${ch(0)}${ch(7)}end`;
export const HOSTILE_PIECES = ["javascript", "evil.example", "onerror", "alert(", "<img", "<script", "pixel", "**bold**", "x^2"];
export const DEVANAGARI_TITLE = "विद्यार्थ्यांसाठी प्रश्नोत्तरे आणि समीकरणाच्या सिद्धांताबद्दल माहिती";
export const LONG_TITLE = "a-very-long-title-without-spaces-".repeat(12);
export const SENTINEL = "SERVER-SENTINEL-must-not-be-shown";

export function conversation(id: string, over: Partial<ConversationItem> = {}): ConversationItem {
  return {
    id,
    class: { id: CLASS_ID, name: "Class 10A" },
    subject: { id: SUBJECT_ID, name: "Mathematics" },
    title: "what is a prop in react",
    created_at: "2026-11-29T13:16:12.897229Z",
    last_message_at: "2026-11-29T13:16:14.952791Z",
    message_count: 2,
    ...over,
  };
}

export function question(id: string, content = "what is a prop in react"): MessageItem {
  return { id, role: "user", content, created_at: "2026-11-29T13:16:14.123661Z", route: null, outcome: null, language: null, citations: [], feedback: null, partial: false };
}

export function answer(id: string, over: Partial<MessageItem> = {}): MessageItem {
  return {
    id,
    role: "assistant",
    content: "A prop is an input [S1].",
    created_at: "2026-11-29T13:16:14.171541Z",
    route: "rag",
    outcome: "answered",
    language: "en",
    citations: [
      { label: "S1", document_title: "Intro to React", location_kind: "page", page_start: 3, page_end: 3, heading_path: "Components > Props", snippet: "A prop is an input that a parent component passes." },
    ],
    feedback: null,
    partial: false,
    ...over,
  } as MessageItem;
}

export const messagePage = (items: MessageItem[], has_more = false): MessageListItem => ({ items, has_more });

/** A stable fake uuid: `uid(1)` is always the same string, in the right shape. */
export const uid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export interface FakeRestApi extends ChatRestApi {
  calls: {
    list: Array<{ cursor?: string; limit?: number }>;
    get: string[];
    del: string[];
    put: Array<{ id: string; rating: string; comment: string | null | undefined }>;
  };
  /** Replace what a route does. Each takes the call and returns the result or throws. */
  on: {
    list?: (params: { cursor?: string; limit?: number }) => Promise<{ items: ConversationItem[]; next_cursor: string | null }>;
    get?: (id: string) => Promise<ConversationItem>;
    del?: (id: string) => Promise<void>;
    put?: (id: string, input: { rating: "up" | "down"; comment?: string | null }) => Promise<FeedbackItem>;
  };
}

/** An axios-like rejection whose body and request carry the sentinel: nothing of it may reach the screen. */
export const axiosError = (status: number, code: string | null = null, extra: Record<string, unknown> = {}) => ({
  isAxiosError: true,
  name: "AxiosError",
  message: SENTINEL,
  config: { data: JSON.stringify({ content: `${SENTINEL}-QUESTION` }), headers: { Authorization: `Bearer ${SENTINEL}-TOKEN` } },
  response: { status, data: { detail: code ? { code, message: SENTINEL, ...extra } : SENTINEL }, headers: {} },
});

export function makeFakeRestApi(defaults: { conversations?: ConversationItem[] } = {}): FakeRestApi {
  const all = defaults.conversations ?? [];
  const api: FakeRestApi = {
    calls: { list: [], get: [], del: [], put: [] },
    on: {},
    async listConversations(params = {}) {
      api.calls.list.push({ cursor: params.cursor, limit: params.limit });
      if (api.on.list) return api.on.list(params);
      const size = params.limit ?? 20;
      const start = params.cursor ? Number(params.cursor) : 0;
      const items = all.slice(start, start + size);
      const end = start + items.length;
      return { items, next_cursor: end < all.length ? String(end) : null };
    },
    async getConversation(id) {
      api.calls.get.push(id);
      if (api.on.get) return api.on.get(id);
      const found = all.find((c) => c.id === id);
      if (!found) throw axiosError(404, "not_found");
      return found;
    },
    async deleteConversation(id) {
      api.calls.del.push(id);
      if (api.on.del) return api.on.del(id);
    },
    async putFeedback(id, input) {
      api.calls.put.push({ id, rating: input.rating, comment: input.comment });
      if (api.on.put) return api.on.put(id, input);
      return { rating: input.rating, comment: input.comment ?? null, updated_at: "2026-12-01T10:00:00Z" };
    },
  };
  return api;
}

/** Many conversations, newest first. */
export function manyConversations(count: number): ConversationItem[] {
  return Array.from({ length: count }, (_, i) => conversation(uid(i + 1), { title: `Chat number ${i + 1}` }));
}

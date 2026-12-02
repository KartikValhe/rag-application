// Mount helper of the 6b-10 page tests: the chat page with the REAL turn controller (real stream client over a fake fetch, manual clock),
// a fake REST api for the list, the detail, delete and feedback, and stored messages per conversation. Not a test file (no .test suffix).
// vi.mock calls cannot live here: each test file declares its own mocks for branding and theme.
import type { QueryClient } from "@tanstack/react-query";
import { createUseChatTurnController } from "../controller/ChatTurnController";
import type { ConversationItem, MessageListItem } from "../api/chatRestSchemas";
import { renderChatPage } from "./pageHarness";
import { makeTurnRig, type TurnRig } from "./turnRig";
import type { Responder } from "./streamHarness";
import { axiosError, makeFakeRestApi, type FakeRestApi } from "./historyFixtures";

type StoredReply = MessageListItem | { reject: unknown } | ((params: { limit?: number; before?: string }) => Promise<MessageListItem>);

export interface MountOptions {
  route?: string;
  userId?: string;
  conversations?: ConversationItem[];
  /** The stored messages of each conversation. A list is a script of replies, one per call (the last repeats). */
  messages?: Record<string, StoredReply | StoredReply[]>;
  responders?: Responder[];
  api?: FakeRestApi;
  client?: QueryClient;
  classes?: unknown;
  roles?: string[];
  preview?: boolean;
}

export interface Mounted extends ReturnType<typeof renderChatPage> {
  rig: TurnRig;
  api: FakeRestApi;
}

export function mountChat(options: MountOptions = {}): Mounted {
  const api = options.api ?? makeFakeRestApi({ conversations: options.conversations ?? [] });
  const counters = new Map<string, number>();
  const rig = makeTurnRig({
    responders: options.responders ?? [],
    listMessages: async (conversationId, params) => {
      const entry = options.messages?.[conversationId];
      if (entry === undefined) throw axiosError(404, "not_found");
      const list = Array.isArray(entry) ? entry : [entry];
      const n = counters.get(conversationId) ?? 0;
      counters.set(conversationId, n + 1);
      const reply = list[Math.min(n, list.length - 1)];
      if (typeof reply === "function") return reply(params);
      if ("reject" in reply) throw reply.reject;
      return reply;
    },
  });
  const useController = createUseChatTurnController(rig.deps);
  const utils = renderChatPage({ useController, api, route: options.route, userId: options.userId, client: options.client, classes: options.classes, roles: options.roles, preview: options.preview });
  return { ...utils, rig, api };
}

// Production wiring of the turn controller (step 6b-7): the real conversation create, the real stream client, a random id and the
// browser's animation frame. This is the only file that connects the controller to the network layer; the logic is in
// controller/chatTurnStore.ts, which is tested without any of this.
import { apiClient } from "@/api/client";
import { createChatApi } from "../api/chatApi.ts";
import type { ChatTurnDeps } from "../controller/chatTurnStore.ts";
import { newClientRequestId, startChatTurn } from "./streamClientBinding.ts";

const chatApi = createChatApi(apiClient);

export const productionTurnDeps: ChatTurnDeps = {
  createConversation: (input) => chatApi.createConversation(input),
  startTurn: startChatTurn,
  newId: newClientRequestId,
  // The stored messages of a conversation (contract 3.3), for the polling of step 6b-9. The existing call; no new route.
  listMessages: (conversationId, params) => chatApi.listMessages(conversationId, params),
  // Wall-clock time and the browser's timers: the countdown is an end timestamp read against this clock.
  clock: { now: () => Date.now() },
  timers: {
    setTimeout: (callback, ms) => window.setTimeout(callback, ms),
    clearTimeout: (handle) => window.clearTimeout(handle as number),
  },
  frames: {
    request: (cb) => window.requestAnimationFrame(() => cb()),
    cancel: (handle) => window.cancelAnimationFrame(handle as number),
  },
};

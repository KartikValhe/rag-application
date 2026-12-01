// Production wiring of the chat REST calls (step 6b-10): the history list, the detail of one conversation, delete and feedback.
// This is the only file besides stream/chatTurnBinding.ts that connects the chat to the network layer; the pages work against the
// ChatRestApi seam (api/chatApi.ts), so tests pass a fake.
import { apiClient } from "@/api/client";
import { createChatApi, type ChatRestApi } from "./chatApi.ts";

export const productionChatApi: ChatRestApi = createChatApi(apiClient);

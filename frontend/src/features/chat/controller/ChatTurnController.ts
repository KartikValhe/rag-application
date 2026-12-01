// The hook behind the chat page's controller (steps 6b-6 and 6b-7).
//
// The page works against the ChatTurnController interface (controller/types.ts). This file builds it from a turn store
// (chatTurnStore.ts): one store per signed-in user, a subscription that re-renders the page when the store publishes (at most once per
// animation frame while tokens arrive), and the two ways a store ends: the page is left (dispose, which aborts the stream) and the
// session ends (logout or a different person, which resets it).
//
// There is exactly one controller: this one. A test builds its own hook with createUseChatTurnController and fake dependencies; the
// production hook below always uses the production dependencies (stream/chatTurnBinding.ts).
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useAuth } from "@/features/auth/AuthContext";
import { chatSession } from "../session/chatSession.ts";
import { productionTurnDeps } from "../stream/chatTurnBinding.ts";
import { createChatTurnStore, type ChatTurnDeps } from "./chatTurnStore.ts";
import type { ChatScope, ChatTurnController } from "./types.ts";

export type { ChatScope, ChatTurnController, ChatTurnView } from "./types.ts";

export function createUseChatTurnController(deps: ChatTurnDeps): (scope: ChatScope | null) => ChatTurnController {
  return function useChatTurnController(scope: ChatScope | null): ChatTurnController {
    const { user } = useAuth();
    const userId = user?.id ?? null;
    // A different person gets a different store: nothing of the first one's chat can reach the second.
    const store = useMemo(() => createChatTurnStore(deps), [userId]);

    useEffect(() => {
      store.attach();
      const stopListening = chatSession.onEnd(() => store.reset());
      return () => {
        stopListening();
        store.dispose();
      };
    }, [store]);

    const scopeRef = useRef<ChatScope | null>(scope);
    useEffect(() => {
      scopeRef.current = scope;
    }, [scope]);

    // The tab is visible again (a sleeping tab, a phone that was locked): the countdown reads the clock at once and a pending poll
    // runs now instead of waiting for its slot.
    useEffect(() => {
      const onVisible = () => {
        if (document.visibilityState === "visible") store.resume();
      };
      document.addEventListener("visibilitychange", onVisible);
      return () => document.removeEventListener("visibilitychange", onVisible);
    }, [store]);

    const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

    return useMemo<ChatTurnController>(
      () => ({
        state: snap.state,
        turns: snap.turns,
        presentation: snap.presentation,
        conversationStarted: snap.conversationStarted,
        wait: snap.wait,
        polling: snap.polling,
        conversationId: snap.conversationId,
        stored: snap.stored,
        open: (id) => store.open(id),
        retryOpen: () => store.retryOpen(),
        loadEarlier: () => store.loadEarlier(),
        newChat: () => store.newChat(),
        send: (question) => store.send(question, scopeRef.current),
        stop: () => store.stop(),
        retry: () => store.retry(scopeRef.current),
        askAgain: () => store.askAgain(scopeRef.current),
      }),
      [snap, store],
    );
  };
}

/** The controller the page uses by default. */
export const useChatTurnController = createUseChatTurnController(productionTurnDeps);

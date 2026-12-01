// The data hooks of the history, the stored chat and delete (step 6b-10).
//
// Every query key carries the user id (page/chatKeys.ts). Every error is turned into a ChatQueryError that holds a code and fixed
// texts BEFORE it reaches React state or the query cache (page/scopeData.ts, requirement of 6b-3a): the raw error carries the
// request and the server's words. Nothing here is written to browser storage, and nothing is logged.
import { useCallback, useRef, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import type { ChatRestApi } from "../api/chatApi";
import type { ConversationItem, ConversationListItem } from "../api/chatRestSchemas";
import { mapChatHttpError, type ChatErrorInfo } from "../errors/chatErrors";
import { ChatQueryError } from "../page/scopeData";
import { chatKeys } from "../page/chatKeys";
import { HISTORY_MAX_ROWS, HISTORY_PAGE_SIZE, isConversationId, nextHistoryCursor } from "./historyData";

async function mapped<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw new ChatQueryError(mapChatHttpError(err));
  }
}

const infoOf = (error: unknown): ChatErrorInfo | null => (error instanceof ChatQueryError ? error.info : null);

export interface ConversationList {
  rows: ConversationItem[];
  isLoading: boolean;
  /** Already mapped: a code and fixed texts, never server text. */
  error: ChatErrorInfo | null;
  hasMore: boolean;
  loadingMore: boolean;
  /** The overall cap is reached and the server has more: the screen says so and asks no more. */
  capped: boolean;
  loadMore: () => void;
  /** Try again: the next page when rows are shown, else the first. */
  retry: () => void;
}

/** The student's chats, newest first, one page at a time up to the overall cap. Asks nothing while `enabled` is false. */
export function useConversationList(api: Pick<ChatRestApi, "listConversations">, userId: string | null, enabled: boolean): ConversationList {
  const query = useInfiniteQuery<ConversationListItem, Error, InfiniteData<ConversationListItem, string | undefined>, ReturnType<typeof chatKeys.conversations>, string | undefined>({
    queryKey: chatKeys.conversations(userId ?? "signed-out"),
    queryFn: ({ pageParam }) => mapped(() => api.listConversations({ cursor: pageParam, limit: HISTORY_PAGE_SIZE })),
    initialPageParam: undefined,
    getNextPageParam: (last, all) => nextHistoryCursor(last.next_cursor, all.reduce((n, page) => n + page.items.length, 0)) ?? undefined,
    enabled: enabled && userId !== null && userId.length > 0,
    retry: false,
  });
  const pages = query.data?.pages ?? [];
  const rows = pages.flatMap((page) => page.items);
  const last = pages[pages.length - 1];
  return {
    rows,
    isLoading: query.isPending,
    error: infoOf(query.error),
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    capped: rows.length >= HISTORY_MAX_ROWS && last !== undefined && last.next_cursor !== null,
    loadMore: () => {
      void query.fetchNextPage();
    },
    retry: () => {
      void (rows.length > 0 ? query.fetchNextPage() : query.refetch());
    },
  };
}

export interface ConversationDetail {
  conversation: ConversationItem | undefined;
  isLoading: boolean;
  error: ChatErrorInfo | null;
  refetch: () => void;
}

/** The class and subject of one stored conversation. Asks nothing for an id that is not a uuid. */
export function useConversationDetail(api: Pick<ChatRestApi, "getConversation">, userId: string | null, conversationId: string | undefined): ConversationDetail {
  const valid = conversationId !== undefined && isConversationId(conversationId);
  const query = useQuery({
    queryKey: chatKeys.conversation(userId ?? "signed-out", valid ? conversationId : "none"),
    queryFn: () => mapped(() => api.getConversation(conversationId as string)),
    enabled: valid && userId !== null && userId.length > 0,
    retry: false,
  });
  return {
    conversation: query.data,
    isLoading: valid && query.isPending,
    error: infoOf(query.error),
    refetch: () => {
      void query.refetch();
    },
  };
}

export interface DeleteFlow {
  /** The conversation the dialog asks about, or null when it is closed. */
  target: string | null;
  pending: boolean;
  /** Mapped error of a failed delete (the dialog stays open and shows it). */
  error: ChatErrorInfo | null;
  ask: (conversationId: string) => void;
  cancel: () => void;
  confirm: () => void;
}

/**
 * The delete flow (step 6b-10): ask first, then call the server, and only when the server says yes remove the row from the list and
 * the cached data of that conversation. Never optimistic: a failure keeps everything and shows the mapped error.
 */
export function useDeleteFlow(api: Pick<ChatRestApi, "deleteConversation">, userId: string | null, onDeleted: (conversationId: string) => void): DeleteFlow {
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ChatErrorInfo | null>(null);
  const inFlight = useRef(false);

  const ask = useCallback((conversationId: string) => {
    if (inFlight.current) return;
    setError(null);
    setTarget(conversationId);
  }, []);

  const cancel = useCallback(() => {
    if (inFlight.current) return;
    setError(null);
    setTarget(null);
  }, []);

  const confirm = useCallback(() => {
    const id = target;
    if (id === null || userId === null || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError(null);
    api
      .deleteConversation(id)
      .then(() => {
        queryClient.setQueryData<InfiniteData<ConversationListItem, string | undefined>>(chatKeys.conversations(userId), (old) =>
          old === undefined ? old : { ...old, pages: old.pages.map((page) => ({ ...page, items: page.items.filter((row) => row.id !== id) })) },
        );
        queryClient.removeQueries({ queryKey: chatKeys.conversation(userId, id) });
        setTarget(null);
        onDeleted(id);
      })
      .catch((err: unknown) => {
        // Mapped at once; the raw error (it carries the request) is dropped.
        setError(mapChatHttpError(err));
      })
      .finally(() => {
        inFlight.current = false;
        setPending(false);
      });
  }, [api, onDeleted, queryClient, target, userId]);

  return { target, pending, error, ask, cancel, confirm };
}

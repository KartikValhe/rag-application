import { useQuery } from "@tanstack/react-query";
import { academicApi } from "@/features/academic/api/academicApi";
import { chatKeys } from "./chatKeys";
import { loadScopeClasses, ChatQueryError, type ScopeClass } from "./scopeData";
import type { ChatErrorInfo } from "../errors/chatErrors";

export interface ScopeClassesResult {
  classes: ScopeClass[] | undefined;
  isLoading: boolean;
  /** Already mapped: a code and fixed texts, never server text. */
  error: ChatErrorInfo | null;
  refetch: () => void;
}

// The classes and subjects of the signed-in user (the existing GET /me/classes), under a key that carries the user id.
// No retry here: the page shows the mapped error with a "Try again" button instead.
export function useScopeClasses(userId: string | null): ScopeClassesResult {
  const query = useQuery({
    // With no user the query is disabled and never holds data; the placeholder only keeps the key valid.
    queryKey: chatKeys.scopeClasses(userId ?? "signed-out"),
    queryFn: () => loadScopeClasses(() => academicApi.getMyClasses()),
    enabled: userId !== null && userId.length > 0,
    retry: false,
  });
  const error = query.error instanceof ChatQueryError ? query.error.info : null;
  return {
    classes: query.data,
    // Pending also covers a query that is waiting for a user id, so the page never shows "no classes" before it knows.
    isLoading: query.isPending,
    error,
    refetch: () => {
      void query.refetch();
    },
  };
}

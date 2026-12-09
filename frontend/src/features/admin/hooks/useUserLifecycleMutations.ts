import { useMutation, useQueryClient } from "@tanstack/react-query";
import { adminApi } from "@/api/admin";
import type { UserListResponse } from "@/api/types";

/** The query key of the Users Directory list. */
export const ADMIN_USERS_KEY = ["adminUsers"] as const;

/**
 * Activate, deactivate and delete a user of the tenant (docs/api/phase4.md section 7).
 * All three refresh the user list afterwards. A failed call refreshes it too, because a refusal such as
 * user_not_found or user_deleted means the row on screen is out of date.
 */
export function useUserLifecycleMutations() {
  const queryClient = useQueryClient();

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ADMIN_USERS_KEY });
    // A rejected registrant can be activated, and a user can leave the approvals list the same way.
    void queryClient.invalidateQueries({ queryKey: ["pendingApprovals"] });
  };

  const deactivate = useMutation({
    mutationFn: (userId: string) => adminApi.deactivateUser(userId),
    onSettled: refresh,
  });

  const activate = useMutation({
    mutationFn: (userId: string) => adminApi.activateUser(userId),
    onSettled: refresh,
  });

  const remove = useMutation({
    mutationFn: (userId: string) => adminApi.deleteUser(userId),
    onSuccess: (_data, userId) => {
      // Take the row out of the cached list at once, so no stale row waits for the refresh to come back.
      queryClient.setQueriesData<UserListResponse>({ queryKey: ADMIN_USERS_KEY }, (old) =>
        old
          ? { ...old, items: old.items.filter((u) => u.id !== userId), total: Math.max(0, old.total - 1) }
          : old
      );
    },
    onSettled: refresh,
  });

  return { activate, deactivate, remove };
}

export type UserLifecycleMutations = ReturnType<typeof useUserLifecycleMutations>;

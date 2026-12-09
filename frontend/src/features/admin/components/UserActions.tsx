import React from "react";
import { Button } from "@/components/ui";
import { Can } from "@/components/auth/Can";
import type { User } from "@/api/types";

export type UserAction = "activate" | "deactivate" | "delete";

/** Which lifecycle actions a user in this status can be given. Pending users have none here; deleted users are not listed. */
export function actionsForStatus(status: User["status"]): UserAction[] {
  if (status === "active") return ["deactivate", "delete"];
  if (status === "deactivated") return ["activate", "delete"];
  return [];
}

const LABELS: Record<UserAction, string> = {
  activate: "Activate",
  deactivate: "Deactivate",
  delete: "Delete",
};

const BUTTON_CLASS = "min-h-[44px] px-3 w-full md:w-auto";

interface UserActionsProps {
  user: User;
  /** The signed-in admin. Their own row never offers Deactivate or Delete. */
  currentUserId: string | undefined;
  onAction: (action: UserAction, user: User) => void;
}

/** The Actions cell of the Users Directory. Always visible (no hover), wraps on a phone. */
export const UserActions: React.FC<UserActionsProps> = ({ user, currentUserId, onAction }) => {
  const isSelf = currentUserId !== undefined && user.id === currentUserId;
  const actions = isSelf ? [] : actionsForStatus(user.status);

  return (
    <Can permission="user:manage">
      {isSelf ? (
        <span className="text-xs text-text-muted">This is you</span>
      ) : actions.length > 0 ? (
        <div className="flex flex-col md:flex-row md:flex-wrap md:justify-end gap-2 w-full">
          {actions.map((action) => (
            <Button
              key={action}
              size="sm"
              variant={action === "delete" ? "danger" : action === "activate" ? "outline" : "ghost"}
              className={action === "deactivate" ? `${BUTTON_CLASS} text-danger hover:bg-danger-surface` : BUTTON_CLASS}
              aria-label={`${LABELS[action]} ${user.full_name}`}
              onClick={() => onAction(action, user)}
            >
              {LABELS[action]}
            </Button>
          ))}
        </div>
      ) : null}
    </Can>
  );
};

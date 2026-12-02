import React, { useId } from "react";
import { Link } from "react-router-dom";
import { Trash2 } from "lucide-react";
import type { ConversationItem } from "../api/chatRestSchemas";
import { useChatLabels } from "../i18n/useChatLabels";
import { CHAT_PATH } from "../page/chatPaths";
import { formatChatDate } from "./historyData";

export interface ConversationRowProps {
  conversation: ConversationItem;
  /** Delete is offered only for a chat that has no turn running. */
  canDelete: boolean;
  onDelete: (conversationId: string) => void;
  /** The address of the chat page the row opens under: /chat, or /preview/chat in the preview. */
  basePath?: string;
}

// One chat of the history list (step 6b-10). The title is the student's own first question: it is UNTRUSTED text, shown as ONE plain
// text node, clamped, and never put in an attribute, a tooltip, an address or the document title. The link holds the id only. The
// delete button is named by the label and described by a reference to the title element (an id), not by a copy of the title.
export const ConversationRow: React.FC<ConversationRowProps> = ({ conversation, canDelete, onDelete, basePath = CHAT_PATH }) => {
  const { t, language } = useChatLabels();
  const titleId = useId();
  const date = formatChatDate(conversation.last_message_at, language);
  return (
    <li data-testid="history-row" className="flex items-stretch gap-1 border-b border-border-subtle">
      <Link
        to={`${basePath}/${conversation.id}`}
        className="block min-h-[44px] min-w-0 flex-1 px-3 py-2 hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <span id={titleId} data-testid="history-title" className="block line-clamp-2 font-medium text-text [overflow-wrap:anywhere]">
          {conversation.title ?? t("history.untitled")}
        </span>
        <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-text-muted">
          <span className="[overflow-wrap:anywhere]">{conversation.class.name}</span>
          <span className="[overflow-wrap:anywhere]">{conversation.subject?.name ?? t("scope.subject.all")}</span>
          <span>{date}</span>
        </span>
      </Link>
      {canDelete ? (
        <button
          type="button"
          aria-describedby={titleId}
          className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md text-text-muted hover:bg-surface-hover hover:text-danger focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          onClick={() => onDelete(conversation.id)}
        >
          <Trash2 className="h-5 w-5" aria-hidden="true" />
          <span className="sr-only">{t("delete.action")}</span>
        </button>
      ) : null}
    </li>
  );
};

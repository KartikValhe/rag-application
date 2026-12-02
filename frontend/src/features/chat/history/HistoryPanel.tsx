import React, { useEffect, useId, useRef } from "react";
import { Link } from "react-router-dom";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import type { ChatRestApi } from "../api/chatApi";
import { useChatLabels } from "../i18n/useChatLabels";
import { CHAT_PATH } from "../page/chatPaths";
import { ConversationRow } from "./ConversationRow";
import { HISTORY_MAX_ROWS } from "./historyData";
import { useConversationList } from "./useHistory";

export interface HistoryPanelProps {
  api: Pick<ChatRestApi, "listConversations">;
  userId: string | null;
  /** The conversation that has a turn running (or a stored answer being looked for): its row offers no delete. */
  busyConversationId: string | null;
  onClose: () => void;
  onNewChat: (event: React.MouseEvent) => void;
  onDelete: (conversationId: string) => void;
  /** The address of the chat page: /chat, or /preview/chat in the preview (6b-12a). */
  basePath?: string;
}

const LINK_CLASS = "btn btn-outline min-h-[44px] inline-flex items-center justify-center";

// The history of the student's chats (step 6b-10). On a wide screen (lg, 1024 px and up, since 6b-13) it is a column beside the chat; on a narrow one it takes the whole
// width and the chat area is hidden, with a visible Back control (so there is no overlay that fights the keyboard). It asks the
// server only when it is shown. Newest first, one page at a time up to a fixed cap; loading, empty and error states; every error text
// comes from the error table. Rows: ConversationRow.
export const HistoryPanel: React.FC<HistoryPanelProps> = ({ api, userId, busyConversationId, onClose, onNewChat, onDelete, basePath = CHAT_PATH }) => {
  const { t, errorText } = useChatLabels();
  const list = useConversationList(api, userId, true);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const previousCount = useRef(list.rows.length);

  // A row that was deleted takes the focus with it: it goes to the heading of the list, so it never falls to the page.
  useEffect(() => {
    if (list.rows.length < previousCount.current && (document.activeElement === document.body || document.activeElement === null)) headingRef.current?.focus();
    previousCount.current = list.rows.length;
  }, [list.rows.length]);

  const failure = list.error ? (
    <div className="space-y-3 px-4 py-3">
      <Alert variant="danger">{errorText(list.error.text, list.error.retryAfterSeconds)}</Alert>
      <Button type="button" variant="outline" className="min-h-[44px]" onClick={list.retry}>
        {t("error.retry")}
      </Button>
    </div>
  ) : null;

  let body: React.ReactNode;
  if (list.isLoading) {
    body = (
      <div aria-busy="true" className="space-y-3 px-4 py-3">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
        <span className="sr-only">{t("state.loading")}</span>
      </div>
    );
  } else if (list.rows.length === 0) {
    body = failure ?? <p className="px-4 py-6 text-center text-sm text-text-muted">{t("history.empty")}</p>;
  } else {
    body = (
      <>
        <ul aria-label={t("aria.history.list")} className="min-h-0">
          {list.rows.map((row) => (
            <ConversationRow key={row.id} conversation={row} canDelete={row.id !== busyConversationId} onDelete={onDelete} basePath={basePath} />
          ))}
        </ul>
        {failure}
        {list.hasMore ? (
          <div className="px-4 py-3">
            <Button type="button" variant="outline" className="min-h-[44px] w-full" isLoading={list.loadingMore} onClick={list.loadMore}>
              {t("history.more")}
            </Button>
          </div>
        ) : null}
        {list.capped ? <p className="px-4 py-3 text-xs text-text-muted">{t("history.capped", { n: HISTORY_MAX_ROWS })}</p> : null}
      </>
    );
  }

  return (
    <section data-testid="history-panel" aria-labelledby={headingId} className="flex min-h-0 w-full flex-1 flex-col lg:w-80 lg:flex-none lg:shrink-0 lg:border-r lg:border-border">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-base font-semibold text-text focus:outline-none">
          {t("history.title")}
        </h2>
        <div className="flex flex-wrap gap-2">
          <Link to={basePath} className={LINK_CLASS} onClick={onNewChat}>
            {t("chat.new")}
          </Link>
          <Button type="button" variant="outline" className="min-h-[44px] lg:hidden" onClick={onClose}>
            {t("history.back")}
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">{body}</div>
    </section>
  );
};

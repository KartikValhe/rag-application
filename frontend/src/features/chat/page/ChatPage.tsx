import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { AppShell } from "@/components/layout/AppShell";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/utils/cn";
import { useAuth } from "@/features/auth/AuthContext";
import { STUDENT_HOME_PATH, landingPath } from "@/features/auth/landing";
import type { ChatRestApi } from "../api/chatApi";
import { productionChatApi } from "../api/chatApiBinding";
import { LanguageSwitch } from "../components/LanguageSwitch";
import { DeleteDialog } from "../history/DeleteDialog";
import { HistoryPanel } from "../history/HistoryPanel";
import { isConversationId } from "../history/historyData";
import { useConversationDetail, useDeleteFlow } from "../history/useHistory";
import { useChatLabels } from "../i18n/useChatLabels";
import type { ChatErrorInfo } from "../errors/chatErrors";
import { noticeLabelKey } from "../turn/presentTurn";
import { useChatTurnController, type ChatScope, type ChatTurnController } from "../controller/ChatTurnController";
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import { CountdownLine, PollingLine, TurnProblem, countdownLabel } from "./OutcomeNotice";
import { ScopePicker, type ScopeChange } from "./ScopePicker";
import { ScopeReadOnly } from "./ScopeReadOnly";
import { StateBlock } from "./StateBlock";
import { chatBasePath, readPreselectedClass } from "./chatPaths";
import { useScopeClasses } from "./useScopeClasses";

export interface ChatPageProps {
  /** The controller that sends questions (the seam). Default: the real one. Tests pass their own. */
  useTurnController?: (scope: ChatScope | null) => ChatTurnController;
  /** Injected input mode for the question box (tests). Default: the pointer type decides. */
  touchInput?: boolean;
  /** The id of a stored chat, from the address (/chat/:conversationId). Absent: a new chat. */
  conversationId?: string;
  /** The REST calls of the history, the stored chat, delete and feedback (the seam). Default: the real ones. Tests pass a fake. */
  api?: ChatRestApi;
  /**
   * Step 6b-12a: the page is the teacher or admin preview. It is the same page: only the address, the title, the visible Preview
   * badge and the link back to the user's own start page differ. Default: false (the student chat).
   */
  preview?: boolean;
}

const LINK_CLASS = "btn btn-outline min-h-[44px] inline-flex items-center justify-center";

// The student chat page (step 6b-6), full height: the header and the class and subject picker on top, the message list in the
// middle (the only part that scrolls), the question box at the bottom.
//
// States, in this order: loading (a skeleton); chat switched off for the organisation (503 chat_disabled, from the class query or
// from the turn); an error of the class query (mapped text, "Try again"); the student is in no class; the chat itself.
// Every state that is not the chat itself shows a visible link to the student's other main page, so landing here is never a dead
// end. The page never redirects on its own: no loop is possible between it and the other page (the only redirect is the one after the
// open chat was deleted, to /chat).
//
// Every error is turned into a code and a fixed text by the chat error mapper before it reaches this component.
// The controller's own turn state holds codes only. Nothing the student typed or received is stored, logged or put in the address.
//
// The turn (step 6b-7): while it runs, Stop sits beside Send and the message list is busy. When it ends, the controller says what
// to show (a notice, or an error text from the table) and which buttons are allowed: Try again (the same question with the same id,
// only where it is safe) and Ask again (a new question with a new id). The one polite status region announces "working", "ready",
// and the notice or error text of the end, never any answer text. After a button of the turn is pressed the focus goes to the
// question box, so it does not fall to nothing when the button leaves.
//
// History, stored chats, New chat and delete (step 6b-10):
//  - /chat is a new chat; /chat/:conversationId (ChatRoute) opens a stored one. The id is checked BEFORE any request. An invalid id,
//    a 404 and a 403 all show ONE neutral "This chat was not found" state (the same markup, no code, nothing that tells the reasons
//    apart) with a New chat link. The scope of a stored chat is read-only. Continuing it uses the normal send path.
//  - "History" opens the list of the student's chats (history/HistoryPanel.tsx): a column on a wide screen, the whole width on a
//    narrow one with a Back control. It asks the server only while it is shown.
//  - "New chat" starts over. While an answer is being written it asks first (an alert dialog); the page is keyed by ChatRoute, so a
//    new chat is a fresh page and the old stream is aborted when it is left.
//  - "Delete chat" asks first, calls the server, and only after the server says yes removes the row, the cached data of that chat
//    and, when it is the open chat, goes to /chat. It is not offered while that chat has a turn running.
export const ChatPage: React.FC<ChatPageProps> = ({ useTurnController = useChatTurnController, touchInput, conversationId, api = productionChatApi, preview = false }) => {
  const { t, errorText, turnErrorText } = useChatLabels();
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const location = useLocation();
  const scopeQuery = useScopeClasses(userId);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const basePath = chatBasePath(preview);
  const opened = conversationId !== undefined;
  const validOpenId = conversationId !== undefined && isConversationId(conversationId);

  const classes = scopeQuery.classes ?? [];
  const [pick, setPick] = useState<ScopeChange>({ classId: null, subjectId: null });
  // ?class= preselects a class, but only one of the student's own: anything else is ignored without a word.
  const preselected = readPreselectedClass(location.search);
  const classId = pick.classId ?? (preselected !== null && classes.some((c) => c.id === preselected) ? preselected : null);
  const chosenClass = classes.find((c) => c.id === classId) ?? null;
  const chosenSubject = chosenClass?.subjects.find((s) => s.id === pick.subjectId) ?? null;
  const scope: ChatScope | null = chosenClass && chosenSubject ? { classId: chosenClass.id, subjectId: chosenSubject.id } : null;

  const controller = useTurnController(scope);
  const turn = controller.state;
  const running = turn.phase === "connecting" || turn.phase === "streaming";
  // The scope is fixed once the conversation exists (or while the first question is on its way).
  const locked = controller.conversationStarted || running;

  // A stored chat: the controller loads its messages once for the id of the address; the detail (class and subject) is a query.
  const openRef = useRef(controller.open);
  openRef.current = controller.open;
  useEffect(() => {
    if (conversationId !== undefined) openRef.current(conversationId);
  }, [conversationId]);
  // Once the open chat was deleted the page is leaving: its detail must not be asked for (or put back in the cache) any more.
  const [leave, setLeave] = useState(false);
  const detail = useConversationDetail(api, userId, leave ? undefined : conversationId);
  const stored = controller.stored;
  const missing = detail.error !== null && (detail.error.kind === "not_found" || detail.error.kind === "permission");
  const notFound = opened && (!validOpenId || missing || stored.phase === "not_found");
  const openError: ChatErrorInfo | null = opened && !notFound ? (detail.error ?? (stored.phase === "error" ? stored.error : null)) : null;
  const openLoading = opened && !notFound && openError === null && (detail.isLoading || stored.phase !== "ready" || detail.conversation === undefined);

  // The title of the opened chat, shown in the page header (B159). Only a stored chat that loaded has one.
  const openTitle: string | null = opened && !notFound && openError === null && detail.conversation?.title ? detail.conversation.title : null;

  const { notice, problem: turnInfo, offers } = controller.presentation;
  // Step 6b-9: a wait before Try again, and a look for a stored answer.
  const { wait, polling } = controller;
  const counting = wait?.phase === "counting";
  // The box holds text: an edited question is a different question. Once the wait is over, Send (a NEW id) takes the place of Try again.
  const [hasDraft, setHasDraft] = useState(false);
  const showRetry = offers.retry && !(wait?.phase === "ready" && hasDraft);
  const disabledInfo: ChatErrorInfo | null =
    (!opened && scopeQuery.error?.code === "chat_disabled" ? scopeQuery.error : null) ?? (turnInfo?.code === "chat_disabled" ? turnInfo : null);

  const noticeText = notice ? t(noticeLabelKey(notice)) : null;
  const problemText = turnInfo ? turnErrorText(turnInfo.text, turn.language, turnInfo.retryAfterSeconds) : null;
  // The status region speaks at the start of a countdown (the reason and the wait) and when it ends, never in between: it is made
  // from the display at the START, which does not change while the countdown runs.
  const waitStatus =
    wait === null ? null : wait.phase === "counting" ? [problemText, countdownLabel(t, wait.startDisplay)].filter(Boolean).join(" ") : t("limit.ready");
  const statusText = running
    ? t("status.working")
    : polling
      ? t("poll.working")
      : waitStatus !== null
        ? waitStatus
        : turn.phase === "done"
      ? noticeText
        ? `${t("status.ready")} ${noticeText}`
        : t("status.ready")
      : (problemText ?? noticeText ?? "");

  // A button of the turn leaves the page when it is pressed: the focus goes back to the question box.
  const act = (action: () => void) => () => {
    action();
    composerRef.current?.focus();
  };

  // ----- history, New chat, delete (step 6b-10) -----
  const busyTurn = running || polling;
  const currentId = controller.conversationId ?? (validOpenId ? conversationId : null);
  const currentIdRef = useRef<string | null>(currentId);
  currentIdRef.current = currentId;
  const [historyOpen, setHistoryOpen] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const onDeleted = useCallback((deletedId: string) => {
    // The open chat is gone: go to a new chat. Another chat's row only leaves the list.
    if (deletedId === currentIdRef.current) setLeave(true);
  }, []);
  const deleteFlow = useDeleteFlow(api, userId, onDeleted);
  // New chat is a link to /chat. While an answer is being written it asks first instead of leaving at once.
  const onNewChat = (event: React.MouseEvent) => {
    if (busyTurn) {
      event.preventDefault();
      setConfirmNew(true);
    }
  };
  const deletable = !busyTurn && ((opened && validOpenId && stored.phase === "ready") || (!opened && controller.conversationId !== null));
  const newChatTexts = {
    title: t("chat.newConfirm.title"),
    message: t("chat.newConfirm.body"),
    confirmText: t("chat.newConfirm.yes"),
    cancelText: t("delete.confirm.cancel"),
    closeLabel: t("history.close"),
  };

  // A student goes back to the student workspace; a teacher or admin in the preview goes back to their own start page.
  const otherPageLink = (
    <Link to={preview ? landingPath(user) : STUDENT_HOME_PATH} className={LINK_CLASS}>
      {t(preview ? "preview.otherPage" : "chat.otherPage")}
    </Link>
  );

  // What sits under the messages in every chat: the problem of the last turn, its buttons, the status region and the question box.
  const lower = (
    <>
      {turnInfo || showRetry || offers.askAgain || wait !== null || polling ? (
        <div className="shrink-0 space-y-2 px-4 pb-2">
          {turnInfo ? <TurnProblem info={turnInfo} turnLanguage={turn.language} /> : null}
          {wait !== null ? <CountdownLine wait={wait} /> : null}
          {polling ? <PollingLine /> : null}
          {showRetry || offers.askAgain ? (
            <div className="flex flex-wrap gap-3">
              {showRetry ? (
                <Button type="button" variant="outline" className="min-h-[44px]" disabled={counting} onClick={act(controller.retry)}>
                  {t("error.retry")}
                </Button>
              ) : null}
              {offers.askAgain ? (
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={act(controller.askAgain)}>
                  {t("error.askAgain")}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      <div role="status" aria-live="polite" aria-label={t("aria.status")} className="sr-only">
        {statusText}
      </div>
      <Composer
        ref={composerRef}
        busy={running}
        sendEnabled={(opened || scope !== null) && !counting}
        onSend={controller.send}
        onStop={act(controller.stop)}
        onDraftChange={setHasDraft}
        touchInput={touchInput}
      />
    </>
  );
  const messages = (
    <MessageList
      turns={controller.turns}
      busy={running}
      feedbackApi={api}
      stored={opened ? stored : undefined}
      onLoadEarlier={controller.loadEarlier}
    />
  );

  let body: React.ReactNode;
  if (disabledInfo) {
    body = <StateBlock heading={t("chat.disabled.title")} text={errorText(disabledInfo.text)} action={otherPageLink} />;
  } else if (notFound) {
    // ONE neutral state for an id that is not valid, a chat that is not found and a chat that is not the student's.
    body = (
      <div data-testid="chat-notfound">
        <StateBlock
          heading={t("chat.notFound.title")}
          text=""
          action={
            <Link to={basePath} className={LINK_CLASS}>
              {t("chat.new")}
            </Link>
          }
        />
      </div>
    );
  } else if (opened) {
    if (openError) {
      body = (
        <div className="space-y-4 px-4 py-6">
          <Alert variant="danger">{errorText(openError.text, openError.retryAfterSeconds)}</Alert>
          <Button
            type="button"
            variant="outline"
            className="min-h-[44px]"
            onClick={() => {
              detail.refetch();
              controller.retryOpen();
            }}
          >
            {t("error.retry")}
          </Button>
        </div>
      );
    } else if (openLoading || detail.conversation === undefined) {
      body = <MessageList turns={[]} loading />;
    } else {
      body = (
        <>
          <div className="shrink-0 px-4 pb-2">
            <ScopeReadOnly classTitle={detail.conversation.class.name} subjectName={detail.conversation.subject?.name ?? null} />
          </div>
          {messages}
          {lower}
        </>
      );
    }
  } else if (scopeQuery.isLoading) {
    body = (
      <div aria-busy="true" className="space-y-3 px-4 py-4">
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-24 w-full" />
        <span className="sr-only">{t("state.loading")}</span>
      </div>
    );
  } else if (scopeQuery.error) {
    const info = scopeQuery.error;
    body = (
      <div className="space-y-4 px-4 py-6">
        <Alert variant="danger">{errorText(info.text, info.retryAfterSeconds)}</Alert>
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={scopeQuery.refetch}>
            {t("error.retry")}
          </Button>
          {otherPageLink}
        </div>
      </div>
    );
  } else if (classes.length === 0) {
    body = (
      <StateBlock
        heading={t(preview ? "preview.noClasses.title" : "chat.noClasses.title")}
        text={t(preview ? "preview.noClasses.body" : "chat.noClasses.body")}
        action={otherPageLink}
      />
    );
  } else {
    body = (
      <>
        <div className="shrink-0 space-y-2 px-4 pb-2">
          <a
            href="#chat-composer"
            className="sr-only min-h-[44px] items-center rounded-md bg-surface px-4 text-sm font-medium text-primary focus:not-sr-only focus:inline-flex focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            onClick={(event) => {
              event.preventDefault();
              composerRef.current?.focus();
            }}
          >
            {t("chat.skip")}
          </a>
          <ScopePicker classes={classes} classId={classId} subjectId={chosenSubject?.id ?? null} locked={locked} onChange={setPick} />
        </div>
        {messages}
        {lower}
      </>
    );
  }

  if (leave) return <Navigate to={basePath} replace />;

  return (
    <AppShell fullHeight>
      <div className={cn("mx-auto flex min-h-0 w-full flex-1 flex-col md:flex-row", historyOpen ? "max-w-5xl" : "max-w-3xl")}>
        {historyOpen ? (
          <HistoryPanel
            api={api}
            userId={userId}
            busyConversationId={busyTurn ? currentId : null}
            onClose={() => setHistoryOpen(false)}
            onNewChat={onNewChat}
            onDelete={deleteFlow.ask}
            basePath={basePath}
          />
        ) : null}
        <div data-testid="chat-area" className={cn("min-h-0 min-w-0 flex-1 flex-col", historyOpen ? "hidden md:flex" : "flex")}>
          <div data-testid="chat-header" className="shrink-0 px-4 pb-2 pt-3">
            <div className="flex items-center justify-between gap-3">
              <h1 className="min-w-0 text-lg font-semibold text-text [overflow-wrap:anywhere]">{t(preview ? "preview.title" : "chat.title")}</h1>
              <LanguageSwitch />
            </div>
            {preview ? (
              // A fixed notice: no button, no close control. It stays for as long as the page is a preview.
              <div data-testid="preview-badge" className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-text-muted">
                <span className="inline-flex min-h-[24px] items-center rounded-full bg-primary px-3 text-xs font-semibold uppercase text-primary-foreground">
                  {t("preview.badge")}
                </span>
                <span className="min-w-0 [overflow-wrap:anywhere]">{t("preview.note")}</span>
              </div>
            ) : null}
            {openTitle !== null ? (
              // The stored title is untrusted text: one plain text node, clamped. Never an attribute, a tooltip, an address or the document title.
              <p data-testid="chat-open-title" className="mt-2 line-clamp-2 text-sm font-medium text-text [overflow-wrap:anywhere]">
                {openTitle}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 flex-wrap gap-2 px-4 pb-2">
            <Button type="button" variant="outline" className="min-h-[44px]" aria-expanded={historyOpen} onClick={() => setHistoryOpen((value) => !value)}>
              {t("history.open")}
            </Button>
            <Link to={basePath} className={LINK_CLASS} onClick={onNewChat}>
              {t("chat.new")}
            </Link>
            {deletable && currentId !== null ? (
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => deleteFlow.ask(currentId)}>
                {t("delete.action")}
              </Button>
            ) : null}
          </div>
          {body}
        </div>
      </div>
      <DeleteDialog flow={deleteFlow} />
      <ConfirmDialog
        isOpen={confirmNew}
        alert
        initialFocus="cancel"
        confirmVariant="primary"
        {...newChatTexts}
        onConfirm={() => {
          // The running answer is stopped, everything of this chat is forgotten, and the page starts over at /chat.
          controller.newChat();
          setConfirmNew(false);
          setLeave(true);
        }}
        onClose={() => setConfirmNew(false)}
      />
    </AppShell>
  );
};

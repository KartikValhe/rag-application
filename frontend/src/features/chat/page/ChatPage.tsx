import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { AppShell } from "@/components/layout/AppShell";
import { Trash2 } from "lucide-react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Skeleton } from "@/components/ui/Skeleton";
import { cn } from "@/utils/cn";
import { useAuth } from "@/features/auth/AuthContext";
import { STUDENT_HOME_PATH, landingPath } from "@/features/auth/landing";
import type { ChatRestApi } from "../api/chatApi";
import { productionChatApi } from "../api/chatApiBinding";
import { DeleteDialog } from "../history/DeleteDialog";
import { HistoryPanel } from "../history/HistoryPanel";
import { isConversationId } from "../history/historyData";
import { useConversationDetail, useDeleteFlow } from "../history/useHistory";
import { useChatLabels } from "../i18n/useChatLabels";
import type { ChatErrorInfo } from "../errors/chatErrors";
import { noticeLabelKey } from "../turn/presentTurn";
import { useChatTurnController, type ChatScope, type ChatTurnController } from "../controller/ChatTurnController";
import type { Timers } from "../controller/time";
import { ChatTopBar } from "./ChatTopBar";
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import { CountdownLine, InlineAction, PollingLine, TurnProblem, countdownLabel } from "./OutcomeNotice";
import { ScopePicker, type ScopeChange } from "./ScopePicker";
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
  /** Step 6b-13: the timers of the 8-second line of the "thinking" state (the seam for tests). Default: the browser's. */
  timers?: Timers;
}

const LINK_CLASS = "btn btn-outline min-h-[44px] inline-flex items-center justify-center";

// The student chat page (steps 6b-6 and 6b-13), full height: a slim top bar (History, the chat title, the scope pill, New chat and a
// more menu), the message list in the middle in one centred column (the only part that scrolls), the question box at the bottom.
// An empty chat shows a short heading and the class and subject selects in the middle; once the conversation exists the scope is a
// read-only pill in the top bar. Everything that belongs to a message (thumbs, notices, errors, Try again, Ask again) is drawn inside
// that message by the message list.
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
// The turn (step 6b-7): while it runs, the round Stop button takes the place of Send (6b-13) and the message list is busy. From Send
// until the first token the assistant position shows three dots; the status region says "Thinking…" once (6b-13). When it ends, the controller says what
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
//  - "Delete chat" is the one item of the more menu in the top bar (6b-13). It asks first, calls the server, and only after the server
//    says yes removes the row, the cached data of that chat and, when it is the open chat, goes to /chat. The item is there only for
//    a chat that exists, and is off while that chat has a turn running.
export const ChatPage: React.FC<ChatPageProps> = ({ useTurnController = useChatTurnController, touchInput, conversationId, api = productionChatApi, preview = false, timers }) => {
  const { t, errorText, turnErrorText, language } = useChatLabels();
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
  // From Send until the answer ends: "Thinking…", announced once at Send and never written again while the answer streams (so a first
  // token or a later token changes nothing in the region). The end writes the ready line or the notice.
  const statusText = running
    ? t("status.thinking")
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
  // The chat exists on the server: Delete chat is in the menu (and off while a turn runs).
  const deleteExists = (opened && validOpenId && stored.phase === "ready") || (!opened && controller.conversationId !== null);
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

  // What belongs to the newest turn, drawn by the message list inside that message (step 6b-13): the problem of the turn, the countdown,
  // the polling line and the inline Try again and Ask again buttons.
  const tail =
    turnInfo || showRetry || offers.askAgain || wait !== null || polling ? (
      <>
        {turnInfo ? <TurnProblem info={turnInfo} turnLanguage={turn.language} /> : null}
        {wait !== null ? <CountdownLine wait={wait} /> : null}
        {polling ? <PollingLine /> : null}
        {showRetry || offers.askAgain ? (
          <div className="flex flex-wrap items-center gap-x-1">
            {showRetry ? (
              <InlineAction disabled={counting} onClick={act(controller.retry)}>
                {t("error.retry")}
              </InlineAction>
            ) : null}
            {offers.askAgain ? <InlineAction onClick={act(controller.askAgain)}>{t("error.askAgain")}</InlineAction> : null}
          </div>
        ) : null}
      </>
    ) : null;

  // What sits under the messages in every chat: the status region and the question box.
  const lower = (
    <>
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
  const messages = (empty?: React.ReactNode) => (
    <MessageList
      turns={controller.turns}
      busy={running}
      feedbackApi={api}
      stored={opened ? stored : undefined}
      onLoadEarlier={controller.loadEarlier}
      tail={tail}
      thinkingTimers={timers}
      empty={empty}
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
          {messages()}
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
    // The skip link and the two selects. They show only while the scope can still be chosen: in the empty chat, and (rarely) after a
    // first question whose conversation could not be created, so Try again may use another class (B142).
    const scopeChoice = (
      <div className="w-full space-y-2 text-left">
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
    );
    const emptyState = (
      <div data-testid="chat-empty" className="flex w-full max-w-md flex-col items-center gap-6 text-center">
        <h2 className="text-xl font-semibold text-text">{t("state.empty")}</h2>
        {scopeChoice}
      </div>
    );
    body = (
      <>
        {controller.turns.length > 0 && !locked ? <div className="mx-auto w-full max-w-3xl shrink-0 px-3 pt-3 sm:px-4">{scopeChoice}</div> : null}
        {messages(emptyState)}
        {lower}
      </>
    );
  }

  if (leave) return <Navigate to={basePath} replace />;

  // The class and subject as a read-only pill in the top bar: of the opened chat (from its detail), or of the new chat once the scope is
  // fixed. Nothing before that (the selects are shown instead).
  const pill =
    opened && !notFound && openError === null && detail.conversation !== undefined
      ? { classTitle: detail.conversation.class.name, subjectName: detail.conversation.subject?.name ?? null }
      : !opened && locked && chosenClass !== null
        ? { classTitle: chosenClass.name, subjectName: chosenSubject?.name ?? null }
        : null;
  const menuItems =
    deleteExists && currentId !== null
      ? [
          {
            id: "delete",
            label: t("delete.action"),
            icon: <Trash2 className="h-4 w-4" aria-hidden="true" />,
            disabled: busyTurn,
            onSelect: () => deleteFlow.ask(currentId),
          },
        ]
      : [];

  return (
    <AppShell fullHeight>
      {/* lang: the chat labels are in the chat language, so a screen reader reads them in it (6b-12c). The page's one h1 comes first, before
          the History column, and stays when a phone shows History alone (the chat area is hidden then). */}
      <div lang={language} className="flex min-h-0 w-full flex-1 flex-col lg:flex-row">
        <h1 className="sr-only">{t(preview ? "preview.title" : "chat.title")}</h1>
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
        <div data-testid="chat-area" className={cn("min-h-0 min-w-0 flex-1 flex-col", historyOpen ? "hidden lg:flex" : "flex")}>
          <ChatTopBar
            preview={preview}
            openTitle={openTitle}
            scope={pill}
            historyOpen={historyOpen}
            onToggleHistory={() => setHistoryOpen((value) => !value)}
            newChatPath={basePath}
            onNewChat={onNewChat}
            menuItems={menuItems}
          />
          {body}
        </div>
      </div>
      <DeleteDialog flow={deleteFlow} />
      <ConfirmDialog
        isOpen={confirmNew}
        lang={language}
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

import React, { useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { AppShell } from "@/components/layout/AppShell";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { useAuth } from "@/features/auth/AuthContext";
import { STUDENT_HOME_PATH } from "@/features/auth/landing";
import { LanguageSwitch } from "../components/LanguageSwitch";
import { useChatLabels } from "../i18n/useChatLabels";
import { mapChatErrorCode, type ChatErrorInfo } from "../errors/chatErrors";
import { useChatTurnController, type ChatScope, type ChatTurnController } from "../controller/ChatTurnController";
import { Composer } from "./Composer";
import { MessageList } from "./MessageList";
import { ScopePicker, type ScopeChange } from "./ScopePicker";
import { StateBlock } from "./StateBlock";
import { readPreselectedClass } from "./chatPaths";
import { useScopeClasses } from "./useScopeClasses";

export interface ChatPageProps {
  /** The controller that sends questions (the seam, 6b-7 supplies the real one). Default: the stub that is not connected. */
  useTurnController?: (scope: ChatScope | null) => ChatTurnController;
  /** Injected input mode for the question box (tests). Default: the pointer type decides. */
  touchInput?: boolean;
}

const LINK_CLASS = "btn btn-outline min-h-[44px] inline-flex items-center justify-center";

// The student chat page (step 6b-6), full height: the header and the class and subject picker on top, the message list in the
// middle (the only part that scrolls), the question box at the bottom.
//
// States, in this order: loading (a skeleton); chat switched off for the organisation (503 chat_disabled, from the class query or
// from the turn); an error of the class query (mapped text, "Try again"); the student is in no class; the chat itself.
// Every state that is not the chat itself shows a visible link to the student's other main page, so landing here is never a dead
// end. The page never redirects: no loop is possible between it and the other page.
//
// Every error is turned into a code and a fixed text by the chat error mapper before it reaches this component.
// The controller's own turn state holds codes only. Nothing the student typed or received is stored, logged or put in the address.
export const ChatPage: React.FC<ChatPageProps> = ({ useTurnController = useChatTurnController, touchInput }) => {
  const { t, errorText } = useChatLabels();
  const { user } = useAuth();
  const location = useLocation();
  const scopeQuery = useScopeClasses(user?.id ?? null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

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
  // The scope is fixed once a chat has its first message.
  const locked = controller.turns.length > 0 || turn.phase !== "idle";

  const turnFailed = turn.phase === "error" || turn.phase === "interrupted";
  const turnInfo: ChatErrorInfo | null = turnFailed ? mapChatErrorCode(turn.errorCode ?? (turn.phase === "interrupted" ? "stream_interrupted" : "unknown_error")) : null;
  const disabledInfo: ChatErrorInfo | null = scopeQuery.error?.code === "chat_disabled" ? scopeQuery.error : turnInfo?.code === "chat_disabled" ? turnInfo : null;

  const statusText = running ? t("status.working") : turn.phase === "done" ? t("status.ready") : "";

  const otherPageLink = (
    <Link to={STUDENT_HOME_PATH} className={LINK_CLASS}>
      {t("chat.otherPage")}
    </Link>
  );

  let body: React.ReactNode;
  if (scopeQuery.isLoading) {
    body = (
      <div aria-busy="true" className="space-y-3 px-4 py-4">
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-24 w-full" />
        <span className="sr-only">{t("state.loading")}</span>
      </div>
    );
  } else if (disabledInfo) {
    body = <StateBlock heading={t("chat.disabled.title")} text={errorText(disabledInfo.text)} action={otherPageLink} />;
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
    body = <StateBlock heading={t("chat.noClasses.title")} text={t("chat.noClasses.body")} action={otherPageLink} />;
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
        <MessageList turns={controller.turns} />
        {turnInfo ? (
          <div className="shrink-0 space-y-2 px-4 pb-2">
            <Alert variant="danger">{errorText(turnInfo.text, turnInfo.retryAfterSeconds)}</Alert>
            {turnInfo.action === "retry_later" || turnInfo.action === "wait_and_retry" ? (
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={controller.retry}>
                {t("error.retry")}
              </Button>
            ) : turnInfo.action === "ask_again" ? (
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={controller.askAgain}>
                {t("error.retry")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {controller.connected ? null : <p className="shrink-0 px-4 pb-2 text-xs text-text-muted">{t("chat.notConnected")}</p>}
        <div role="status" aria-live="polite" aria-label={t("aria.status")} className="sr-only">
          {statusText}
        </div>
        <Composer ref={composerRef} busy={running} sendEnabled={scope !== null && controller.connected} onSend={controller.send} touchInput={touchInput} />
      </>
    );
  }

  return (
    <AppShell fullHeight>
      <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col">
        <div data-testid="chat-header" className="flex shrink-0 items-center justify-between gap-3 px-4 pb-2 pt-3">
          <h1 className="min-w-0 text-lg font-semibold text-text [overflow-wrap:anywhere]">{t("chat.title")}</h1>
          <LanguageSwitch />
        </div>
        {body}
      </div>
    </AppShell>
  );
};

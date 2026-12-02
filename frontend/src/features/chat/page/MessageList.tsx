import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { useChatLabels } from "../i18n/useChatLabels";
import type { ChatRestApi } from "../api/chatApi";
import { FeedbackControl } from "../feedback/FeedbackControl";
import { feedbackAllowed } from "../feedback/feedbackRules";
import type { RenderMath } from "../render/AnswerView";
import { AnswerWithSources } from "../sources/AnswerWithSources";
import { defaultRenderMath } from "../math/defaultMathRenderer";
import type { Timers } from "../controller/time";
import type { ChatTurnView, StoredView } from "../controller/types";
import { OutcomeNotice, TurnProblem } from "./OutcomeNotice";
import { ThinkingIndicator } from "./ThinkingIndicator";
import { prefersReducedMotion } from "./reducedMotion";
import { isThinking } from "./thinkingRules";

export interface MessageListProps {
  turns: readonly ChatTurnView[];
  /** Show a skeleton instead of the list (the history step will use it). */
  loading?: boolean;
  /** An answer is being written: the log is marked busy (aria-busy) until it ends. */
  busy?: boolean;
  /** The maths plug-in. Default: the one shared instance (a stable identity, so finished blocks are not rebuilt). */
  renderMath?: RenderMath;
  /** Thumbs under a completed answer (step 6b-10). Without it no feedback control is shown. */
  feedbackApi?: Pick<ChatRestApi, "putFeedback">;
  /** Loading of older stored messages (step 6b-10). */
  stored?: StoredView;
  onLoadEarlier?: () => void;
  /** What replaces the "ask a first question" line when there are no messages (step 6b-13: the heading and the class and subject selects). */
  empty?: React.ReactNode;
  /**
   * What belongs to the newest turn and lives in its notice row (step 6b-13): the error of the turn, the countdown, the polling line,
   * and the Try again and Ask again buttons. It is drawn inside the newest message, in the normal flow, never over anything. With no
   * message at all (an error before the first one) it follows the empty state.
   */
  tail?: React.ReactNode;
  /** The timers of the "thinking" state's 8-second line (the seam for tests). Default: the browser's. */
  thinkingTimers?: Timers;
}

/** How close to the end (in pixels) the student must be for the list to keep following the stream. */
const NEAR_BOTTOM_PX = 80;

// The messages of a chat (steps 6b-6, 6b-7 and 6b-13). Fed from the controller's state, never from the network.
// - A role="log" that does NOT announce by itself (aria-live off): status changes go to one separate polite region on the page,
//   so a screen reader is not read every token. While an answer is written the log is aria-busy.
// - One centred column of about 48rem. The student's question is a soft bubble on the right (at most about 80% of the column), plain
//   text (React escapes it; line breaks are kept). The answer is on the left at full width with no bubble, beside a small round neutral
//   icon (no logo, no name), and goes through AnswerView, the safe renderer. An answer that has citations also gets number chips and a
//   "Sources" disclosure (step 6b-8, sources/AnswerWithSources.tsx).
// - "You" and "Study assistant" are not shown, but stay as visually hidden text, so a screen reader still hears who speaks.
// - From Send until the first token the assistant position shows three dots (ThinkingIndicator).
// - STRUCTURE: everything that belongs to a message (the thumbs, the notice, the error, Try again, Ask again) sits inside the message
//   item, in the normal flow of the scroll area. Nothing is positioned over a message. The only overlay of the page is the small
//   round "Jump to latest" arrow, a sibling of the log just above the question box.
// - The list scrolls inside itself; long words wrap, so the page never scrolls sideways.
// - Scrolling: the list follows the stream only while the student is near the end. If they scroll up it stops following and the Jump
//   to latest arrow appears. It never takes the scroll position away from them; the one exception is a new question of
//   their own, which brings the list to the end. Smooth scrolling is not used when the student prefers reduced motion.
export const MessageList: React.FC<MessageListProps> = ({ turns, loading = false, busy = false, renderMath = defaultRenderMath, feedbackApi, stored, onLoadEarlier, empty, tail, thinkingTimers }) => {
  const { t, errorText } = useChatLabels();
  const logRef = useRef<HTMLDivElement | null>(null);
  const followRef = useRef(true);
  const jumpingRef = useRef(false);
  const turnCountRef = useRef(turns.length);
  const [atEnd, setAtEnd] = useState(true);

  const follow = useCallback((value: boolean) => {
    followRef.current = value;
    setAtEnd(value);
  }, []);

  const onScroll = useCallback(() => {
    const el = logRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX;
    if (jumpingRef.current) {
      // A smooth scroll to the end passes through places that are not near it: wait until it arrives.
      if (!near) return;
      jumpingRef.current = false;
    }
    follow(near);
  }, [follow]);

  // The student takes the scroll back (a wheel or a finger): a running smooth scroll no longer counts.
  const takeBack = useCallback(() => {
    jumpingRef.current = false;
  }, []);

  useLayoutEffect(() => {
    const el = logRef.current;
    if (!el) return;
    if (turns.length > turnCountRef.current) follow(true); // a new question of the student's own
    turnCountRef.current = turns.length;
    if (followRef.current) el.scrollTop = el.scrollHeight;
  }, [turns, follow]);

  const jumpToLatest = useCallback(() => {
    const el = logRef.current;
    if (!el) return;
    if (typeof el.scrollTo === "function") {
      const reduce = prefersReducedMotion();
      jumpingRef.current = !reduce;
      el.scrollTo({ top: el.scrollHeight, behavior: reduce ? "auto" : "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    follow(true);
  }, [follow]);

  const noticeRow = (children: React.ReactNode) => (
    <div data-testid="message-notices" className="space-y-1">
      {children}
    </div>
  );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={logRef}
        role="log"
        aria-live="off"
        aria-busy={busy ? "true" : undefined}
        aria-label={t("aria.messages")}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-4 sm:px-4"
        onScroll={onScroll}
        onWheel={takeBack}
        onTouchMove={takeBack}
      >
        <div data-testid="message-column" className="mx-auto flex min-h-full w-full max-w-3xl flex-col">
          {loading ? (
            <div aria-busy="true" className="space-y-3">
              <Skeleton className="h-6 w-1/3" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-6 w-1/2" />
              <span className="sr-only">{t("state.loading")}</span>
            </div>
          ) : turns.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 py-10">
              {empty ?? <p className="text-center text-sm text-text-muted">{t("state.empty")}</p>}
              {tail ? noticeRow(tail) : null}
            </div>
          ) : (
            <>
              {stored?.hasEarlier || stored?.loadingEarlier || stored?.capped || stored?.earlierError ? (
                <div className="mb-4 space-y-2 text-center">
                  {stored.earlierError ? <p className="text-sm text-danger-text">{errorText(stored.earlierError.text, stored.earlierError.retryAfterSeconds)}</p> : null}
                  {stored.hasEarlier || stored.loadingEarlier ? (
                    <Button type="button" variant="outline" className="min-h-[44px]" isLoading={stored.loadingEarlier} onClick={onLoadEarlier}>
                      {t("chat.earlier")}
                    </Button>
                  ) : null}
                  {stored.capped ? <p className="text-xs text-text-muted">{t("chat.earlierCapped")}</p> : null}
                </div>
              ) : null}
              {turns.map((item, index) => {
                const isLast = index === turns.length - 1;
                const thinking = isThinking(item.turn);
                const hasText = item.turn.text.length > 0;
                const ownProblem = item.problem && !isLast ? item.problem : null;
                const messageId = item.turn.messageId;
                const rating = feedbackApi && messageId !== null && feedbackAllowed(item.turn) ? { api: feedbackApi, messageId } : null;
                const notices = item.notice || ownProblem || (isLast && tail);
                const showAssistant = thinking || hasText || rating !== null || notices;
                return (
                  <div key={item.id} data-testid="message-item" className="mb-8 space-y-4">
                    {item.question.length > 0 ? (
                      <div data-testid="message-student" className="flex justify-end">
                        <span className="sr-only">{t("message.you")}</span>
                        <p
                          data-testid="student-bubble"
                          className="max-w-[80%] whitespace-pre-wrap break-words rounded-2xl bg-surface-muted px-4 py-2.5 text-text [overflow-wrap:anywhere]"
                        >
                          {item.question}
                        </p>
                      </div>
                    ) : null}
                    {showAssistant ? (
                      <div data-testid="message-assistant" className="flex gap-3">
                        <div data-testid="assistant-icon" aria-hidden="true" className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-muted text-text-muted">
                          <MessageCircle className="h-4 w-4" aria-hidden="true" />
                        </div>
                        <div data-testid="assistant-content" className="min-w-0 flex-1 space-y-2">
                          <span className="sr-only">{t("chat.title")}</span>
                          {thinking ? <ThinkingIndicator timers={thinkingTimers} /> : null}
                          {hasText ? <AnswerWithSources text={item.turn.text} language={item.turn.language} citations={item.turn.citations} renderMath={renderMath} /> : null}
                          {rating ? <FeedbackControl key={rating.messageId} api={rating.api} messageId={rating.messageId} initial={item.feedback ?? null} /> : null}
                          {notices
                            ? noticeRow(
                                <>
                                  {item.notice ? <OutcomeNotice kind={item.notice} /> : null}
                                  {ownProblem ? <TurnProblem info={ownProblem} turnLanguage={item.turn.language} /> : null}
                                  {isLast ? tail : null}
                                </>,
                              )
                            : null}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </>
          )}
        </div>
      </div>
      {atEnd || turns.length === 0 ? null : (
        <button
          type="button"
          aria-label={t("chat.jumpLatest")}
          className="absolute bottom-3 left-1/2 inline-flex min-h-[44px] min-w-[44px] -translate-x-1/2 items-center justify-center rounded-full border border-border bg-surface text-text shadow-sm transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          onClick={jumpToLatest}
        >
          <ArrowDown className="h-5 w-5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
};

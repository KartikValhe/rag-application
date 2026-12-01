import React, { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { useChatLabels } from "../i18n/useChatLabels";
import type { ChatRestApi } from "../api/chatApi";
import { FeedbackControl } from "../feedback/FeedbackControl";
import { feedbackAllowed } from "../feedback/feedbackRules";
import type { RenderMath } from "../render/AnswerView";
import { AnswerWithSources } from "../sources/AnswerWithSources";
import { defaultRenderMath } from "../math/defaultMathRenderer";
import type { ChatTurnView, StoredView } from "../controller/types";
import { OutcomeNotice, TurnProblem } from "./OutcomeNotice";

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
}

/** How close to the end (in pixels) the student must be for the list to keep following the stream. */
const NEAR_BOTTOM_PX = 80;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// The messages of a chat (steps 6b-6 and 6b-7). Fed from the controller's state, never from the network.
// - A role="log" that does NOT announce by itself (aria-live off): status changes go to one separate polite region on the page,
//   so a screen reader is not read every token. While an answer is written the log is aria-busy.
// - The question is plain text (React escapes it; line breaks are kept). The answer goes through AnswerView, the safe renderer.
//   An answer that has citations also gets number chips and a "Sources" disclosure (step 6b-8, sources/AnswerWithSources.tsx).
// - Under an answer: one plain line about it or about how the turn ended (OutcomeNotice). A failed turn that is not the last one
//   keeps its error text here; the last one shows it above the question box, next to its buttons.
// - Who speaks is written out ("You", "Study assistant"), so nothing depends on colour.
// - The list scrolls inside itself; long words wrap, so the page never scrolls sideways.
// - Scrolling: the list follows the stream only while the student is near the end. If they scroll up it stops following and a
//   "Jump to latest" button appears. It never takes the scroll position away from them; the one exception is a new question of
//   their own, which brings the list to the end. Smooth scrolling is not used when the student prefers reduced motion.
export const MessageList: React.FC<MessageListProps> = ({ turns, loading = false, busy = false, renderMath = defaultRenderMath, feedbackApi, stored, onLoadEarlier }) => {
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

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={logRef}
        role="log"
        aria-live="off"
        aria-busy={busy ? "true" : undefined}
        aria-label={t("aria.messages")}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4"
        onScroll={onScroll}
        onWheel={takeBack}
        onTouchMove={takeBack}
      >
        {loading ? (
          <div aria-busy="true" className="space-y-3">
            <Skeleton className="h-6 w-1/3" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-6 w-1/2" />
            <span className="sr-only">{t("state.loading")}</span>
          </div>
        ) : turns.length === 0 ? (
          <p className="py-10 text-center text-sm text-text-muted">{t("state.empty")}</p>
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
            {turns.map((item, index) => (
            <div key={item.id} className="mb-6 space-y-3">
              {item.question.length > 0 ? (
                <div>
                  <p className="text-xs font-semibold text-text-muted">{t("message.you")}</p>
                  <p className="whitespace-pre-wrap break-words text-text [overflow-wrap:anywhere]">{item.question}</p>
                </div>
              ) : null}
              {item.turn.text.length > 0 ? (
                <div>
                  <p className="text-xs font-semibold text-text-muted">{t("chat.title")}</p>
                  <AnswerWithSources text={item.turn.text} language={item.turn.language} citations={item.turn.citations} renderMath={renderMath} />
                </div>
              ) : null}
              {item.notice ? <OutcomeNotice kind={item.notice} /> : null}
              {item.problem && index !== turns.length - 1 ? <TurnProblem info={item.problem} turnLanguage={item.turn.language} /> : null}
              {feedbackApi && item.turn.messageId !== null && feedbackAllowed(item.turn) ? (
                <FeedbackControl key={item.turn.messageId} api={feedbackApi} messageId={item.turn.messageId} initial={item.feedback ?? null} />
              ) : null}
            </div>
          ))}
          </>
        )}
      </div>
      {atEnd || turns.length === 0 ? null : (
        <Button type="button" variant="outline" className="absolute bottom-3 right-4 min-h-[44px] bg-surface shadow-sm" onClick={jumpToLatest}>
          {t("chat.jumpLatest")}
        </Button>
      )}
    </div>
  );
};

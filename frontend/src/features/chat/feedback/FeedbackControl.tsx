import React, { useId, useRef, useState } from "react";
import { ThumbsDown, ThumbsUp } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/utils/cn";
import type { ChatRestApi } from "../api/chatApi";
import type { FeedbackItem } from "../api/chatRestSchemas";
import { mapChatErrorCode, mapChatHttpError, type ChatErrorInfo } from "../errors/chatErrors";
import { useChatLabels } from "../i18n/useChatLabels";
import { FEEDBACK_COMMENT_MAX_CHARS, commentLength } from "./feedbackRules";

export interface FeedbackControlProps {
  /** The one call it needs (the seam: tests pass a fake). */
  api: Pick<ChatRestApi, "putFeedback">;
  /** The id of the stored answer being rated. */
  messageId: string;
  /** The rating the server already holds for this answer (the caller's own), or null. */
  initial: FeedbackItem | null;
}

// A small icon button: a 44 px target around a 16 px icon, no border until it is pressed (step 6b-13). Always visible, never hover-only.
const THUMB =
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50";

// Thumbs up and down under a completed answer, with an optional comment (step 6b-10).
//  - Two real buttons with aria-pressed. Pressing one only selects it; nothing is sent until "Send feedback".
//  - The contract keeps ONE rating per answer and a second PUT replaces it, so a saved rating can be changed: "Change feedback" opens
//    the editor again. While a request is out, the thumbs and the Send button are off, so one press sends one request.
//  - The comment is the student's text: a plain textarea, never put in an attribute, an address, storage or a log. It is counted in
//    characters as a person counts them, with a limit of 500 (contract 3.4). Over the limit Send stays off and nothing is sent.
//  - An error is turned into a code and our own text by the chat error mapper before it reaches this component's state; the server's
//    words and the request never appear. "Try again" sends the same rating and comment again.
export const FeedbackControl: React.FC<FeedbackControlProps> = ({ api, messageId, initial }) => {
  const { t, errorText } = useChatLabels();
  const [saved, setSaved] = useState<FeedbackItem | null>(initial);
  const [editing, setEditing] = useState(initial === null);
  const [rating, setRating] = useState<"up" | "down" | null>(initial?.rating ?? null);
  const [draft, setDraft] = useState(initial?.comment ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<ChatErrorInfo | null>(null);
  const inFlight = useRef(false);
  const counterId = useId();

  const length = commentLength(draft);
  const tooLong = length > FEEDBACK_COMMENT_MAX_CHARS;
  const locked = !editing || sending;

  const choose = (next: "up" | "down") => {
    if (locked) return;
    setRating(next);
    setError(null);
  };

  const submit = async () => {
    if (inFlight.current || rating === null || tooLong) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    try {
      const result = await api.putFeedback(messageId, { rating, comment: draft.trim() === "" ? null : draft });
      setSaved(result);
      setRating(result.rating);
      setDraft(result.comment ?? "");
      setEditing(false);
    } catch (err) {
      // Mapped to a code and fixed texts at once; the raw error (it carries the request) is dropped here.
      setError(mapChatHttpError(err));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const thumb = (kind: "up" | "down") => {
    const pressed = rating === kind;
    const Icon = kind === "up" ? ThumbsUp : ThumbsDown;
    return (
      <button
        type="button"
        aria-pressed={pressed}
        aria-label={t(kind === "up" ? "feedback.up" : "feedback.down")}
        disabled={locked}
        className={cn(THUMB, pressed ? "bg-primary/10 text-primary" : "text-text-muted hover:bg-surface-hover hover:text-text")}
        onClick={() => choose(kind)}
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
      </button>
    );
  };

  return (
    <div role="group" aria-label={t("feedback.group")} data-testid="feedback" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {thumb("up")}
        {thumb("down")}
        {saved !== null && !editing ? (
          <>
            <p className="text-sm text-text-muted">{t("feedback.sent")}</p>
            <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => setEditing(true)}>
              {t("feedback.change")}
            </Button>
          </>
        ) : null}
      </div>
      {editing && rating !== null ? (
        <div className="space-y-2">
          <label className="block text-sm font-medium text-text">
            {t("feedback.comment.label")}
            <textarea
              rows={3}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={tooLong ? true : undefined}
              aria-describedby={counterId}
              placeholder={t("feedback.comment.placeholder")}
              className="mt-1 block w-full rounded-md border border-border bg-surface p-2 text-sm text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-primary [overflow-wrap:anywhere]"
              value={draft}
              disabled={sending}
              onChange={(event) => {
                setDraft(event.target.value);
                setError(null);
              }}
            />
          </label>
          <p id={counterId} className={cn("text-xs", tooLong ? "text-danger-text" : "text-text-muted")}>
            {t("feedback.counter", { n: length })}
          </p>
          {tooLong ? <p className="text-sm text-danger-text">{errorText(mapChatErrorCode("comment_too_long").text)}</p> : null}
          {error ? (
            <div className="space-y-2">
              <p className="rounded-lg border border-danger/20 bg-danger-surface p-3 text-sm text-danger-text [overflow-wrap:anywhere]">{errorText(error.text, error.retryAfterSeconds)}</p>
              <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending || tooLong} onClick={() => void submit()}>
                {t("error.retry")}
              </Button>
            </div>
          ) : null}
          <Button type="button" className="min-h-[44px]" disabled={sending || tooLong} onClick={() => void submit()}>
            {t("feedback.submit")}
          </Button>
        </div>
      ) : null}
    </div>
  );
};

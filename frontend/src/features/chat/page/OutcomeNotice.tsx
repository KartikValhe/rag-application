import React from "react";
import { cn } from "@/utils/cn";
import { useChatLabels } from "../i18n/useChatLabels";
import { noticeLabelKey, type NoticeKind } from "../turn/presentTurn";
import type { ChatErrorInfo } from "../errors/chatErrors";
import type { CountdownDisplay } from "../limits/countdown";
import type { LabelKey } from "../i18n/labelKeys";
import type { SlotParams } from "../i18n/format";
import type { WaitView } from "../controller/waitCountdown";

// Two small plain-text lines of the chat (step 6b-7). Neither is a live region: the one polite status region of the page announces
// them (once, never per token), so a screen reader is not told twice.

/**
 * An inline text button in the notice row under an answer ("Try again", "Ask again", step 6b-13). It is a real button in the normal flow
 * of the message, never laid over anything, with a 44 px target. The caller gives the text (from the label table) and the handler.
 */
export const InlineAction: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement>> = ({ className, type = "button", ...props }) => (
  <button
    type={type}
    className={cn(
      "inline-flex min-h-[44px] items-center rounded-md px-2 text-sm font-medium text-primary underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:text-text-subtle disabled:no-underline",
      className,
    )}
    {...props}
  />
);

/** A line about the answer or about how the turn ended: "This answer was cut short.", "The answer stopped part-way. ...". */
export const OutcomeNotice: React.FC<{ kind: NoticeKind }> = ({ kind }) => {
  const { t } = useChatLabels();
  return <p className="text-xs text-text-muted">{t(noticeLabelKey(kind))}</p>;
};

/** The words of a countdown display: the seconds, "a few minutes" above 120 s, "later" above one hour, or "You can try again now". */
export function countdownLabel(t: (key: LabelKey, params?: SlotParams) => string, display: CountdownDisplay): string {
  switch (display.kind) {
    case "seconds":
      return t("limit.retry", { n: display.n });
    case "minutes":
      return t("limit.retryMinutes");
    case "later":
      return t("limit.later");
    default:
      return t("limit.ready");
  }
}

/**
 * The countdown under an error that offers Try again after a wait (step 6b-9). Plain text, NOT a live region: the one polite status
 * region of the page announces the start and the end, so a screen reader is not told every second. The number is computed from an
 * end timestamp by the store, and changes at most once a second.
 */
export const CountdownLine: React.FC<{ wait: WaitView }> = ({ wait }) => {
  const { t } = useChatLabels();
  return (
    <p data-testid="limit-countdown" className="text-sm font-medium text-text-muted">
      {countdownLabel(t, wait.display)}
    </p>
  );
};

/** "Still working on your answer": the app is looking for an answer that may be stored already (step 6b-9). Not a live region. */
export const PollingLine: React.FC = () => {
  const { t } = useChatLabels();
  return (
    <p data-testid="poll-working" className="text-sm text-text-muted">
      {t("poll.working")}
    </p>
  );
};

/**
 * The text of a failed turn, from the error table only (never a server message). A stream error shows in the turn's language when
 * the stream had started; an error before the stream shows in the UI language.
 */
export const TurnProblem: React.FC<{ info: ChatErrorInfo; turnLanguage: unknown }> = ({ info, turnLanguage }) => {
  const { turnErrorText } = useChatLabels();
  return (
    <p className="rounded-lg border border-danger/20 bg-danger-surface p-3 text-sm text-danger-text [overflow-wrap:anywhere]">
      {turnErrorText(info.text, turnLanguage, info.retryAfterSeconds)}
    </p>
  );
};

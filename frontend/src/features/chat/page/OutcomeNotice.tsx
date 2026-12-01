import React from "react";
import { useChatLabels } from "../i18n/useChatLabels";
import { noticeLabelKey, type NoticeKind } from "../turn/presentTurn";
import type { ChatErrorInfo } from "../errors/chatErrors";

// Two small plain-text lines of the chat (step 6b-7). Neither is a live region: the one polite status region of the page announces
// them (once, never per token), so a screen reader is not told twice.

/** A line about the answer or about how the turn ended: "This answer was cut short.", "The answer stopped part-way. ...". */
export const OutcomeNotice: React.FC<{ kind: NoticeKind }> = ({ kind }) => {
  const { t } = useChatLabels();
  return <p className="text-xs text-text-muted">{t(noticeLabelKey(kind))}</p>;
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

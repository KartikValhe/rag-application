import React from "react";
import { useChatLabels } from "../i18n/useChatLabels";

export interface ScopeReadOnlyProps {
  /** The name of the class (plain text). */
  classTitle: string;
  /** The name of the subject, or null for a chat with no subject ("All subjects"). */
  subjectName: string | null;
}

// The class and subject of a chat as plain text, with no control (step 6b-6). Used when the picker is locked after the first
// question, and for a stored chat that has no subject (the contract allows it; v1 never creates one): that shows the label
// "All subjects" and cannot be changed.
export const ScopeReadOnly: React.FC<ScopeReadOnlyProps> = ({ classTitle, subjectName }) => {
  const { t } = useChatLabels();
  return (
    <div role="group" aria-label={t("aria.scope")} className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
      <p className="min-w-0">
        <span className="text-text-muted">{t("scope.class.label")}: </span>
        <span className="font-medium text-text [overflow-wrap:anywhere]">{classTitle}</span>
      </p>
      <p className="min-w-0">
        <span className="text-text-muted">{t("scope.subject.label")}: </span>
        <span className="font-medium text-text [overflow-wrap:anywhere]">{subjectName ?? t("scope.subject.all")}</span>
      </p>
    </div>
  );
};

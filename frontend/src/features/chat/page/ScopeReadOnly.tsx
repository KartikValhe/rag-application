import React from "react";
import { useChatLabels } from "../i18n/useChatLabels";

export interface ScopeReadOnlyProps {
  /** The name of the class (plain text). */
  classTitle: string;
  /** The name of the subject, or null for a chat with no subject ("All subjects"). */
  subjectName: string | null;
}

// The class and subject of a chat as a small read-only pill, "Class 10A · Mathematics" (steps 6b-6 and 6b-13). No control, nothing
// to press. Used in the top bar once the conversation exists, and for a stored chat; a chat with no subject (the contract allows it;
// v1 never creates one) shows the label "All subjects". The group is named "Class and subject"; the names are plain text, clipped
// with an ellipsis when they are long (React escapes them).
export const ScopeReadOnly: React.FC<ScopeReadOnlyProps> = ({ classTitle, subjectName }) => {
  const { t } = useChatLabels();
  return (
    <div
      role="group"
      aria-label={t("aria.scope")}
      data-testid="scope-pill"
      className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full bg-surface-muted px-3 py-0.5 text-xs text-text-muted"
    >
      <span className="min-w-0 truncate font-medium text-text">{classTitle}</span>
      <span aria-hidden="true"> · </span>
      <span className="min-w-0 truncate">{subjectName ?? t("scope.subject.all")}</span>
    </div>
  );
};

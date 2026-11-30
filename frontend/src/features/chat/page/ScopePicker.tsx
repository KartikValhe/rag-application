import React, { useId } from "react";
import { Select } from "@/components/ui/Select";
import { useChatLabels } from "../i18n/useChatLabels";
import { ScopeReadOnly } from "./ScopeReadOnly";
import type { ScopeClass } from "./scopeData";

export interface ScopeChange {
  classId: string | null;
  subjectId: string | null;
}

export interface ScopePickerProps {
  classes: readonly ScopeClass[];
  classId: string | null;
  subjectId: string | null;
  /** After the first question of a chat the choice cannot change: the names show as plain text. */
  locked: boolean;
  onChange: (next: ScopeChange) => void;
}

// Class first, then one of that class's subjects (step 6b-6). Both are required in v1. It explains itself with a hint and the
// field labels. Choosing another class clears the subject. Names are shown as text only (React escapes them).
export const ScopePicker: React.FC<ScopePickerProps> = ({ classes, classId, subjectId, locked, onChange }) => {
  const { t } = useChatLabels();
  const hintId = useId();
  const chosenClass = classes.find((c) => c.id === classId) ?? null;
  const chosenSubject = chosenClass?.subjects.find((s) => s.id === subjectId) ?? null;

  if (locked) {
    return <ScopeReadOnly classTitle={chosenClass?.name ?? ""} subjectName={chosenSubject?.name ?? null} />;
  }

  return (
    <div role="group" aria-label={t("aria.scope")} className="space-y-2">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Select
          label={t("scope.class.label")}
          id="chat-scope-class"
          className="min-h-[44px]"
          placeholder={t("scope.class.placeholder")}
          options={classes.map((c) => ({ value: c.id, label: c.name }))}
          value={chosenClass?.id ?? ""}
          aria-describedby={hintId}
          onChange={(event) => onChange({ classId: event.target.value || null, subjectId: null })}
        />
        <Select
          label={t("scope.subject.label")}
          id="chat-scope-subject"
          className="min-h-[44px]"
          placeholder={t("scope.subject.placeholder")}
          options={(chosenClass?.subjects ?? []).map((s) => ({ value: s.id, label: s.name }))}
          value={chosenSubject?.id ?? ""}
          disabled={chosenClass === null}
          aria-describedby={hintId}
          onChange={(event) => onChange({ classId: chosenClass?.id ?? null, subjectId: event.target.value || null })}
        />
      </div>
      <p id={hintId} className="text-xs text-text-muted">
        {t("chat.scopeHint")}
      </p>
    </div>
  );
};

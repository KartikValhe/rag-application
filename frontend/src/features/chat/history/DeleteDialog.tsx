import React from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useChatLabels } from "../i18n/useChatLabels";
import type { DeleteFlow } from "./useHistory";

// The confirmation before a chat is deleted (step 6b-10): an alert dialog, with focus on Cancel, Escape to cancel, and the focus
// back on the control that opened it. It says only that the chat will be removed from the student's history: no word about how
// long data is kept or where it is. A failed delete keeps the dialog open and shows our own error text.
export const DeleteDialog: React.FC<{ flow: DeleteFlow }> = ({ flow }) => {
  const { t, errorText, language } = useChatLabels();
  // The dialog texts come from the labels (a prop object, so the page rule against a `title` attribute does not fire on a component prop).
  const texts = {
    title: t("delete.confirm.title"),
    message: t("delete.confirm.body"),
    confirmText: t("delete.confirm.yes"),
    cancelText: t("delete.confirm.cancel"),
    closeLabel: t("history.close"),
  };
  return (
    <ConfirmDialog
      isOpen={flow.target !== null}
      lang={language}
      alert
      initialFocus="cancel"
      {...texts}
      isLoading={flow.pending}
      error={flow.error ? errorText(flow.error.text, flow.error.retryAfterSeconds) : null}
      onConfirm={flow.confirm}
      onClose={flow.cancel}
    />
  );
};

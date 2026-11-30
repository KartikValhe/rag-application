import React from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { useChatLabels } from "../i18n/useChatLabels";
import { AnswerView } from "../render/AnswerView";
import type { RenderMath } from "../render/AnswerView";
import { defaultRenderMath } from "../math/defaultMathRenderer";
import type { ChatTurnView } from "../controller/ChatTurnController";

export interface MessageListProps {
  turns: readonly ChatTurnView[];
  /** Show a skeleton instead of the list (the history step will use it). */
  loading?: boolean;
  /** The maths plug-in. Default: the one shared instance (a stable identity, so finished blocks are not rebuilt). */
  renderMath?: RenderMath;
}

// The messages of a chat (step 6b-6). Fed from the controller's state, never from the network.
// - A role="log" that does NOT announce by itself (aria-live off): status changes go to one separate polite region on the page,
//   so a screen reader is not read every token.
// - The question is plain text (React escapes it; line breaks are kept). The answer goes through AnswerView, the safe renderer.
// - Who speaks is written out ("You", "Study assistant"), so nothing depends on colour.
// - The list scrolls inside itself; long words wrap, so the page never scrolls sideways.
export const MessageList: React.FC<MessageListProps> = ({ turns, loading = false, renderMath = defaultRenderMath }) => {
  const { t } = useChatLabels();

  return (
    <div
      role="log"
      aria-live="off"
      aria-label={t("aria.messages")}
      className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-4"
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
        turns.map((item) => (
          <div key={item.id} className="mb-6 space-y-3">
            <div>
              <p className="text-xs font-semibold text-text-muted">{t("message.you")}</p>
              <p className="whitespace-pre-wrap break-words text-text [overflow-wrap:anywhere]">{item.question}</p>
            </div>
            {item.turn.text.length > 0 ? (
              <div>
                <p className="text-xs font-semibold text-text-muted">{t("chat.title")}</p>
                <div data-answer="">
                  <AnswerView text={item.turn.text} language={item.turn.language} renderMath={renderMath} />
                </div>
              </div>
            ) : null}
          </div>
        ))
      )}
    </div>
  );
};

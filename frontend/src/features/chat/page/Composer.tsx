import { forwardRef, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useChatLabels } from "../i18n/useChatLabels";
import { mapChatErrorCode } from "../errors/chatErrors";
import { canSendQuestion, decideEnter, questionStatus } from "./composerKeys";

export interface ComposerProps {
  /** A turn is running: Send is off and Enter sends nothing (the draft stays). */
  busy: boolean;
  /** Sending is possible at all: a class and subject are chosen and the controller is connected. */
  sendEnabled: boolean;
  /** Called with the cleaned question (prepareQuestion). The box is emptied right after. */
  onSend: (question: string) => void;
  /** Stop the running turn. The Stop button shows only while a turn runs (busy) and only when this is given. */
  onStop?: () => void;
  /** Told whenever the box goes from empty to not empty or back (step 6b-9): an edited question is a different question. */
  onDraftChange?: (hasText: boolean) => void;
  /** Injected input mode. Without it the pointer type decides: a coarse pointer (a finger) is a touch device. */
  touchInput?: boolean;
}

const MAX_ROWS = 6;

function pointerIsCoarse(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

// The question box (step 6b-6).
// - Enter sends and Shift+Enter makes a newline on a hardware keyboard; on a touch device Enter makes a newline and the Send button sends.
// - Never sends while an input method is composing (Marathi keyboards): the rule is in composerKeys.ts.
// - The draft lives in this component's state only: never in storage, never logged, never in the address or an attribute, and it is
//   lost when the page is left. The counter and the limit come from the same rule that checks the question before sending.
// - The box grows with its lines up to MAX_ROWS and then scrolls inside itself.
// - While a turn runs, a Stop button (44 px, a real button, so Enter and Space work) sits beside Send. After a send the focus is in the
//   box, so a press of the Send button does not leave it on a button that turns off.
export const Composer = forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer({ busy, sendEnabled, onSend, onStop, onDraftChange, touchInput }, outerRef) {
  const { t, errorText } = useChatLabels();
  const [text, setText] = useState("");
  const [rows, setRows] = useState(1);
  const draftRef = useRef("");
  const composingRef = useRef(false);
  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const counterId = useId();
  const problemId = useId();

  const setRefs = useCallback(
    (node: HTMLTextAreaElement | null) => {
      innerRef.current = node;
      if (typeof outerRef === "function") outerRef(node);
      else if (outerRef) outerRef.current = node;
    },
    [outerRef],
  );

  const hasText = text.trim().length > 0;
  useEffect(() => {
    onDraftChange?.(hasText);
  }, [hasText, onDraftChange]);

  const touch = touchInput ?? pointerIsCoarse();
  const status = useMemo(() => questionStatus(text), [text]);
  const canSend = canSendQuestion(status, { busy, enabled: sendEnabled });
  const problem = status.tooLong ? mapChatErrorCode("message_too_long") : null;

  // Grow with the lines. In a browser the wrapped lines are measured; where nothing can be measured (a test) the line breaks count.
  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    let next = Math.min(MAX_ROWS, text.split("\n").length);
    if (el.scrollHeight > 0 && typeof getComputedStyle === "function") {
      el.rows = 1;
      const css = getComputedStyle(el);
      const line = parseFloat(css.lineHeight);
      const padding = (parseFloat(css.paddingTop) || 0) + (parseFloat(css.paddingBottom) || 0);
      if (Number.isFinite(line) && line > 0) next = Math.max(1, Math.min(MAX_ROWS, Math.round((el.scrollHeight - padding) / line)));
    }
    el.rows = next;
    setRows(next);
  }, [text]);

  // The one place a question leaves the box. It reads the draft from the ref, so a second Enter or click in the same moment
  // finds the box already empty and sends nothing (no double submit).
  const submit = () => {
    const current = questionStatus(draftRef.current);
    if (!canSendQuestion(current, { busy, enabled: sendEnabled }) || current.prepared === null) return;
    draftRef.current = "";
    setText("");
    onSend(current.prepared);
    innerRef.current?.focus();
  };

  return (
    <form
      onSubmit={(event) => event.preventDefault()}
      className="shrink-0 space-y-1 border-t border-border bg-surface px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
    >
      <div className="flex items-end gap-2">
        <textarea
          ref={setRefs}
          id="chat-composer"
          rows={rows}
          value={text}
          aria-label={t("aria.composer")}
          aria-invalid={status.tooLong}
          aria-describedby={problem ? `${counterId} ${problemId}` : counterId}
          placeholder={t("composer.placeholder")}
          enterKeyHint="enter"
          autoComplete="off"
          autoCapitalize="sentences"
          className="input-base min-h-[44px] max-h-40 min-w-0 flex-1 resize-none overflow-y-auto"
          onChange={(event) => {
            draftRef.current = event.target.value;
            setText(event.target.value);
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          onKeyDown={(event) => {
            const decision = decideEnter(
              {
                key: event.key,
                shiftKey: event.shiftKey,
                ctrlKey: event.ctrlKey,
                altKey: event.altKey,
                metaKey: event.metaKey,
                isComposing: event.nativeEvent.isComposing,
                keyCode: event.keyCode,
              },
              { touch, composing: composingRef.current },
            );
            if (decision === "send") {
              event.preventDefault();
              submit();
            }
          }}
        />
        {busy && onStop ? (
          <Button type="button" variant="outline" className="min-h-[44px] min-w-[44px] shrink-0" onClick={onStop}>
            {t("composer.stop")}
          </Button>
        ) : null}
        <Button type="button" className="min-h-[44px] min-w-[44px] shrink-0" disabled={!canSend} onClick={submit}>
          {t("composer.send")}
        </Button>
      </div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs">
        {problem ? (
          <p id={problemId} className="font-medium text-danger-text">
            {errorText(problem.text)}
          </p>
        ) : (
          <span />
        )}
        <span id={counterId} className={status.tooLong ? "font-semibold text-danger-text" : "text-text-muted"}>
          {t("composer.counter", { n: status.count })}
        </span>
      </div>
    </form>
  );
});

import { forwardRef, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Square } from "lucide-react";
import { useChatLabels } from "../i18n/useChatLabels";
import { mapChatErrorCode } from "../errors/chatErrors";
import { canSendQuestion, decideEnter, questionStatus, showCounter, stopTapIgnored } from "./composerKeys";

export interface ComposerProps {
  /** A turn is running: Send is replaced by Stop and Enter sends nothing (the draft stays). */
  busy: boolean;
  /** Sending is possible at all: a class and subject are chosen and the controller is connected. */
  sendEnabled: boolean;
  /** Called with the cleaned question (prepareQuestion). The box is emptied right after. */
  onSend: (question: string) => void;
  /** Stop the running turn. The round Stop button takes the place of Send while a turn runs (busy) and only when this is given. */
  onStop?: () => void;
  /** Told whenever the box goes from empty to not empty or back (step 6b-9): an edited question is a different question. */
  onDraftChange?: (hasText: boolean) => void;
  /** Injected input mode. Without it the pointer type decides: a coarse pointer (a finger) is a touch device. */
  touchInput?: boolean;
}

const MAX_ROWS = 6;

// One round icon button (44 px) for Send and for Stop. Both use the same box, so the one that is shown never moves.
const ROUND_BUTTON =
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-40";

function pointerIsCoarse(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

// The question box (steps 6b-6 and 6b-13).
// - A rounded pill with the box inside it and one round icon button at the right: Send, or Stop while a turn runs (the same place,
//   the same size). The old separate Stop button beside Send is gone; the names come from the label table.
// - Enter sends and Shift+Enter makes a newline on a hardware keyboard; on a touch device Enter makes a newline and the Send button sends.
// - Never sends while an input method is composing (Marathi keyboards): the rule is in composerKeys.ts.
// - The draft lives in this component's state only: never in storage, never logged, never in the address or an attribute, and it is
//   lost when the page is left. The counter and the limit come from the same rule that checks the question before sending. The counter
//   shows only from 80% of the limit (showCounter), and always when the question is too long.
// - The box grows with its lines up to MAX_ROWS (about six) and then scrolls inside itself.
// - Stop sits where Send was, so the second click of a double click on Send would land on it: a click with detail 2 or more does not
//   stop anything. Step 6b-12b: neither does a pointer tap in the first 400 ms after a send from this box (a slow double tap, or two
//   first clicks, would otherwise stop the answer it just started). Keyboard presses (detail 0) always stop, and so does any tap
//   later (composerKeys.ts: stopTapIgnored). After a send the focus is in the box, so a press of the Send button does not leave it on
//   a button that is replaced.
export const Composer = forwardRef<HTMLTextAreaElement, ComposerProps>(function Composer({ busy, sendEnabled, onSend, onStop, onDraftChange, touchInput }, outerRef) {
  const { t, errorText } = useChatLabels();
  const [text, setText] = useState("");
  const [rows, setRows] = useState(1);
  const draftRef = useRef("");
  const composingRef = useRef(false);
  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  // When this box last sent a question (performance.now), or null. Only the guard against a double tap on Stop reads it.
  const sentAtRef = useRef<number | null>(null);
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
  const counterShown = showCounter(status);
  const describedBy = [counterShown ? counterId : null, problem ? problemId : null].filter(Boolean).join(" ") || undefined;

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
    sentAtRef.current = performance.now();
    onSend(current.prepared);
    innerRef.current?.focus();
  };

  return (
    <form onSubmit={(event) => event.preventDefault()} className="shrink-0 bg-background px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-4">
      <div data-testid="composer-column" className="mx-auto w-full max-w-3xl space-y-1">
        <div
          data-testid="composer-pill"
          className="flex items-end gap-2 rounded-3xl border border-border bg-surface py-1.5 pl-4 pr-1.5 shadow-sm focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/30"
        >
          <textarea
            ref={setRefs}
            id="chat-composer"
            rows={rows}
            value={text}
            aria-label={t("aria.composer")}
            aria-invalid={status.tooLong}
            aria-describedby={describedBy}
            placeholder={t("composer.placeholder")}
            enterKeyHint="enter"
            autoComplete="off"
            autoCapitalize="sentences"
            className="min-h-[44px] max-h-40 min-w-0 flex-1 resize-none overflow-y-auto border-0 bg-transparent px-0 py-2.5 text-base text-text placeholder:text-text-subtle focus:outline-none focus:ring-0"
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
          <div data-testid="composer-action" className="shrink-0">
            {busy && onStop ? (
              <button
                key="stop"
                type="button"
                aria-label={t("composer.stop")}
                className={ROUND_BUTTON}
                onClick={(event) => {
                  // The second tap of a double tap on Send lands here (Stop sits where Send was): it stops nothing.
                  if (stopTapIgnored({ detail: event.detail, sentAtMs: sentAtRef.current, nowMs: performance.now() })) return;
                  onStop();
                }}
              >
                <Square className="h-4 w-4 fill-current" aria-hidden="true" />
              </button>
            ) : (
              <button key="send" type="button" aria-label={t("composer.send")} className={ROUND_BUTTON} disabled={!canSend} onClick={submit}>
                <ArrowUp className="h-5 w-5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        {problem || counterShown ? (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 px-3 text-xs">
            {problem ? (
              <p id={problemId} className="font-medium text-danger-text">
                {errorText(problem.text)}
              </p>
            ) : (
              <span />
            )}
            {counterShown ? (
              <span id={counterId} className={status.tooLong ? "font-semibold text-danger-text" : "text-text-muted"}>
                {t("composer.counter", { n: status.count })}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </form>
  );
});

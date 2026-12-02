import React, { useEffect, useState } from "react";
import { cn } from "@/utils/cn";
import { useChatLabels } from "../i18n/useChatLabels";
import type { Timers } from "../controller/time";
import { prefersReducedMotion } from "./reducedMotion";
import { THINKING_SLOW_MS } from "./thinkingRules";

export interface ThinkingIndicatorProps {
  /** The timers for the 8-second line. Injected so a test moves time by hand. Default: the browser's. */
  timers?: Timers;
  /** After how long without text the extra line is added (ms). */
  slowAfterMs?: number;
}

const BROWSER_TIMERS: Timers = {
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};

// The three animation names carry their own delay (tailwind.config.js), so the dots take turns without an inline style.
const DOT_ANIMATIONS = ["motion-safe:animate-thinking-dot", "motion-safe:animate-thinking-dot-b", "motion-safe:animate-thinking-dot-c"] as const;

// The "thinking" state of the assistant position (step 6b-13): three dots from Send until the first token, and after 8 seconds without
// any text a quiet extra line. The component exists only while the turn is thinking (the caller decides with isThinking), so it
// appears at once and its timer is cleared the moment it goes away.
//  - The dots are hidden from screen readers and are NOT a live region. The one polite status region of the page says "Thinking…"
//    once at Send; nothing is announced while waiting, and the extra line is not announced either.
//  - With prefers-reduced-motion the dots are static: no animation class at all (and the classes are the motion-safe form anyway).
//    The texts are the same either way.
export const ThinkingIndicator: React.FC<ThinkingIndicatorProps> = ({ timers = BROWSER_TIMERS, slowAfterMs = THINKING_SLOW_MS }) => {
  const { t } = useChatLabels();
  const [slow, setSlow] = useState(false);
  const reduce = prefersReducedMotion();

  useEffect(() => {
    const handle = timers.setTimeout(() => setSlow(true), slowAfterMs);
    return () => timers.clearTimeout(handle);
  }, [timers, slowAfterMs]);

  return (
    <div className="space-y-1">
      <div data-testid="thinking-indicator" aria-hidden="true" className="flex h-6 items-center gap-1.5">
        {DOT_ANIMATIONS.map((animation) => (
          <span key={animation} data-testid="thinking-dot" className={cn("h-2 w-2 rounded-full bg-text-subtle", reduce ? null : animation)} />
        ))}
      </div>
      {slow ? <p className="text-sm text-text-muted">{t("thinking.slow")}</p> : null}
    </div>
  );
};

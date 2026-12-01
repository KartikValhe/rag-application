import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { countdownLabel } from "../page/OutcomeNotice";
import { createWaitCountdown, type WaitCountdown } from "../controller/waitCountdown";
import { createPoller, pollDelayMs, POLL_CAP_MS, type PollCheck } from "../controller/pendingPoller";
import { useChatLabels } from "../i18n/useChatLabels";

// DEVELOPMENT-ONLY section of the render lab: the countdown and the polling (step 6b-9). No backend, no storage, no logging.
//  - Three fake countdowns (5 s, 90 s, 300 s) run on the real clock. "Sleep 30 s" moves a fake clock offset forward WITHOUT any timer
//    running (like a locked phone) and then reads the clock, so the number must jump to the right value at once.
//  - A fake poller that you step by hand: a virtual clock, a virtual timer, and a reply you choose. "Step" runs the next slot.
// Check on a phone: the countdown text changes once a second, the number is right after a sleep, above 120 s it says "a few minutes".
const LIMITS_LAB_MARKER = "LIMITS_LAB_MARKER";

const BUTTON = "min-h-[44px] rounded-md border border-border px-4 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50";

// ---- fake countdowns ----

const FakeCountdown: React.FC<{ seconds: number }> = ({ seconds }) => {
  const { t } = useChatLabels();
  const offset = useRef(0);
  const store = useRef<{ wait: WaitCountdown; listeners: Set<() => void>; version: number } | null>(null);
  if (store.current === null) {
    const listeners = new Set<() => void>();
    const holder = { wait: null as unknown as WaitCountdown, listeners, version: 0 };
    holder.wait = createWaitCountdown({
      clock: { now: () => Date.now() + offset.current },
      timers: { setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
      onChange: () => {
        holder.version += 1;
        listeners.forEach((l) => l());
      },
    });
    store.current = holder;
  }
  const current = store.current;
  useSyncExternalStore(
    (l) => {
      current.listeners.add(l);
      return () => {
        current.listeners.delete(l);
      };
    },
    () => current.version,
  );
  useEffect(() => () => current.wait.cancel(), [current]);
  const view = current.wait.view();
  return (
    <li data-lab-limits-countdown={seconds} className="rounded-md border border-border-subtle p-3">
      <p className="mb-2 text-xs font-semibold text-text-muted">Fake countdown of {seconds} s</p>
      <div className="mb-2 flex flex-wrap gap-2">
        <button type="button" className={BUTTON} onClick={() => current.wait.start(seconds)}>
          Start
        </button>
        <button
          type="button"
          className={BUTTON}
          onClick={() => {
            offset.current += 30_000;
            current.wait.refresh();
          }}
        >
          Sleep 30 s
        </button>
        <button type="button" className={BUTTON} onClick={() => current.wait.cancel()}>
          Cancel
        </button>
      </div>
      <p className="text-sm" data-testid={`lab-countdown-${seconds}`}>
        {view === null ? "Not started" : countdownLabel(t, view.display)}
      </p>
      <button type="button" className={`${BUTTON} mt-2`} disabled={view === null || view.phase === "counting"}>
        {t("error.retry")}
      </button>
    </li>
  );
};

// ---- a poller you step by hand ----

type Reply = "pending" | "throttled" | "found" | "failed";

interface Virtual {
  now: number;
  timer: { at: number; cb: () => void } | null;
}

const FakePoller: React.FC = () => {
  const { t } = useChatLabels();
  const virtual = useRef<Virtual>({ now: 0, timer: null });
  const reply = useRef<Reply>("pending");
  const [log, setLog] = useState<string[]>([]);
  const [state, setState] = useState<"idle" | "polling" | "found" | "gave_up">("idle");
  const [replyShown, setReplyShown] = useState<Reply>("pending");
  const poller = useMemo(
    () =>
      createPoller<string>({
        clock: { now: () => virtual.current.now },
        timers: {
          setTimeout: (cb, ms) => {
            virtual.current.timer = { at: virtual.current.now + ms, cb };
            return 1;
          },
          clearTimeout: () => {
            virtual.current.timer = null;
          },
        },
      }),
    [],
  );
  useEffect(() => () => poller.cancel(), [poller]);
  const note = (line: string) => setLog((old) => [...old.slice(-14), line]);

  const start = () => {
    virtual.current = { now: 0, timer: null };
    setLog([]);
    setState("polling");
    poller.start({
      check: async (): Promise<PollCheck<string>> => {
        const r = reply.current;
        note(`t = ${Math.round(virtual.current.now / 1000)} s: a check, the reply is "${r}"`);
        if (r === "found") return { kind: "found", value: "stored" };
        if (r === "throttled") return { kind: "throttled" };
        if (r === "failed") return { kind: "failed" };
        return { kind: "pending" };
      },
      onFound: () => setState("found"),
      onGiveUp: () => setState("gave_up"),
    });
  };
  const step = () => {
    const timer = virtual.current.timer;
    if (timer === null) return;
    virtual.current.now = timer.at;
    virtual.current.timer = null;
    timer.cb();
  };
  const choose = (r: Reply) => {
    reply.current = r;
    setReplyShown(r);
  };

  return (
    <div className="rounded-md border border-border-subtle p-3">
      <p className="mb-2 text-xs font-semibold text-text-muted">
        Fake poller (virtual time; first checks at 3, 8, 16, 29 s, then every 15 s; the cap is {Math.round(POLL_CAP_MS / 1000)} s; next wait now {pollDelayMs(0) / 1000} s)
      </p>
      <div className="mb-2 flex flex-wrap gap-2">
        <button type="button" className={BUTTON} onClick={start}>
          Start
        </button>
        <button type="button" className={BUTTON} onClick={step} disabled={state !== "polling"}>
          Step
        </button>
        <button
          type="button"
          className={BUTTON}
          onClick={() => {
            poller.cancel();
            setState("idle");
          }}
        >
          Cancel
        </button>
      </div>
      <div className="mb-2 flex flex-wrap gap-2" role="group" aria-label="Reply of the next check">
        {(["pending", "throttled", "failed", "found"] as const).map((r) => (
          <button key={r} type="button" className={BUTTON} aria-pressed={replyShown === r} onClick={() => choose(r)}>
            {r}
          </button>
        ))}
      </div>
      <p className="text-sm" data-testid="lab-poller-state">
        {state === "polling" ? t("poll.working") : state === "found" ? "The stored answer arrived" : state === "gave_up" ? t("stream.interrupted") : "Not started"}
      </p>
      <ul className="mt-2 text-xs text-text-muted">
        {log.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </div>
  );
};

const LimitsLab: React.FC = () => (
  <section data-marker={LIMITS_LAB_MARKER} className="mb-8 rounded-lg border border-border bg-surface-card p-4">
    <h2 className="mb-1 text-lg font-semibold text-text">Limits (countdown and polling)</h2>
    <p className="mb-3 text-sm text-text-muted">Fake data only. The countdown is read from the clock, so it must be right after Sleep 30 s. The poller never runs by itself here: press Step.</p>
    <ul className="mb-4 space-y-3">
      {[5, 90, 300].map((s) => (
        <FakeCountdown key={s} seconds={s} />
      ))}
    </ul>
    <FakePoller />
  </section>
);

export default LimitsLab;

// The frame coalescer (step 6b-7): many "something changed" calls inside one animation frame run the callback once.
//
// The turn controller keeps the raw answer text in memory and publishes it to the screen through this. A hundred tokens that arrive
// within one frame cost one render. The scheduler is injected (the browser's animation frame in production, a manual one in tests);
// this file touches no browser global.

export interface FrameScheduler {
  /** Ask for `cb` to run at the next frame. Returns a handle for cancel. */
  request(cb: () => void): unknown;
  cancel(handle: unknown): void;
}

export interface FrameCoalescer {
  /** Ask for a run at the next frame. Does nothing when one is already waiting. */
  schedule(): void;
  /** Run now, and drop the waiting frame (it would only repeat the run). */
  flushNow(): void;
  /** Drop the waiting frame without running. */
  cancel(): void;
  readonly pending: boolean;
}

export function createFrameCoalescer(frames: FrameScheduler, run: () => void): FrameCoalescer {
  let handle: unknown = null;
  let waiting = false;

  const drop = () => {
    if (!waiting) return;
    waiting = false;
    const h = handle;
    handle = null;
    frames.cancel(h);
  };

  return {
    schedule() {
      if (waiting) return;
      waiting = true;
      handle = frames.request(() => {
        waiting = false;
        handle = null;
        run();
      });
    },
    flushNow() {
      drop();
      run();
    },
    cancel: drop,
    get pending() {
      return waiting;
    },
  };
}

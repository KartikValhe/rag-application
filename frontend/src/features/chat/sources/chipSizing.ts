// The size of the number chip and of its touch area (step 6b-9, housekeeping, backlog B146). Plain constants and one class string, so a
// test can do the arithmetic of the box model (jsdom has no layout).
//
// The touch area is the chip's own box plus REACH on its left and right (a ::after box), 44 px tall. Two chips in a row are
// MARGIN apart on each side, so the gap between their visible boxes is 2 x MARGIN. The areas stay clear of each other when
// 2 x MARGIN is at least 2 x REACH. The visible chip has a minimum width, so the touch area is at least 44 px wide.
//
// Tailwind steps are 0.25 rem = 4 px at the usual 16 px root: min-w-8 = 32 px, mx-1.5 = 6 px, after:-inset-x-1.5 = 6 px.

export const CHIP_SIZING = {
  /** The visible chip is never narrower than this. */
  minVisibleWidthPx: 32,
  /** Space left and right of the chip (each side). */
  marginEachSidePx: 6,
  /** How far the touch area reaches beyond the visible chip, left and right. */
  hitReachPx: 6,
  /** The touch area is 44 px tall. */
  hitHeightPx: 44,
  minWidthClass: "min-w-8",
  marginClass: "mx-1.5",
  reachClass: "after:-inset-x-1.5",
} as const;

export const CHIP_CLASS =
  `relative ${CHIP_SIZING.marginClass} inline-flex ${CHIP_SIZING.minWidthClass} items-center justify-center rounded-md border border-border bg-surface-muted px-1 align-baseline text-[0.8em] font-semibold leading-snug text-primary ` +
  `after:absolute ${CHIP_SIZING.reachClass} after:top-1/2 after:h-11 after:-translate-y-1/2 after:content-[''] ` +
  "hover:bg-border-subtle focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

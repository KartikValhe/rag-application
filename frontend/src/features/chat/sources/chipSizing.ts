// The size of the number chip and of its touch area (step 6b-9, housekeeping, backlog B146). Plain constants and one class string, so a
// test can do the arithmetic of the box model (jsdom has no layout).
//
// The touch area is the chip's own box plus REACH on its left and right (a ::after box), 44 px tall. Two chips in a row are
// MARGIN apart on each side, so the gap between their visible boxes is 2 x MARGIN. The areas stay clear of each other when
// 2 x MARGIN is at least 2 x REACH. The visible chip has a minimum width, so the touch area is at least 44 px wide.
//
// Tailwind steps are 0.25 rem = 4 px at the usual 16 px root: min-w-8 = 32 px, mx-1.5 = 6 px.
// The ::after box is placed from the PADDING edge, which is inside the 1 px border, so an inset of the reach alone ends up 1 px short on
// each side and the box was 42 px wide (B200, measured in a real browser in 6b-12b). The inset is therefore reach + border = 7 px, written
// in square brackets (the value is not on Tailwind's 4 px scale): the box then reaches exactly 6 px past the drawn chip and is 44 px wide.

export const CHIP_SIZING = {
  /** The visible chip is never narrower than this. */
  minVisibleWidthPx: 32,
  /** Space left and right of the chip (each side). */
  marginEachSidePx: 6,
  /** How far the touch area reaches beyond the visible chip (its border box), left and right. */
  hitReachPx: 6,
  /** The chip's border: the ::after box starts inside it, so the inset is the reach plus this. */
  borderPx: 1,
  /** The touch area is 44 px tall. */
  hitHeightPx: 44,
  minWidthClass: "min-w-8",
  marginClass: "mx-1.5",
  reachClass: "after:-inset-x-[7px]",
} as const;

export const CHIP_CLASS =
  `relative ${CHIP_SIZING.marginClass} inline-flex ${CHIP_SIZING.minWidthClass} items-center justify-center rounded-md border border-border bg-surface px-1 align-baseline text-[0.8em] font-semibold leading-snug text-primary ` +
  `after:absolute ${CHIP_SIZING.reachClass} after:top-1/2 after:h-11 after:-translate-y-1/2 after:content-[''] ` +
  "hover:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

/** The student prefers reduced motion (an operating-system setting). Without a media-query API (a test, an old browser) it is off. */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

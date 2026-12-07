// Step 6b-12b (flow j): before a closing mark the chip keeps no gap on its right. The 6 px margin on each side is there to keep the touch
// areas of two chips apart; before a full stop or a comma it only pulled the mark away from the chip. The touch area (the ::after box)
// still reaches 6 px to the right, over the mark, which is harmless. The marks: the ASCII ones, the ellipsis and the Devanagari danda
// and double danda (the Marathi full stop).
export const TIGHT_END_MARKS: readonly string[] = [".", ",", ";", ":", "!", "?", ")", "]", "…", "।", "॥"];

/**
 * The class of the span around a chip that is followed by a closing mark: a negative right margin of the same size as the chip's own
 * (mx-1.5 on the chip button, -mr-1.5 on the wrapper; both are 0.375 rem), so the two cancel and the mark touches the chip.
 * A test keeps the chip's own margin and this one equal. A plain utility, not an arbitrary variant, so the reviewed class list of
 * the renderer stays free of arbitrary values.
 */
export const CITE_WRAP_TIGHT_CLASS = "inline -mr-1.5";

/** Does the text that follows a chip start with a closing mark? (Only the first character counts; a space or a word does not.) */
export function chipEndsTight(next: unknown): boolean {
  if (typeof next !== "string" || next.length === 0) return false;
  const first = String.fromCodePoint(next.codePointAt(0) as number);
  return TIGHT_END_MARKS.includes(first);
}

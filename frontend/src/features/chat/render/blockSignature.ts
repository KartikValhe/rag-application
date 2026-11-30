// A signature of one block of the parsed tree, used to decide whether a finished block must be rendered again (step 6b-5b).
//
// Choice: JSON of the block. A block holds only plain data (type, text, children, small flags and numbers), so the JSON holds
// every field that can change what is drawn, and two different blocks never give the same string. There is no hand-written list
// of fields that could miss a new one. The cost is linear in the size of the block, far below the cost of drawing it.

let fallbackCounter = 0;

export function blockSignature(node: unknown): string {
  try {
    return JSON.stringify(node) ?? "";
  } catch {
    // A value that cannot be turned into text (a cycle, a BigInt) never matches another: it is simply drawn again.
    fallbackCounter += 1;
    return `unsignable:${fallbackCounter}`;
  }
}

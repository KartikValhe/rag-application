// Stored messages (oldest first) paired into turns: a question and its answer (step 6b-10). Pure.
//
// A page of history can start in the middle of a pair: its first message is an answer whose question is on the older page. While an
// older page exists that answer is held back (it would show with no question), and it appears when the older page arrives.
import type { MessageItem } from "../api/chatRestSchemas.ts";

export interface StoredPair {
  question: MessageItem | null;
  answer: MessageItem | null;
}

export function pairMessages(rows: readonly MessageItem[], hasEarlier: boolean): StoredPair[] {
  const pairs: StoredPair[] = [];
  let waiting: MessageItem | null = null;
  rows.forEach((row, index) => {
    if (row.role === "user") {
      // Two questions in a row: the first one never got an answer row.
      if (waiting !== null) pairs.push({ question: waiting, answer: null });
      waiting = row;
      return;
    }
    if (waiting !== null) {
      pairs.push({ question: waiting, answer: row });
      waiting = null;
      return;
    }
    // An answer with no question before it: held back at the start of a page while older messages exist.
    if (index === 0 && hasEarlier) return;
    pairs.push({ question: null, answer: row });
  });
  if (waiting !== null) pairs.push({ question: waiting, answer: null });
  return pairs;
}

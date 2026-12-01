// Pure parts of the history list and of the stored chat (step 6b-10): the numbers, the id check, the cursor cap and the date.
// No React, no network, no clock, so node:test runs it.

/** One page of the history list. The contract allows 1 to 50. */
export const HISTORY_PAGE_SIZE = 20;
/** The most chats the list ever loads (five pages). After it the list says so and asks no more. */
export const HISTORY_MAX_ROWS = 100;
/** One page of stored messages (the contract default). Newest page first. */
export const MESSAGES_PAGE_SIZE = 30;
/** The most stored messages one open chat ever holds (ten pages). */
export const MESSAGES_MAX_LOADED = 300;

// Contract section 1: ids are canonical uuids. Checked before ANY request that has an id from the address.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isConversationId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

/** The cursor for the next page, or null when the server has no more or the overall cap of loaded rows is reached. */
export function nextHistoryCursor(nextCursor: string | null, loadedRows: number): string | null {
  if (nextCursor === null || loadedRows >= HISTORY_MAX_ROWS) return null;
  return nextCursor;
}

/**
 * The date of a chat in the UI language, always with Latin digits (the numbering system is fixed, also for Marathi).
 * Anything that is not a date gives an empty text. `timeZone` is for tests; the screen uses the student's own.
 */
export function formatChatDate(iso: string, language: "en" | "mr", timeZone?: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  try {
    const locale = language === "mr" ? "mr-IN-u-nu-latn" : "en-IN-u-nu-latn";
    return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", numberingSystem: "latn", ...(timeZone ? { timeZone } : {}) }).format(new Date(time));
  } catch {
    return "";
  }
}

// Pure text helpers for labels: slot substitution and language choice.
import { en } from "./en.ts";
import { mr } from "./mr.ts";
import type { LabelKey } from "./labelKeys.ts";
import type { UiLanguage } from "./language.ts";
import type { ChatErrorText } from "../errors/chatErrorTexts.ts";

/** Shown in place of a slot whose value is missing or not a finite number. Visible, harmless, no braces. */
export const SLOT_FALLBACK = "…";

export interface SlotParams {
  n?: number | string;
}

/**
 * Replaces every "{n}" with the value, the same way fillRetrySlot does in chatErrors.ts.
 * A missing, NaN or infinite value gives SLOT_FALLBACK. A string value is kept as plain text (React escapes it).
 */
export function fillSlots(text: string, params: SlotParams = {}): string {
  const n = params.n;
  const ok = typeof n === "string" || (typeof n === "number" && Number.isFinite(n));
  return text.split("{n}").join(ok ? String(n) : SLOT_FALLBACK);
}

const TABLES: Record<UiLanguage, Record<string, string>> = { en, mr };

/** The text of a label. Marathi only when allowed by the flag. An unknown key shows the key, never a crash. */
export function translate(key: LabelKey, language: UiLanguage, marathiEnabled: boolean, params?: SlotParams): string {
  const table = language === "mr" && marathiEnabled ? TABLES.mr : TABLES.en;
  const text = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : key;
  return fillSlots(text, params);
}

/** The text of a chat error row (chatErrorTexts.ts) in the right language. Marathi only when allowed by the flag. */
export function pickErrorText(text: ChatErrorText, language: UiLanguage, marathiEnabled: boolean): string {
  return language === "mr" && marathiEnabled ? text.mr : text.en;
}

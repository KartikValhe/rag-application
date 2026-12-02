// The ONE list of languages the chat screen's own texts can be shown in (step 6b-14).
// To add a language: add one entry here (code, its name in its own language, whether the Marathi build flag must be on) and its labels in
// en.ts / mr.ts style tables. The Settings radio group and the checks in languagePreference.ts both read this list, nothing else.
// No React, no storage, no environment: node:test can run it.
import type { UiLanguage } from "./language";

export interface LanguageOption {
  /** The code that is stored and used as the lang attribute. */
  readonly code: UiLanguage;
  /** The language's name written in that language. */
  readonly nativeName: string;
  /** True when the language is available only while the frontend-authored Marathi build flag (marathiFlag.ts) is on. */
  readonly requiresMarathiFlag: boolean;
}

export const LANGUAGE_OPTIONS: readonly LanguageOption[] = [
  { code: "en", nativeName: "English", requiresMarathiFlag: false },
  { code: "mr", nativeName: "मराठी", requiresMarathiFlag: true },
];

/** The languages offered in this build: with the flag off, only those that do not need it. */
export function availableLanguages(marathiEnabled: boolean): readonly LanguageOption[] {
  return LANGUAGE_OPTIONS.filter((option) => marathiEnabled || !option.requiresMarathiFlag);
}

/** True only for a code that is in the list (exact match). Anything else, of any type, is false. */
export function isLanguageCode(value: unknown): value is UiLanguage {
  return typeof value === "string" && LANGUAGE_OPTIONS.some((option) => option.code === value);
}

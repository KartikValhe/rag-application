// The UI language choice, stored as a language code only. THIS IS THE ONLY FILE IN features/chat THAT TOUCHES BROWSER STORAGE,
// and it uses exactly one key. The source guard (__tests__/source_guard.test.ts) enforces both rules.
// The chat stores no text of any question or answer. (The branding module may cache PUBLIC branding only, under app_branding_<tenant>: B199.)
// The storage object is injected, so every function here is testable without a browser.
import { defaultLanguageFromNavigator, type UiLanguage } from "./language.ts";
import { isLanguageCode } from "./languageOptions.ts";

export const LANGUAGE_STORAGE_KEY = "chat_ui_language";

export interface LanguageStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Only the exact codes of the language list (languageOptions.ts) are accepted. Everything else (hi, unknown, markup, other case) is ignored. */
function parse(raw: unknown): UiLanguage | null {
  return isLanguageCode(raw) ? raw : null;
}

/** The browser's storage, or null when it is not available or blocked. */
export function getBrowserStorage(): LanguageStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The stored choice, or null when none is valid. With the flag off the result is always "en". */
export function readLanguagePreference(storage: LanguageStorage | null, marathiEnabled: boolean): UiLanguage | null {
  if (!marathiEnabled) return "en";
  if (!storage) return null;
  try {
    return parse(storage.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** Stores a code of the language list. Returns false (and stores nothing) for any other value, with the flag off, or when storage fails. */
export function writeLanguagePreference(storage: LanguageStorage | null, language: unknown, marathiEnabled: boolean): boolean {
  const value = parse(language);
  if (!marathiEnabled || !storage || value === null) return false;
  try {
    storage.setItem(LANGUAGE_STORAGE_KEY, value);
    return true;
  } catch {
    return false;
  }
}

/** The UI language: the stored choice, else the browser language, else English. With the flag off, always "en". */
export function resolveUiLanguage(storage: LanguageStorage | null, navigatorLanguage: unknown, marathiEnabled: boolean): UiLanguage {
  if (!marathiEnabled) return "en";
  return readLanguagePreference(storage, marathiEnabled) ?? defaultLanguageFromNavigator(navigatorLanguage, marathiEnabled);
}

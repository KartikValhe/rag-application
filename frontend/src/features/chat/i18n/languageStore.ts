// The current UI language, shared by every component through useSyncExternalStore (no context wrapper needed).
// Storage is touched only through languagePreference.ts. With the Marathi flag off the language is always "en".
import { isMarathiUiEnabled } from "./marathiFlag";
import { getBrowserStorage, resolveUiLanguage, writeLanguagePreference } from "./languagePreference";
import { isLanguageCode } from "./languageOptions";
import type { UiLanguage } from "./language";

let current: UiLanguage | undefined;
const listeners = new Set<() => void>();

const browserLanguage = (): string | undefined => (typeof navigator === "undefined" ? undefined : navigator.language);

/** The UI language now. Resolved once (stored choice, else browser language, else English), then kept in memory. */
export function getUiLanguage(): UiLanguage {
  if (!isMarathiUiEnabled()) return "en";
  if (current === undefined) current = resolveUiLanguage(getBrowserStorage(), browserLanguage(), true);
  return current;
}

/** The user's choice. Only the codes of the language list are accepted, and nothing happens with the flag off. */
export function setUiLanguage(language: UiLanguage): void {
  if (!isMarathiUiEnabled() || !isLanguageCode(language)) return;
  writeLanguagePreference(getBrowserStorage(), language, true);
  current = language;
  listeners.forEach((listener) => listener());
}

export function subscribeUiLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** For tests: forget the in-memory choice so the next read starts from storage and the browser language again. */
export function resetLanguageStore(): void {
  current = undefined;
  listeners.forEach((listener) => listener());
}

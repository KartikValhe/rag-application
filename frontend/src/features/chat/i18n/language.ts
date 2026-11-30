// Pure language helpers of the chat feature. No React, no storage, no environment.

/** The two languages we write labels in. */
export type UiLanguage = "en" | "mr";

/**
 * Value of the lang attribute for a language that comes from data (meta.language, message.language).
 * en, mr and hi are kept. "unknown", undefined and anything else give undefined, so React omits the attribute.
 */
export function langAttr(language: string | null | undefined): "en" | "mr" | "hi" | undefined {
  return language === "en" || language === "mr" || language === "hi" ? language : undefined;
}

/**
 * The language to write a frontend text in, for a turn.
 * The turn's language when it is en or mr and Marathi is allowed by the build flag, otherwise the UI language, otherwise English.
 * With the flag off the result is always en.
 */
export function pickTextLanguage(turnLanguage: unknown, uiLanguage: UiLanguage, marathiEnabled: boolean): UiLanguage {
  if (turnLanguage === "en") return "en";
  if (turnLanguage === "mr" && marathiEnabled) return "mr";
  return marathiEnabled && uiLanguage === "mr" ? "mr" : "en";
}

/** First-visit language from navigator.language. mr (also mr-IN) only when the flag is on. */
export function defaultLanguageFromNavigator(navigatorLanguage: unknown, marathiEnabled: boolean): UiLanguage {
  if (!marathiEnabled || typeof navigatorLanguage !== "string") return "en";
  return /^mr(-|$)/i.test(navigatorLanguage) ? "mr" : "en";
}

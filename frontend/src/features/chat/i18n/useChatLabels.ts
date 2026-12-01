// The hook the chat screens use for their own texts (labels and error texts).
// Texts that come from the server (answers, replace texts, refusal sentences, history content) never go through here.
import { useCallback, useSyncExternalStore } from "react";
import { fillSlots, pickErrorText, translate, type SlotParams } from "./format";
import { getUiLanguage, subscribeUiLanguage } from "./languageStore";
import { isMarathiUiEnabled } from "./marathiFlag";
import { pickTextLanguage, type UiLanguage } from "./language";
import type { LabelKey } from "./labelKeys";
import type { ChatErrorText } from "../errors/chatErrorTexts";

export interface ChatLabels {
  /** The text of a label in the UI language. "{n}" is filled from params. */
  t: (key: LabelKey, params?: SlotParams) => string;
  /** The current UI language. Always "en" when the Marathi flag is off. */
  language: UiLanguage;
  /** Whether frontend-authored Marathi is allowed in this build (see marathiFlag.ts). */
  marathiEnabled: boolean;
  /** The language to write a frontend text in for a turn: the turn's language when allowed, else the UI language, else English. */
  pickLanguage: (turnLanguage: unknown) => UiLanguage;
  /** An error text row in the UI language, with "{n}" filled from seconds. */
  errorText: (text: ChatErrorText, seconds?: number) => string;
  /** An error text row of a turn: in the turn's own language when it is en or mr (and allowed), else the UI language. */
  turnErrorText: (text: ChatErrorText, turnLanguage: unknown, seconds?: number) => string;
}

export function useChatLabels(): ChatLabels {
  const language = useSyncExternalStore(subscribeUiLanguage, getUiLanguage, getUiLanguage);
  const marathiEnabled = isMarathiUiEnabled();
  const t = useCallback((key: LabelKey, params?: SlotParams) => translate(key, language, marathiEnabled, params), [language, marathiEnabled]);
  const pickLanguage = useCallback((turnLanguage: unknown) => pickTextLanguage(turnLanguage, language, marathiEnabled), [language, marathiEnabled]);
  const errorText = useCallback(
    (text: ChatErrorText, seconds?: number) => fillSlots(pickErrorText(text, language, marathiEnabled), { n: seconds }),
    [language, marathiEnabled],
  );
  const turnErrorText = useCallback(
    (text: ChatErrorText, turnLanguage: unknown, seconds?: number) =>
      fillSlots(pickErrorText(text, pickTextLanguage(turnLanguage, language, marathiEnabled), marathiEnabled), { n: seconds }),
    [language, marathiEnabled],
  );
  return { t, language, marathiEnabled, pickLanguage, errorText, turnErrorText };
}

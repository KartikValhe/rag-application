import React from "react";
import { cn } from "@/utils/cn";
import { useChatLabels } from "../i18n/useChatLabels";
import { setUiLanguage } from "../i18n/languageStore";
import { availableLanguages, isLanguageCode } from "../i18n/languageOptions";

// The chat language choice (step 6b-14), shown on the Settings page. It replaces the two-button switch of 6b-4 and 6b-13.
//  - A real radio group: native radio inputs sharing one name, so Tab enters the group once and the arrow keys move and select.
//  - One option per entry of the language list (languageOptions.ts), each name written in its own language. With the Marathi build flag
//    off only English is offered, and nothing is said about other languages.
//  - A choice applies at once through the language store, which saves only the code (languagePreference.ts is the only file that
//    touches storage). This component never touches storage and never moves focus.
//  - The status line is a polite live region that is in the page from the start and stays empty until the user makes a choice.
// The group takes its visible name from a heading that the page owns (labelledBy).
export const LanguageRadioGroup: React.FC<{ labelledBy: string }> = ({ labelledBy }) => {
  const { language, marathiEnabled } = useChatLabels();
  const name = React.useId();
  const [announced, setAnnounced] = React.useState<string | null>(null);
  const options = availableLanguages(marathiEnabled);

  const choose = (code: string) => {
    if (!isLanguageCode(code)) return;
    const option = options.find((o) => o.code === code);
    if (!option) return;
    setUiLanguage(code);
    setAnnounced(option.nativeName);
  };

  return (
    <div>
      <div role="radiogroup" aria-labelledby={labelledBy} className="flex flex-col gap-2 sm:flex-row">
        {options.map((option) => (
          <label
            key={option.code}
            lang={option.code}
            className={cn(
              "flex min-h-[44px] min-w-[44px] cursor-pointer items-center gap-3 rounded-md border px-4 text-sm font-medium text-text focus-within:ring-2 focus-within:ring-primary",
              language === option.code ? "border-primary bg-primary/10" : "border-border bg-surface hover:bg-surface-hover",
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.code}
              checked={language === option.code}
              onChange={() => choose(option.code)}
              className="h-4 w-4 accent-primary focus:outline-none"
            />
            <span>{option.nativeName}</span>
          </label>
        ))}
      </div>
      <p role="status" aria-live="polite" className="mt-3 min-h-[1.25rem] text-sm text-text-muted">
        {announced === null ? "" : `Chat language set to ${announced}.`}
      </p>
    </div>
  );
};

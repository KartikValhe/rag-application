import React from "react";
import { cn } from "@/utils/cn";
import { useChatLabels } from "../i18n/useChatLabels";
import { setUiLanguage } from "../i18n/languageStore";
import type { UiLanguage } from "../i18n/language";

// A two-button language switch (English / Marathi). Hidden when the Marathi build flag is off.
// Real buttons, so Tab, Enter and Space work. Each button is at least 44 px square. The choice is stored as a code only.
const OPTIONS: Array<{ code: UiLanguage; labelKey: "language.en" | "language.mr" }> = [
  { code: "en", labelKey: "language.en" },
  { code: "mr", labelKey: "language.mr" },
];

export const LanguageSwitch: React.FC = () => {
  const { t, language, marathiEnabled } = useChatLabels();
  if (!marathiEnabled) return null;
  return (
    <div role="group" aria-label={t("language.label")} className="inline-flex overflow-hidden rounded-md border border-border">
      {OPTIONS.map(({ code, labelKey }) => {
        const selected = language === code;
        return (
          <button
            key={code}
            type="button"
            lang={code}
            aria-pressed={selected}
            onClick={() => setUiLanguage(code)}
            className={cn(
              "min-h-[44px] min-w-[44px] px-4 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-primary",
              selected ? "bg-primary text-primary-foreground" : "bg-surface text-text hover:bg-surface-hover",
            )}
          >
            {t(labelKey)}
          </button>
        );
      })}
    </div>
  );
};

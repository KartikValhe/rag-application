import React from "react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/layout/PageHeader";
import { usePermission } from "@/hooks/usePermission";
import { LanguageRadioGroup } from "@/features/chat/components/LanguageRadioGroup";

// The Settings page (step 6b-14): one page for the student, teacher and tenant admin portals, each inside its own layout (AppShell shows the
// sidebar of the signed-in role). Its only section is the chat language. The page text is app-level English; only the language names are
// written in their own language. The page stores nothing itself: the radio group goes through the language store.
// The platform admin has no chat and so no section: there is no route and no sidebar item for that role.
export const SettingsPage: React.FC = () => {
  const { can } = usePermission();
  const showChatLanguage = can("chat:use");
  return (
    <AppShell>
      <PageHeader title="Settings" />
      {showChatLanguage ? (
        <section aria-labelledby="settings-chat-language" className="max-w-2xl">
          <h2 id="settings-chat-language" className="text-lg font-semibold text-text">
            Chat language
          </h2>
          <p className="mb-4 mt-1 text-sm text-text-muted">Choose the language of the buttons and messages on the chat screen.</p>
          <LanguageRadioGroup labelledBy="settings-chat-language" />
        </section>
      ) : (
        <p className="text-sm text-text-muted">There are no settings for your account.</p>
      )}
    </AppShell>
  );
};

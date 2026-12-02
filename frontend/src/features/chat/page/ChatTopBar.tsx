import React from "react";
import { Link } from "react-router-dom";
import { History, SquarePen } from "lucide-react";
import { cn } from "@/utils/cn";
import { LanguageSwitch } from "../components/LanguageSwitch";
import { useChatLabels } from "../i18n/useChatLabels";
import { MoreMenu, type MoreMenuItem } from "./MoreMenu";
import { ScopeReadOnly } from "./ScopeReadOnly";

export interface ChatTopBarProps {
  /** The page's visually hidden h1 (the student's title, or the preview's). */
  heading: string;
  /** Step 6b-12a: the page is the teacher and admin preview (the badge and its line stay visible). */
  preview: boolean;
  /** The title of an opened, stored chat (untrusted text, drawn as one plain clamped text node), or null. */
  openTitle: string | null;
  /** The class and subject as a read-only pill, or null while they are not known (or not fixed yet). */
  scope: { classTitle: string; subjectName: string | null } | null;
  historyOpen: boolean;
  onToggleHistory: () => void;
  /** The address of a new chat (/chat, or /preview/chat). */
  newChatPath: string;
  onNewChat: (event: React.MouseEvent) => void;
  /** The items of the more menu. With none, no menu button is shown. */
  menuItems: readonly MoreMenuItem[];
}

const ICON_BUTTON =
  "inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-text-muted transition-colors hover:bg-surface-hover hover:text-text focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

// The slim top bar of the chat page (step 6b-13). Left: the History toggle and the chat title (the title of an opened chat, or "New
// chat"), with the scope pill beside or under it. Right: the language switch (compact, until 6b-14 moves it to Settings), the New
// chat link and the more menu. Every control is an icon with a text name from the label table (the icon itself is hidden from screen
// readers) and a 44 px target. The row of three text buttons it replaces is gone.
//  - New chat stays a real link to /chat (a new page, as before; while an answer is being written the page asks first).
//  - The more menu only has an item for a chat that exists; with no item there is no button.
//  - The stored title is untrusted text: one plain text node, clamped. Never an attribute, a tooltip, an address or the document title.
export const ChatTopBar: React.FC<ChatTopBarProps> = ({ heading, preview, openTitle, scope, historyOpen, onToggleHistory, newChatPath, onNewChat, menuItems }) => {
  const { t } = useChatLabels();
  return (
    <div data-testid="chat-header" className="shrink-0 border-b border-border bg-background">
      <div className="flex min-h-[56px] items-center gap-1 px-2 sm:gap-2 sm:px-3">
        <h1 className="sr-only">{heading}</h1>
        <button type="button" aria-label={t("history.open")} aria-expanded={historyOpen} className={cn(ICON_BUTTON, historyOpen && "bg-surface-muted text-text")} onClick={onToggleHistory}>
          <History className="h-5 w-5" aria-hidden="true" />
        </button>
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 px-1 sm:flex-row sm:items-center sm:gap-3">
          {openTitle !== null ? (
            <p data-testid="chat-open-title" className="min-w-0 line-clamp-1 text-sm font-medium text-text [overflow-wrap:anywhere]">
              {openTitle}
            </p>
          ) : (
            <p data-testid="chat-title-new" className="min-w-0 truncate text-sm font-medium text-text">
              {t("chat.new")}
            </p>
          )}
          {scope ? <ScopeReadOnly classTitle={scope.classTitle} subjectName={scope.subjectName} /> : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
          <LanguageSwitch compact />
          <Link to={newChatPath} aria-label={t("chat.new")} className={ICON_BUTTON} onClick={onNewChat}>
            <SquarePen className="h-5 w-5" aria-hidden="true" />
          </Link>
          {menuItems.length > 0 ? <MoreMenu items={menuItems} /> : null}
        </div>
      </div>
      {preview ? (
        // A fixed notice: no button, no close control. It stays for as long as the page is a preview.
        <div data-testid="preview-badge" className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pb-2 text-sm text-text-muted">
          <span className="inline-flex min-h-[24px] items-center rounded-full bg-primary px-3 text-xs font-semibold uppercase text-primary-foreground">{t("preview.badge")}</span>
          <span className="min-w-0 [overflow-wrap:anywhere]">{t("preview.note")}</span>
        </div>
      ) : null}
    </div>
  );
};

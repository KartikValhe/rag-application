import React from "react";
import { MessageSquare } from "lucide-react";

export interface StateBlockProps {
  heading: string;
  text: string;
  /** What the student can do next: always a link to the other main page, so this page is never a dead end. */
  action: React.ReactNode;
}

// A clear full-width state of the chat page: no classes, or chat switched off. A level-2 heading under the page title.
export const StateBlock: React.FC<StateBlockProps> = ({ heading, text, action }) => (
  <div className="px-4 py-6">
    <div className="flex flex-col items-center rounded-lg border border-dashed border-border p-8 text-center sm:p-12">
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-surface-muted text-text-subtle">
        <MessageSquare className="h-6 w-6" aria-hidden="true" />
      </div>
      <h2 className="text-base font-semibold text-text">{heading}</h2>
      {text.length > 0 ? <p className="mt-1 max-w-sm text-sm text-text-muted">{text}</p> : null}
      <div className="mt-5">{action}</div>
    </div>
  </div>
);

import React, { useState } from "react";
import { MemoryRouter, useInRouterContext } from "react-router-dom";
import { ROUTER_FUTURE } from "@/routerFuture";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import type { ChatRestApi } from "../api/chatApi";
import type { ConversationItem, FeedbackItem } from "../api/chatRestSchemas";
import { FeedbackControl } from "../feedback/FeedbackControl";
import { ConversationRow } from "../history/ConversationRow";
import { useChatLabels } from "../i18n/useChatLabels";

// DEVELOPMENT-ONLY section of the render lab: history rows, feedback controls and the confirmation dialog (step 6b-10). FAKE data only:
// no backend, no storage, no logging. Look at it on a phone: long and hostile titles stay plain, clamped text; the thumbs are 44 px;
// the dialog traps the focus and gives it back; the counter and the error states read well in both languages.
const HISTORY_LAB_MARKER = "HISTORY_LAB_MARKER";

const at = (n: number): string => `2026-11-${String(10 + (n % 18)).padStart(2, "0")}T09:${String(n % 60).padStart(2, "0")}:00Z`;
const make = (n: number, title: string | null, over: Partial<ConversationItem> = {}): ConversationItem => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  class: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: n % 2 === 0 ? "Class 10A" : "Class 9B" },
  subject: { id: "11111111-1111-4111-8111-111111111111", name: n % 3 === 0 ? "Physics" : "Mathematics" },
  title,
  created_at: at(n),
  last_message_at: at(n),
  message_count: 2,
  ...over,
});

const ch = (code: number): string => String.fromCharCode(code);
const HOSTILE = '<img src=x onerror="alert(1)"> **bold** [t](javascript:alert(1)) ![pixel](https://evil.example/p.png) $$x^2$$ <script>alert(2)</script> ' + ch(0x202e) + "rtl" + ch(0) + ch(7) + "end";
const SPECIAL: ConversationItem[] = [
  make(1, "A very long title without any spaces so that it must wrap and be clamped " + "x".repeat(240)),
  make(2, "विद्यार्थ्यांसाठी प्रश्नोत्तरे आणि समीकरणाच्या सिद्धांताबद्दल माहिती"),
  make(3, HOSTILE),
  make(4, "A chat with no subject", { subject: null }),
  make(5, null),
];
const MANY: ConversationItem[] = Array.from({ length: 40 }, (_, i) => make(10 + i, `Chat number ${i + 1}`));
const ROWS = [...SPECIAL, ...MANY];

const saved = (rating: "up" | "down", comment: string | null): FeedbackItem => ({ rating, comment, updated_at: "2026-12-01T10:00:00Z" });
const FAKE_OK: Pick<ChatRestApi, "putFeedback"> = { putFeedback: (_id, input) => Promise.resolve(saved(input.rating, input.comment ?? null)) };
const FAKE_SLOW: Pick<ChatRestApi, "putFeedback"> = { putFeedback: () => new Promise<FeedbackItem>(() => undefined) };
const FAKE_FAILS: Pick<ChatRestApi, "putFeedback"> = {
  putFeedback: () => Promise.reject({ isAxiosError: true, name: "AxiosError", response: { status: 500, data: { detail: { code: "internal_error", message: "x" } }, headers: {} } }),
};

const STATES: Array<{ name: string; api: Pick<ChatRestApi, "putFeedback">; initial: FeedbackItem | null }> = [
  { name: "Not rated yet (press a thumb, type, Send)", api: FAKE_OK, initial: null },
  { name: "Saved: thumbs up", api: FAKE_OK, initial: saved("up", null) },
  { name: "Saved: thumbs down with a comment (press Change feedback)", api: FAKE_OK, initial: saved("down", "Too short for my exam.") },
  { name: "The server never answers (Send stays busy)", api: FAKE_SLOW, initial: null },
  { name: "The server fails (the error text and Try again)", api: FAKE_FAILS, initial: null },
];

const BUTTON = "min-h-[44px] rounded-md border border-border px-4 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

const HistoryLab: React.FC = () => {
  const { t } = useChatLabels();
  const [dialog, setDialog] = useState(false);
  const texts = {
    title: t("delete.confirm.title"),
    message: t("delete.confirm.body"),
    confirmText: t("delete.confirm.yes"),
    cancelText: t("delete.confirm.cancel"),
    closeLabel: t("history.close"),
  };
  // Inside the app the lab already has a router; on its own (a test) it brings a small one for the row links.
  const inRouter = useInRouterContext();
  const content = (
    <section data-marker={HISTORY_LAB_MARKER} className="mb-8 rounded-lg border border-border bg-surface-card p-4">
      <h2 className="mb-3 text-lg font-semibold text-text">History and feedback</h2>
      <p className="mb-3 text-sm text-text-muted">Fake data only. The first rows are a long title, a Devanagari title, a hostile title, no subject and no title, then 40 plain rows.</p>

      <h3 className="mb-2 text-sm font-semibold uppercase text-text-muted">History rows</h3>
      <ul aria-label={t("aria.history.list")} className="mb-6 max-h-96 overflow-y-auto rounded-md border border-border-subtle">
        {ROWS.map((row, index) => (
          <ConversationRow key={row.id} conversation={row} canDelete={index % 7 !== 0} onDelete={() => setDialog(true)} />
        ))}
      </ul>

      <h3 className="mb-2 text-sm font-semibold uppercase text-text-muted">Feedback, each state</h3>
      <div className="mb-6 space-y-4">
        {STATES.map((state, index) => (
          <div key={state.name} className="rounded-md border border-border-subtle p-3">
            <p className="mb-2 text-xs text-text-muted">{state.name}</p>
            <FeedbackControl api={state.api} messageId={`00000000-0000-4000-8000-${String(900 + index).padStart(12, "0")}`} initial={state.initial} />
          </div>
        ))}
      </div>

      <h3 className="mb-2 text-sm font-semibold uppercase text-text-muted">Confirmation dialog</h3>
      <button type="button" className={BUTTON} onClick={() => setDialog(true)}>
        Show the confirmation dialog
      </button>
      <ConfirmDialog isOpen={dialog} alert initialFocus="cancel" {...texts} onConfirm={() => setDialog(false)} onClose={() => setDialog(false)} />
    </section>
  );
  return inRouter ? content : <MemoryRouter future={ROUTER_FUTURE}>{content}</MemoryRouter>;
};

export default HistoryLab;

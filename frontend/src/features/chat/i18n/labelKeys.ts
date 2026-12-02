// The ONE list of label keys of the chat screens, with a one-line note of where each label will be used.
// en.ts and mr.ts are both typed LabelTable, so TypeScript fails when a key is missing in either (or is not in this list).
// The note is data, not a comment, so the review script (scripts/print_chat_labels.ts) can print it.
// Later steps may add keys here under the same rules: a key only for a screen that is planned, a note, English, Marathi.
// "{n}" is the only slot. Its value is a number (seconds, a page, a count).

export const LABEL_WHERE = {
  // ----- scope picker (6b-6) -----
  "scope.class.label": "Scope picker (6b-6): label of the class field",
  "scope.class.placeholder": "Scope picker (6b-6): placeholder of the class field",
  "scope.subject.label": "Scope picker (6b-6): label of the subject field",
  "scope.subject.placeholder": "Scope picker (6b-6): placeholder of the subject field",
  "scope.subject.all": "Conversation row (6b-6): a stored chat with no subject, shown read-only",

  // ----- composer (6b-6, 6b-7) -----
  "composer.placeholder": "Composer (6b-6): placeholder of the question box",
  "composer.send": "Composer (6b-6, 6b-13): accessible name of the round icon send button inside the question box",
  "composer.stop": "Composer (6b-7, 6b-13): accessible name of the round icon stop button that takes the place of send while an answer is being written",
  "composer.counter": "Composer (6b-6): character counter, {n} typed of 500 allowed",

  // ----- new chat, history, delete (6b-10) -----
  "chat.new": "Chat page (6b-10, 6b-13): accessible name of the New chat icon in the top bar, and the title shown there for a chat that has not started",
  "history.title": "History sheet (6b-10): title",
  "history.open": "Chat page (6b-10, 6b-13): accessible name of the History icon button in the top bar that opens and closes the history list (the word History)",
  "history.back": "History view (6b-10): button that closes the history list and goes back to the chat area; needed on narrow screens, where the list replaces the chat",
  "history.more": "History view (6b-10): button that loads the next older page of the student's chats",
  "history.capped": "History view (6b-10): shown when the overall cap of listed chats is reached; {n} is that cap",
  "history.untitled": "History view (6b-10): the name of a chat that has no title yet (its title is the first question and is student text, shown as plain text)",
  "history.close": "History sheet (6b-10): close button",
  "history.empty": "History sheet (6b-10): empty state, no stored chats yet",
  "delete.action": "History sheet (6b-10): delete button of one chat; also (6b-13) the one item of the more menu in the top bar",
  "delete.confirm.title": "Delete confirmation (6b-10): title",
  "delete.confirm.body": "Delete confirmation (6b-10): what happens; says only that the chat leaves the student's history and promises nothing about retention or servers",
  "delete.confirm.yes": "Delete confirmation (6b-10): confirm button",
  "delete.confirm.cancel": "Delete confirmation (6b-10): cancel button",

  // ----- feedback (6b-10) -----
  "feedback.group": "Answer feedback (6b-10): accessible name of the group of the two thumb buttons",
  "feedback.counter": "Answer feedback (6b-10): character counter of the comment, {n} typed of 500 allowed",
  "feedback.sent": "Answer feedback (6b-10): shown after the rating was saved",
  "feedback.change": "Answer feedback (6b-10): button that reopens a saved rating so it can be changed (the contract replaces the old rating)",
  "feedback.up": "Answer feedback (6b-10): thumbs-up button",
  "feedback.down": "Answer feedback (6b-10): thumbs-down button",
  "feedback.comment.label": "Answer feedback (6b-10): label of the optional comment box",
  "feedback.comment.placeholder": "Answer feedback (6b-10): placeholder of the comment box",
  "feedback.submit": "Answer feedback (6b-10): submit button",

  // ----- sources panel (6b-8) -----
  "sources.title": "Sources sheet (6b-8): title",
  "sources.page": "Sources sheet (6b-8): a passage from page {n}",
  "sources.slide": "Sources sheet (6b-8): a passage from slide {n}",
  "sources.section": "Sources sheet (6b-8): a passage from a section",
  "sources.chip": "Answer (6b-8): accessible name of the small number chip in the answer text and of each source, for example Source 2; the number is the only variable part, never any document text",
  "sources.pages": "Sources panel (6b-8): location line of a passage that spans several pages, {n} is two page numbers joined by sources.rangeTo, for example 3 to 5",
  "sources.slides": "Sources panel (6b-8): location line of a passage that spans several slides, {n} is two slide numbers joined by sources.rangeTo, for example 2 to 4",
  "sources.rangeTo": "Sources panel (6b-8): the word between the first and the last number of a range, for example the to in Pages 3 to 5",

  // ----- outcome notices (6b-7) -----
  "notice.truncated": "Answer notice (6b-7): the answer was cut short",
  "notice.passages_only": "Answer notice (6b-7): only passages from the class material are shown",
  "notice.refused": "Answer notice (6b-7): the question was refused (the refusal sentence itself comes from the server)",
  "notice.schedule": "Answer notice (6b-7): the answer comes from the timetable",
  "notice.unknown": "Answer notice (6b-7): the server sent an outcome this version does not know; shown with the answer, never as an error",
  "notice.duplicate": "Turn notice (6b-7): the server says this question was already received (409); nothing is sent again, the stored answer comes with the history in 6b-10",

  // ----- limits, stream state (6b-7, 6b-9) -----
  "limit.retry": "Countdown under an error that offers Try again after a wait (6b-9): Try again in {n} seconds; the number is the seconds left, shown from 120 s down, and is not in a live region",
  "limit.retryMinutes": "Countdown (6b-9): shown instead of a number while more than 120 seconds are left, a plain Try again in a few minutes; the button stays off until the real time has passed",
  "limit.later": "Countdown (6b-10): shown instead of a number or a few minutes when the wait is longer than one hour (not for the daily limit, which has no countdown)",
  "limit.ready": "Countdown (6b-9): the wait is over and Try again is on; also the one announcement in the status region when the countdown ends",
  "poll.working": "Chat page (6b-9): small status while the app looks for an answer the server may still be writing or has stored (after the connection died, or after a 409); also announced once in the status region",
  "stream.reconnecting": "Streaming turn (6b-9): the stream stalled, trying to reconnect",
  "stream.interrupted": "Turn notice (6b-7, also 6b-9): the answer stopped part-way (the stream died, stalled, or the student pressed Stop); the student can ask again",

  // ----- empty and loading states, generic errors (6b-6 to 6b-10) -----
  "state.empty": "Chat page (6b-6, 6b-13): empty chat, invitation to ask a first question; since 6b-13 it is the short heading above the class and subject selects",
  "state.loading": "Chat page, history sheet (6b-6, 6b-10): loading",
  "error.generic": "Any chat screen (6b-6 to 6b-10): a generic error with no special code",
  "error.retry": "Any chat screen (6b-6 to 6b-10): retry button on an error",
  "error.askAgain": "Chat page (6b-7): button that asks the same question again as a new question (after Stop, an interrupted answer, a stream error or a refusal)",

  // ----- language switch (6b-4) -----
  "language.label": "Language switch (6b-4): label of the group",
  "language.en": "Language switch (6b-4): name of English, in English",
  "language.mr": "Language switch (6b-4): name of Marathi, in Marathi",

  // ----- aria labels -----
  "aria.messages": "Chat page (6b-6): label of the list of messages",
  "aria.composer": "Composer (6b-6): accessible name of the question box",
  "aria.history.list": "History sheet (6b-10): label of the list of chats",
  "aria.sources.panel": "Sources sheet (6b-8): label of the list of sources",
  "aria.status": "Streaming turn (6b-7): label of the live region that announces the answer state",
  "aria.code": "Answer text (6b-5b, every answer): accessible name of a scrollable, focusable code block inside an answer",

  // ----- chat page (6b-6) -----
  "chat.title": "Chat page (6b-6, 6b-13): page title (the visually hidden h1) and the visually hidden name of the assistant before each answer",
  "chat.skip": "Chat page (6b-6): skip link, moves focus past the class and subject picker to the question box",
  "chat.scopeHint": "Scope picker (6b-6): explains that class and subject are chosen before the first question and cannot be changed after it",
  "chat.noClasses.title": "Chat page (6b-6): empty state title, the student is in no class",
  "chat.noClasses.body": "Chat page (6b-6): empty state text, the student is in no class",
  "chat.disabled.title": "Chat page (6b-6): title of the state shown when the study assistant is switched off for the organisation (503 chat_disabled); the explanation under it is the error table text",
  "chat.otherPage": "Chat page (6b-6): link to the student's other main page, shown in the empty, switched-off and error states so the landing page is never a dead end",
  "preview.badge": "Chat page (6b-12a): the visible Preview badge in the page header of a teacher or tenant admin (never shown to students, never dismissable)",
  "preview.note": "Chat page (6b-12a): the short line next to the Preview badge; it says only what the contract says (the same per-user limits apply, student-like questions)",
  "preview.title": "Chat page (6b-12a): page title (the h1) of the preview, instead of the student's title",
  "preview.otherPage": "Chat page (6b-12a): link back to the teacher's or admin's own start page, shown in the preview's empty, switched-off and error states",
  "preview.noClasses.title": "Chat page (6b-12a): empty state title of the preview, the teacher or admin has no class and subject to try",
  "preview.noClasses.body": "Chat page (6b-12a): empty state text of the preview",
  "chat.earlier": "Message list (6b-10): button that loads the next older page of the messages of a stored chat",
  "chat.earlierCapped": "Message list (6b-10): shown when the overall cap of loaded messages is reached and older ones exist",
  "chat.notFound.title": "Chat page (6b-10): the one neutral state for an id that is not valid, a chat that is not found and a chat that is not the student's; never says which",
  "chat.newConfirm.title": "New chat confirmation (6b-10): title, asked only while an answer is being written",
  "chat.newConfirm.body": "New chat confirmation (6b-10): what happens to the running answer",
  "chat.newConfirm.yes": "New chat confirmation (6b-10): confirm button",
  "chat.jumpLatest": "Message list (6b-7, 6b-13): accessible name of the small round arrow button that scrolls back to the newest text after the student scrolled up while an answer streams",
  "status.ready": "Status line for screen readers (6b-6): the answer is complete; announced once",
  "message.you": "Message list (6b-6, 6b-13): speaker label of the student's own question; since 6b-13 it is visually hidden and read by screen readers only",
  "status.thinking": "Status line for screen readers (6b-13, replaces status.working of 6b-6): the student pressed Send; announced once at Send and not written again until the answer ends, never per token (the three dots themselves are silent)",
  "thinking.slow": "Message list (6b-13): a quiet extra line under the three dots when no answer text has arrived after 8 seconds; visible, not announced",
  "menu.more": "Chat page top bar (6b-13): accessible name of the more button and of the menu it opens (the only item for now is Delete chat)",
  "aria.scope": "Scope picker (6b-6): accessible name of the class and subject group, also when it is read-only",
} as const;

export type LabelKey = keyof typeof LABEL_WHERE;

/** A table of texts, one per key. Missing, extra or misspelt keys do not compile. */
export type LabelTable = Record<LabelKey, string>;

export const LABEL_KEYS = Object.keys(LABEL_WHERE) as LabelKey[];

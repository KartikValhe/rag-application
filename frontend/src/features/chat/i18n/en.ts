// English labels of the chat screens. Keys and where each is used: labelKeys.ts.
import type { LabelTable } from "./labelKeys.ts";

export const en: LabelTable = {
  "scope.class.label": "Class",
  "scope.class.placeholder": "Choose a class",
  "scope.subject.label": "Subject",
  "scope.subject.placeholder": "Choose a subject",
  "scope.subject.all": "All subjects",

  "composer.placeholder": "Type your question",
  "composer.send": "Send",
  "composer.stop": "Stop",
  "composer.counter": "{n} / 500",

  "chat.new": "New chat",
  "history.title": "Your chats",
  "history.open": "Earlier chats",
  "history.close": "Close",
  "history.empty": "You have no chats yet.",
  "delete.action": "Delete chat",
  "delete.confirm.title": "Delete this chat?",
  "delete.confirm.body": "This chat and its answers will be removed. This cannot be undone.",
  "delete.confirm.yes": "Delete",
  "delete.confirm.cancel": "Cancel",

  "feedback.up": "Good answer",
  "feedback.down": "Not a good answer",
  "feedback.comment.label": "Comment (optional)",
  "feedback.comment.placeholder": "Tell us what you think",
  "feedback.submit": "Send feedback",

  "sources.title": "Sources",
  "sources.page": "Page {n}",
  "sources.slide": "Slide {n}",
  "sources.section": "Section",
  "sources.open": "Show sources",
  "sources.close": "Close sources",

  "notice.truncated": "This answer was cut short.",
  "notice.passages_only": "Showing passages from your class material only.",
  "notice.refused": "This could not be answered from your class material.",
  "notice.schedule": "This answer comes from your timetable.",

  "limit.retry": "Please try again in {n} seconds.",
  "stream.reconnecting": "Reconnecting…",
  "stream.interrupted": "The answer stopped part-way. You can ask again.",

  "state.empty": "Ask a question about your class material to begin.",
  "state.loading": "Loading…",
  "error.generic": "Something went wrong. Please try again.",
  "error.retry": "Try again",

  "language.label": "Language",
  "language.en": "English",
  "language.mr": "मराठी",

  "aria.messages": "Chat messages",
  "aria.composer": "Your question",
  "aria.history.list": "List of chats",
  "aria.sources.panel": "List of sources",
  "aria.status": "Answer status",
  "aria.code": "Code block",

  "chat.title": "Study assistant",
  "chat.skip": "Skip to the question box",
  "chat.scopeHint": "Choose a class and a subject before your first question. You cannot change them once you have asked.",
  "chat.noClasses.title": "You are not in a class yet",
  "chat.noClasses.body": "Once you are added to a class, you can ask questions about its material here.",
  "chat.disabled.title": "The study assistant is switched off",
  "chat.otherPage": "Go to your student workspace",
  "chat.notConnected": "Sending questions is not switched on yet.",
  "status.working": "Working on your answer…",
  "status.ready": "The answer is ready.",
  "message.you": "You",
  "aria.scope": "Class and subject",
};

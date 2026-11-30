// Builds the Marathi review table: every chat label and every row of chatErrorTexts as one markdown table.
// Pure (no output, no environment). scripts/print_chat_labels.ts is the only file that prints.
import { LABEL_KEYS, LABEL_WHERE } from "../src/features/chat/i18n/labelKeys.ts";
import { en } from "../src/features/chat/i18n/en.ts";
import { mr } from "../src/features/chat/i18n/mr.ts";
import { CHAT_ERROR_TEXTS } from "../src/features/chat/errors/chatErrorTexts.ts";

/** A table cell: the pipe is escaped (it would start a new column) and line breaks become spaces. */
export function escapeCell(text: string): string {
  return text.replace(/\r?\n|\r/g, " ").replace(/\|/g, "\\|");
}

const row = (key: string, english: string, marathi: string, where: string): string =>
  `| ${[key, english, marathi, where].map(escapeCell).join(" | ")} |`;

/** The whole table without a trailing newline. Label rows first (key as in the code), then rows "chatError.<code>". */
export function buildReviewTable(): string {
  const lines = ["| Key | English | Marathi | Where used |", "| --- | --- | --- | --- |"];
  for (const key of LABEL_KEYS) lines.push(row(key, en[key], mr[key], LABEL_WHERE[key]));
  for (const [code, text] of Object.entries(CHAT_ERROR_TEXTS)) {
    lines.push(row(`chatError.${code}`, text.en, text.mr, "Error text shown for this error code (errors/chatErrorTexts.ts)"));
  }
  return lines.join("\n");
}

// Errors the chat client throws itself. Both carry fixed text only: never request or response text.
import { SCHEMA_MISMATCH_NAME } from "../../../api/errorMessages.ts";

/** A local check refused the input before any request was sent. The code is a key of the error table. */
export type ChatInputErrorCode = "invalid_message" | "message_too_long" | "comment_too_long" | "invalid_request";

export class ChatInputError extends Error {
  readonly code: ChatInputErrorCode;
  constructor(code: ChatInputErrorCode) {
    super(code);
    this.name = "ChatInputError";
    this.code = code;
  }
}

/** A response did not match its schema. `what` is a fixed label such as "conversation", never payload text. */
export class ChatSchemaError extends Error {
  readonly what: string;
  constructor(what: string) {
    super("Unexpected response from the server.");
    this.name = SCHEMA_MISMATCH_NAME;
    this.what = what;
  }
}

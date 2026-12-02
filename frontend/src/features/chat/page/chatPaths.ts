// Addresses of the chat page (step 6b-6). Pure. The only value that ever goes into the address is a class id.
import { STUDENT_CHAT_PATH } from "../../auth/landing.ts";
import { PREVIEW_CHAT_PATH } from "../../auth/routeAccess.ts";

export const CHAT_PATH = STUDENT_CHAT_PATH;

/** The address of the chat page: the student chat, or the preview of a teacher or admin (6b-12a). One page, two addresses. */
export function chatBasePath(preview: boolean): string {
  return preview ? PREVIEW_CHAT_PATH : CHAT_PATH;
}

/** A link into the chat page with a class preselected. The id is encoded, never trusted raw. */
export function chatPathForClass(classId: string): string {
  return `${CHAT_PATH}?class=${encodeURIComponent(classId)}`;
}

// A class id is a uuid in practice; accept letters, digits and dashes only, up to 64 characters. Anything else is ignored.
const CLASS_ID_RE = /^[A-Za-z0-9-]{1,64}$/;

/** The class named in `?class=` of the address, or null. The page still checks it against the student's own classes. */
export function readPreselectedClass(search: string): string | null {
  const value = new URLSearchParams(search).get("class");
  return value !== null && CLASS_ID_RE.test(value) ? value : null;
}

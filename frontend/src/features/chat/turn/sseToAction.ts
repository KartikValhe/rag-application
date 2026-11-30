// Glue between the parser and the reducer: one parsed item becomes one reducer action.
import { validateSseEvent } from "../api/chatSchemas.ts";
import type { SseItem } from "../sse/parseSse.ts";
import type { TurnAction } from "./types.ts";

export function sseItemToAction(item: SseItem): TurnAction {
  if (item.kind === "error") {
    return { type: "protocolError", code: item.code, position: item.position };
  }
  const checked = validateSseEvent(item.name, item.data);
  if (!checked.ok) {
    return { type: "protocolError", code: checked.error.code, position: item.position };
  }
  return { type: "event", event: checked.event };
}

// Pure incremental parser for the chat answer stream (docs/api/phase6.md section 4).
// Input: byte chunks. Output: events (name + parsed JSON) and protocol errors.
// An error carries a code and a position only, never any text of the stream.

export const SSE_EVENT_NAMES = ["meta", "token", "replace", "citations", "error", "done"] as const;
export type SseEventName = (typeof SSE_EVENT_NAMES)[number];

// Cap on one event block, in characters of the decoded text (lines of the block added up).
// The contract says no event is large: the answer is at most 8,000 characters (server filter) and a
// citation snippet 300; even with every character escaped as \uXXXX an event stays below 100 KB.
// 256 K characters leaves a wide margin and still stops a hostile or broken proxy early.
export const MAX_EVENT_CHARS = 262_144;

export type SseProtocolErrorCode = "bad_json" | "event_too_large";

export type SseItem =
  | { kind: "event"; name: SseEventName; data: unknown; position: number }
  | { kind: "error"; code: SseProtocolErrorCode; position: number };

export interface SseParser {
  /** Feed the next chunk. Returns the items completed by it. */
  push(chunk: Uint8Array): SseItem[];
  /** The stream ended. A partial line or an unterminated event is discarded. */
  end(): SseItem[];
}

const KNOWN_NAMES: ReadonlySet<string> = new Set(SSE_EVENT_NAMES);

/**
 * `position` is the index of the event block in the stream, counting blocks that have an
 * `event:` or `data:` line (comment-only blocks such as ": ping" are not counted).
 */
export function createSseParser(): SseParser {
  // stream: true keeps a multi-byte character that is split across chunks.
  const decoder = new TextDecoder("utf-8");

  let line = "";
  let previousWasCR = false;
  let eventName: string | null = null;
  let dataLines: string[] = [];
  let blockChars = 0;
  let position = 0;
  let failed = false;

  const resetBlock = () => {
    eventName = null;
    dataLines = [];
    blockChars = 0;
  };

  const dispatch = (out: SseItem[]) => {
    if (eventName === null && dataLines.length === 0) {
      resetBlock();
      return;
    }
    const index = position++;
    const name = eventName;
    const lines = dataLines;
    resetBlock();
    // No event line, an unknown name, or no data line (the SSE standard dispatches nothing): ignored.
    if (name === null || !KNOWN_NAMES.has(name) || lines.length === 0) return;
    try {
      out.push({ kind: "event", name: name as SseEventName, data: JSON.parse(lines.join("\n")) as unknown, position: index });
    } catch {
      // Nothing of the exception or the data is kept.
      out.push({ kind: "error", code: "bad_json", position: index });
    }
  };

  const handleLine = (text: string, out: SseItem[]) => {
    if (text === "") {
      dispatch(out);
      return;
    }
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") eventName = value;
    else if (field === "data") dataLines.push(value);
  };

  const process = (text: string, out: SseItem[]) => {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (previousWasCR && ch === "\n") {
        previousWasCR = false;
        continue;
      }
      previousWasCR = false;
      if (ch === "\n" || ch === "\r") {
        previousWasCR = ch === "\r";
        const finished = line;
        blockChars += finished.length;
        line = "";
        handleLine(finished, out);
        continue;
      }
      line += ch;
      if (blockChars + line.length > MAX_EVENT_CHARS) {
        out.push({ kind: "error", code: "event_too_large", position });
        failed = true;
        line = "";
        resetBlock();
        return;
      }
    }
  };

  return {
    push(chunk) {
      if (failed) return [];
      const out: SseItem[] = [];
      process(decoder.decode(chunk, { stream: true }), out);
      return out;
    },
    end() {
      failed = true;
      line = "";
      resetBlock();
      return [];
    },
  };
}

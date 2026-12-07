// The answer streams of the mock API (step 6b-12b). The text comes from the committed REAL fixtures of step 6b-3c; nothing is
// invented except two variants that are derived from a real one (see DERIVED), and the ids in `meta`, which the mock makes unique
// per answer (the real fixtures all carry the same two fake ids, and the app puts the id in the feedback address).
import fs from "node:fs";
import path from "node:path";
import type http from "node:http";

export const FIXTURE_DIR = path.join(import.meta.dirname ?? ".", "..", "..", "src", "features", "chat", "__tests__", "fixtures", "real");

export const REAL_NAMES = [
  "answered_en",
  "answered_mr",
  "refused_by_model_en",
  "not_found_mr",
  "not_found_en",
  "schedule_answered",
  "fallback_retrieval_only_mr",
  "error_answer_unavailable",
  "error_internal",
] as const;

// No real recording has a chip followed by a full stop or a comma (the model glues the last label to the end of the text), and the real
// refusal arrives with no draft before it. These three are built from real events and are kept apart and named, so nobody takes them for real:
//  - derived_chip_period / derived_chip_comma: the real answered_en events plus extra token events after the last [S1];
//  - derived_tokens_then_refused: the first twelve real tokens of answered_en, then the real replace and done of refused_by_model_en
//    (the retraction of a draft that the server describes in docs/api/phase6.md, which no recording has caught yet).
export const DERIVED = ["derived_chip_period", "derived_chip_comma", "derived_tokens_then_refused"] as const;

export type StreamName = (typeof REAL_NAMES)[number] | (typeof DERIVED)[number];

export interface Block {
  name: string;
  /** The raw text of the event, with its blank line. */
  raw: string;
}

function readBlocks(name: string): Block[] {
  const text = fs.readFileSync(path.join(FIXTURE_DIR, `${name}.sse`), "utf8");
  const pieces = text.split("\n\n").filter((p) => p.trim() !== "");
  return pieces.map((piece) => {
    const m = /^(?::[^\n]*\n)?event: (\w+)\n/.exec(piece);
    if (!m) throw new Error(`fixture ${name}: a block without an event name`);
    return { name: m[1], raw: `${piece}\n\n` };
  });
}

const tokenBlock = (text: string): Block => ({ name: "token", raw: `event: token\ndata: ${JSON.stringify({ text })}\n\n` });

export function blocksOf(name: StreamName): Block[] {
  if (name === "derived_chip_period" || name === "derived_chip_comma") {
    const real = readBlocks("answered_en");
    const at = real.findIndex((b) => b.name === "citations");
    const extra = name === "derived_chip_period" ? [tokenBlock(".")] : [tokenBlock(","), tokenBlock(" which"), tokenBlock(" is"), tokenBlock(" the"), tokenBlock(" point"), tokenBlock(".")];
    return [...real.slice(0, at), ...extra, ...real.slice(at)];
  }
  if (name === "derived_tokens_then_refused") {
    const draft = readBlocks("answered_en");
    const refusal = readBlocks("refused_by_model_en");
    const tokens = draft.filter((b) => b.name === "token").slice(0, 12);
    return [refusal[0], ...tokens, ...refusal.slice(1)];
  }
  return readBlocks(name);
}

/** The text of an answer (the tokens, or the replace text) and its citations and outcome, read from the blocks. */
export function factsOf(blocks: Block[]): { text: string; citations: unknown[]; outcome: string | null; errorCode: string | null } {
  let text = "";
  let citations: unknown[] = [];
  let outcome: string | null = null;
  let errorCode: string | null = null;
  for (const b of blocks) {
    const data = /^data: (.*)$/m.exec(b.raw);
    if (!data) continue;
    const json = JSON.parse(data[1]) as Record<string, unknown>;
    if (b.name === "token") text += String(json.text);
    if (b.name === "replace") {
      text = String(json.text);
      outcome = String(json.outcome);
    }
    if (b.name === "citations") citations = json.items as unknown[];
    if (b.name === "done") outcome = String(json.outcome);
    if (b.name === "error") errorCode = String(json.code);
  }
  return { text, citations, outcome, errorCode };
}

/** What one question gets. Set through the control routes; the next question takes the first plan in the queue, then the default. */
export interface Plan {
  /** A stream to play. Default "answered_en". */
  stream?: StreamName;
  /** Wait this long before every event (milliseconds). */
  delayMs?: number;
  /** Answer with this HTTP error instead of a stream. */
  http?: { status: number; code: string; retry_after_seconds?: number; header?: boolean };
  /** After this many events, send nothing more and keep the connection open (a stalled stream). */
  stallAfter?: number;
  /**
   * After this many events, write half of the next event and close the response (an interrupted stream: it ends with neither done nor
   * error). The response is closed cleanly on purpose: through the Vite dev proxy a hard reset of the upstream socket is not passed on
   * and the browser just waits, which would look like a stall. A real cut of the browser's own connection is tested with the
   * browser offline (context.setOffline) over a stalled stream.
   */
  cutAfter?: number;
  /** After a cut: what the stored answer says. "interrupted" (default) is a finished stored row, "pending" is a row that never completes. */
  storedAfterCut?: "interrupted" | "pending";
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface PlayResult {
  /** The facts of the events that were really written (before a stall or a cut). */
  written: Block[];
  completed: boolean;
}

/** Write the blocks to the response, honouring the plan. The ids of `meta` are replaced by the two given ones. */
export async function playStream(res: http.ServerResponse, req: http.IncomingMessage, blocks: Block[], plan: Plan, ids: { messageId: string; userMessageId: string }, onStall?: (written: Block[]) => void): Promise<PlayResult> {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
    "X-Request-Id": `mock-${ids.messageId.slice(-6)}`,
  });
  let aborted = false;
  req.on("close", () => {
    aborted = true;
  });
  const written: Block[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    if (aborted || res.destroyed) return { written, completed: false };
    if (plan.stallAfter !== undefined && i >= plan.stallAfter) {
      // No byte for a long time. The server has stored what it wrote by now (the caller does it), then waits until the browser goes away.
      onStall?.(written);
      await new Promise<void>((resolve) => {
        req.on("close", () => resolve());
        res.on("close", () => resolve());
      });
      return { written, completed: false };
    }
    if (plan.cutAfter !== undefined && i >= plan.cutAfter) {
      const half = blocks[i].raw.slice(0, Math.max(1, Math.floor(blocks[i].raw.length / 2)));
      res.write(half);
      res.end();
      return { written, completed: false };
    }
    if (plan.delayMs && i > 0) await sleep(plan.delayMs);
    let raw = blocks[i].raw;
    if (blocks[i].name === "meta") {
      raw = raw.replace(/"message_id":"[^"]*"/, `"message_id":"${ids.messageId}"`).replace(/"user_message_id":"[^"]*"/, `"user_message_id":"${ids.userMessageId}"`);
    }
    res.write(raw);
    written.push({ name: blocks[i].name, raw });
  }
  res.end();
  return { written, completed: true };
}

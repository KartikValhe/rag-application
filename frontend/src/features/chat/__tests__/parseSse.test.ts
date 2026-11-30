import test from "node:test";
import assert from "node:assert/strict";
import { createSseParser, MAX_EVENT_CHARS, type SseItem } from "../sse/parseSse.ts";
import { byteByByte, installConsoleSpy, recordedStreams, splitAtEveryOffset, sse, toBytes } from "./chunking.ts";

function parseChunks(chunks: Uint8Array[]): SseItem[] {
  const p = createSseParser();
  const out: SseItem[] = [];
  for (const c of chunks) out.push(...p.push(c));
  out.push(...p.end());
  return out;
}
const parseWhole = (wire: string) => parseChunks([toBytes(wire)]);
const names = (items: SseItem[]) => items.map((i) => (i.kind === "event" ? i.name : `!${i.code}`));

const MARATHI = "सर्वांना नमस्कार: प्रॉप्स म्हणजे इनपुट आहेत [S1]";
const sample =
  sse("meta", { message_id: "m", user_message_id: "u", route: "rag", language: "mr" }) +
  sse("token", { text: MARATHI }) +
  sse("token", { text: "🙂 emoji" }) +
  sse("done", { outcome: "answered", partial: false });

test("recorded streams parse to the documented event order", () => {
  const streams = recordedStreams();
  assert.deepEqual(Object.keys(streams).sort(), ["answered", "error", "replace"]);
  assert.deepEqual(names(parseWhole(streams.answered)), ["meta", "token", "token", "token", "token", "citations", "done"]);
  assert.deepEqual(names(parseWhole(streams.replace)), ["meta", "token", "token", "replace", "done"]);
  assert.deepEqual(names(parseWhole(streams.error)), ["meta", "token", "token", "error"]);
});

test("a split at every byte offset gives the same items (multi-byte characters included)", () => {
  const whole = parseWhole(sample);
  assert.equal(whole.length, 4);
  for (const [a, b] of splitAtEveryOffset(sample)) {
    assert.deepEqual(parseChunks([a, b]), whole);
  }
  assert.deepEqual(parseChunks(byteByByte(sample)), whole);
  const second = whole[1];
  assert.ok(second.kind === "event");
  assert.deepEqual(second.data, { text: MARATHI });
});

test("recorded streams survive every split offset", () => {
  for (const wire of Object.values(recordedStreams())) {
    const whole = parseWhole(wire);
    for (const [a, b] of splitAtEveryOffset(wire)) assert.deepEqual(parseChunks([a, b]), whole);
  }
});

test("no replacement character appears when a Devanagari character is split", () => {
  const items = parseChunks(byteByByte(sample));
  assert.ok(!JSON.stringify(items).includes("�"));
});

test("line endings: LF, CRLF and lone CR are equal, also when split anywhere", () => {
  const whole = parseWhole(sample);
  for (const eol of ["\r\n", "\r"]) {
    const wire = sample.replace(/\n/g, eol);
    assert.deepEqual(parseWhole(wire), whole, JSON.stringify(eol));
    assert.deepEqual(parseChunks(byteByByte(wire)), whole);
    for (const [a, b] of splitAtEveryOffset(wire)) assert.deepEqual(parseChunks([a, b]), whole);
  }
  const mixed = 'event: token\r\ndata: {"text":"a"}\r\r\nevent: token\ndata: {"text":"b"}\n\r\n';
  assert.deepEqual(names(parseWhole(mixed)), ["token", "token"]);
});

test("a blank line split across chunks still ends the event", () => {
  const p = createSseParser();
  const out: SseItem[] = [];
  for (const piece of ['event: token\r\ndata: {"text":"a"}\r\n', "\r", "\nevent: token\ndata: {", '"text":"b"}\n', "\n"]) {
    out.push(...p.push(toBytes(piece)));
  }
  assert.deepEqual(names(out), ["token", "token"]);
});

test("comments, data without a space, multi-line data, ignored fields", () => {
  const wire =
    ": ping\n\n" +
    ': a comment inside\nevent: token\n: another\ndata:{"text":"no space"}\n\n' +
    'event: token\ndata: {"text":\ndata: "two lines"}\n\n' +
    'id: 7\nretry: 100\nevent: token\ndata: {"text":"x"}\n\n';
  const items = parseWhole(wire);
  assert.deepEqual(names(items), ["token", "token", "token"]);
  assert.deepEqual(
    items.map((i) => (i.kind === "event" ? i.data : null)),
    [{ text: "no space" }, { text: "two lines" }, { text: "x" }],
  );
});

test("unknown event names, a missing event line and a block without data are ignored", () => {
  const wire =
    "event: surprise\ndata: not json at all\n\n" +
    'data: {"text":"no event line"}\n\n' +
    "event: token\n\n" +
    'event: message\ndata: {"text":"default type"}\n\n' +
    sse("token", { text: "kept" });
  assert.deepEqual(names(parseWhole(wire)), ["token"]);
});

test("a partial line or an unterminated event at the end is discarded without a crash", () => {
  const complete = sse("token", { text: "ok" });
  for (const tail of ['event: token\ndata: {"te', 'event: token\ndata: {"text":"x"}\n', 'event: token\ndata: {"text":"x"}', "event: tok", "\r"]) {
    assert.deepEqual(names(parseWhole(complete + tail)), ["token"], JSON.stringify(tail));
  }
  const p = createSseParser();
  p.push(toBytes(complete + "event: token\ndata: "));
  assert.deepEqual(p.end(), []);
});

test("bad JSON is an error value with a code and a position only, never a throw", () => {
  const canary = "CANARY-9f3a-secret-answer";
  const wire =
    sse("token", { text: "one" }) +
    `event: token\ndata: {"text":"${canary}\n\n` +
    `event: done\ndata: ${canary}\n\n` +
    "event: done\n" +
    "data:\n\n" +
    sse("token", { text: "after" });
  const spy = installConsoleSpy();
  let items: SseItem[];
  try {
    items = parseWhole(wire);
  } finally {
    spy.restore();
  }
  assert.deepEqual(names(items), ["token", "!bad_json", "!bad_json", "!bad_json", "token"]);
  const err = items[1];
  assert.ok(err.kind === "error");
  assert.deepEqual(Object.keys(err).sort(), ["code", "kind", "position"]);
  assert.equal(err.position, 1);
  assert.ok(!JSON.stringify(items).includes(canary), "no payload text in any item");
  assert.equal(spy.calls.length, 0, "nothing logged");
});

test("an event over the size cap is a protocol error, then the parser stops", () => {
  const big = "A".repeat(MAX_EVENT_CHARS + 10);
  const oneLine = sse("token", { text: "ok" }) + `event: token\ndata: {"text":"${big}"}\n\n` + sse("token", { text: "later" });
  const items = parseWhole(oneLine);
  assert.deepEqual(names(items), ["token", "!event_too_large"]);
  const err = items[1];
  assert.ok(err.kind === "error" && err.position === 1);

  // Many small lines that add up to more than the cap.
  const line = `data: ${"x".repeat(1000)}\n`;
  const many = "event: token\n" + line.repeat(Math.ceil(MAX_EVENT_CHARS / line.length) + 2) + "\n" + sse("token", { text: "later" });
  assert.deepEqual(names(parseWhole(many)), ["!event_too_large"]);

  // A line that never ends, in chunks: the guard fires and the rest is ignored.
  const p = createSseParser();
  const out: SseItem[] = [];
  const piece = toBytes("d".repeat(50_000));
  for (let i = 0; i < 10; i++) out.push(...p.push(piece));
  assert.deepEqual(names(out), ["!event_too_large"]);
  assert.deepEqual(p.push(toBytes(sse("token", { text: "x" }))), []);

  // An event just under the cap still works.
  const ok = parseWhole(`event: token\ndata: {"text":"${"B".repeat(MAX_EVENT_CHARS - 100)}"}\n\n`);
  assert.deepEqual(names(ok), ["token"]);
});

test("hostile text never reaches the console and invalid UTF-8 does not throw", () => {
  const spy = installConsoleSpy();
  try {
    const bytes = new Uint8Array([...toBytes('event: token\ndata: {"text":"'), 0xff, 0xfe, 0xe0, 0xa4, ...toBytes('"}\n\n')]);
    const items = parseChunks([bytes]);
    assert.equal(items.length, 1);
  } finally {
    spy.restore();
  }
  assert.equal(spy.calls.length, 0);
});

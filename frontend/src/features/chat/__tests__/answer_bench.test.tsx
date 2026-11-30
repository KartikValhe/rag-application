// A measurement, not a check: how long does the answer renderer take for an 8,000-character answer? It runs only when
// CHAT_BENCH=1 is set (cd frontend; CHAT_BENCH=1 npx vitest run src/features/chat/__tests__/answer_bench.test.tsx), and prints
// its numbers with process.stdout. jsdom is slower than a browser, so the numbers are an upper bound for the DOM part.
import { describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { AnswerView } from "../render/AnswerView";
import { parseAnswer } from "../markdown/parse.ts";

const ROUNDS = 200;

function ordinaryAnswer(target: number): string {
  const parts: string[] = [];
  let i = 0;
  while (parts.join("\n\n").length < target) {
    i++;
    parts.push(
      i % 7 === 1
        ? `## Part ${i}`
        : i % 7 === 3
          ? `- first point ${i}\n- second point with **bold** and *italic* [S${(i % 9) + 1}]\n- third point`
          : i % 7 === 5
            ? `The value is \( x_${i} = ${i} \) and the rule is simple. प्रकाशसंश्लेषण म्हणजे वनस्पतींची अन्न तयार करण्याची क्रिया [S${(i % 9) + 1}].`
            : `Paragraph ${i}: plants make food from light, water and carbon dioxide. The leaf takes in the gas and the roots bring water up to it, so the plant can grow [S${(i % 9) + 1}] and store energy.`,
    );
  }
  return parts.join("\n\n").slice(0, target);
}

const now = () => performance.now();
const report = (name: string, ms: number) => process.stdout.write(`BENCH ${name}: ${(ms / ROUNDS).toFixed(3)} ms per render (${ROUNDS} renders)\n`);

describe.skipIf(!process.env.CHAT_BENCH)("answer renderer timing (8,000 characters)", () => {
  const text = ordinaryAnswer(8000);
  it("measures", () => {
    expect(text.length).toBe(8000);
    const blocks = parseAnswer(text).children.length;
    process.stdout.write(`BENCH answer: ${text.length} characters, ${blocks} top-level blocks\n`);

    let t = now();
    for (let i = 0; i < ROUNDS; i++) parseAnswer(text);
    report("parse only", now() - t);

    t = now();
    for (let i = 0; i < ROUNDS; i++) {
      const { unmount } = render(<AnswerView text={text} />);
      unmount();
    }
    report("fresh mount (parse + build every block)", now() - t);

    const mounted = render(<AnswerView text={text} />);
    t = now();
    for (let i = 0; i < ROUNDS; i++) mounted.rerender(<AnswerView text={text + " ".repeat(0)} />);
    report("same text again (memo hits everywhere)", now() - t);

    // one block changing: the last paragraph grows by one character per render, as in a stream
    t = now();
    for (let i = 0; i < ROUNDS; i++) mounted.rerender(<AnswerView text={`${text}${"x".repeat(i + 1)}`} />);
    report("one block changing (the last one grows)", now() - t);

    // every block rebuilt: a new plug-in function each time changes the context, so no block can be reused
    t = now();
    for (let i = 0; i < ROUNDS; i++) mounted.rerender(<AnswerView text={`${text}${"x".repeat(i + 1)}`} renderCite={(n) => `[${n}]`} />);
    report("no reuse (new plug-in function each render)", now() - t);
    cleanup();
  });
});

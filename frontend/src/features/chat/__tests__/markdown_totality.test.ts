import test from "node:test";
import assert from "node:assert/strict";
import { assertAstShape } from "../markdown/ast.ts";
import { parseAnswer, parseAnswerDetailed } from "../markdown/parse.ts";
import { toPlainText } from "../markdown/plainText.ts";
import { PATHOLOGICAL, STATIC_SAMPLES } from "./fixtures/markdownCorpus.ts";
import { fuzzString, makeRng } from "./fixtures/markdownHelpers.ts";

// Tests (c) totality and (d) streaming. Failures name a sample id or a seed and index, never the text.

test("(c) totality: the whole corpus parses without throwing and without the last-resort fallback", () => {
  for (const s of STATIC_SAMPLES) {
    let crashed = true;
    assert.doesNotThrow(() => {
      crashed = parseAnswerDetailed(s.text).stats.crashed;
    }, s.id);
    assert.equal(crashed, false, `${s.id}: the parser needed its last-resort fallback`);
  }
  for (const p of PATHOLOGICAL) {
    assert.equal(parseAnswerDetailed(p.make(8_000)).stats.crashed, false, p.id);
  }
});

test("(c) totality: odd argument types still give a valid tree", () => {
  for (const value of [undefined, null, 0, 12, {}, [], true] as unknown[]) {
    const root = parseAnswer(value as string);
    assert.doesNotThrow(() => assertAstShape(root));
  }
  assert.deepEqual(parseAnswer(""), { type: "root", children: [] });
});

test("(c) totality: a seeded fuzzer (5 seeds, 6,000 strings) never throws and always gives a valid tree", () => {
  const seeds = [1, 7, 42, 1234, 987654];
  for (const seed of seeds) {
    const rng = makeRng(seed);
    for (let i = 0; i < 1_200; i++) {
      const text = fuzzString(rng, i % 7 === 0 ? 400 : 60);
      let res: ReturnType<typeof parseAnswerDetailed> | null = null;
      try {
        res = parseAnswerDetailed(text);
        assertAstShape(res.root);
        toPlainText(res.root);
      } catch (e) {
        assert.fail(`seed ${seed} index ${i}: ${(e as Error).name}`);
      }
      assert.equal(res.stats.crashed, false, `seed ${seed} index ${i}: fallback used`);
    }
  }
});

test("(c) totality: the fuzzer is deterministic (same seed, same strings)", () => {
  const a = makeRng(99);
  const b = makeRng(99);
  for (let i = 0; i < 50; i++) assert.equal(fuzzString(a, 30), fuzzString(b, 30));
  assert.notEqual(fuzzString(makeRng(1), 30), fuzzString(makeRng(2), 30));
});

test("(c) totality: parsing is deterministic and does not change its input", () => {
  for (const s of STATIC_SAMPLES.slice(0, 80)) {
    const copy = `${s.text}`;
    assert.equal(JSON.stringify(parseAnswer(s.text)), JSON.stringify(parseAnswer(copy)), s.id);
  }
});

test("(d) streaming: every prefix of every corpus sample under 2,000 characters parses to a valid tree", () => {
  let prefixes = 0;
  let samples = 0;
  for (const s of STATIC_SAMPLES) {
    if (s.text.length >= 2_000) continue;
    samples++;
    for (let k = 0; k <= s.text.length; k++) {
      const { root, stats } = parseAnswerDetailed(s.text.slice(0, k));
      prefixes++;
      if (stats.crashed) assert.fail(`${s.id}: fallback at prefix ${k}`);
      try {
        assertAstShape(root);
      } catch (e) {
        assert.fail(`${s.id}: prefix ${k}: ${(e as Error).message}`);
      }
    }
  }
  assert.ok(samples >= 140, `only ${samples} samples were short enough`);
  assert.ok(prefixes > 10_000);
});

test("(d) streaming: the number of top-level blocks of an ordinary answer never drops by more than one per character", (t) => {
  let worst = 0;
  let worstAt = "";
  let ordinary = 0;
  for (const s of STATIC_SAMPLES) {
    if (!s.good) continue;
    ordinary++;
    let prev = parseAnswer("").children.length;
    for (let k = 1; k <= s.text.length; k++) {
      const now = parseAnswer(s.text.slice(0, k)).children.length;
      const drop = prev - now;
      if (drop > worst) {
        worst = drop;
        worstAt = `${s.id}@${k}`;
      }
      prev = now;
    }
  }
  t.diagnostic(`stability: ${ordinary} ordinary answers, worst drop of top-level blocks per added character = ${worst}${worst > 0 ? ` (${worstAt})` : ""}`);
  assert.ok(ordinary >= 8);
  assert.ok(worst <= 1, `structure flickered: ${worstAt} lost ${worst} blocks in one character`);
});

test("(d) streaming: a growing answer never loses a finished block (a closed block keeps its place)", () => {
  // Blocks that ended with a blank line must not change while later text arrives.
  const answer = "# Title\n\nFirst paragraph with **bold** text.\n\n1. one\n2. two\n\n> quote\n\nlast words here";
  const final = parseAnswer(answer);
  const blocksBeforeLast = JSON.stringify(final.children.slice(0, -1));
  for (let k = answer.indexOf("last"); k <= answer.length; k++) {
    const part = parseAnswer(answer.slice(0, k));
    assert.equal(JSON.stringify(part.children.slice(0, final.children.length - 1)), blocksBeforeLast, `prefix ${k}`);
  }
});

test("(d) streaming: unclosed inline markup stays literal, an unclosed code fence is an open block", () => {
  const cases: Array<[string, (root: ReturnType<typeof parseAnswer>) => boolean]> = [
    ["a **bold", (r) => toPlainText(r) === "a **bold"],
    ["a *it", (r) => toPlainText(r) === "a *it"],
    ["a `code", (r) => toPlainText(r) === "a `code"],
    ["a [link](http://x", (r) => toPlainText(r) === "a [link](http://x"],
    ["a \\( x^2", (r) => toPlainText(r) === "a \\( x^2"],
    ["a $x", (r) => toPlainText(r) === "a $x"],
    ["```py\nprint(1)", (r) => JSON.stringify(r.children) === JSON.stringify([{ type: "codeBlock", text: "print(1)", open: true }])],
    ["```py\nprint(1)\n```", (r) => JSON.stringify(r.children) === JSON.stringify([{ type: "codeBlock", text: "print(1)", open: false }])],
  ];
  for (const [input, ok] of cases) assert.ok(ok(parseAnswer(input)), `case ${JSON.stringify(input.slice(0, 12))}`);
});

import test from "node:test";
import assert from "node:assert/strict";
import { assertAstShape } from "../markdown/ast.ts";
import { parseAnswer } from "../markdown/parse.ts";
import { toPlainText } from "../markdown/plainText.ts";
import { STATIC_SAMPLES } from "./fixtures/markdownCorpus.ts";
import { allStrings, nodesOfType, sigBlock } from "./fixtures/markdownHelpers.ts";

// Tests (g) Devanagari, (h) math and cite rules, (i) plain text, plus the block and inline rules of the decision list.
// Each table row is [input, expected signature]; see markdownHelpers.ts for the signature format.

const R = String.raw;
type Table = Array<[string, string]>;

function runTable(name: string, table: Table): void {
  test(name, () => {
    for (const [input, expected] of table) {
      const root = parseAnswer(input);
      assertAstShape(root);
      assert.equal(sigBlock(root), expected, `input ${JSON.stringify(input.slice(0, 40))}`);
    }
  });
}

// ------------------------------------------------------------------------------------------------ (h) maths

runTable("(h) math: currency dollars stay text (pandoc rule)", [
  ["costs $5 and $10", 'P[T"costs $5 and $10"]'],
  ["It costs $5.", 'P[T"It costs $5."]'],
  ["$5, $10 and $20 each", 'P[T"$5, $10 and $20 each"]'],
  ["Between $5 and $10, buy now.", 'P[T"Between $5 and $10, buy now."]'],
  ["pay $x$5 now", 'P[T"pay $x$5 now"]'],
  ["a $ x$ b", 'P[T"a $ x$ b"]'],
  ["a $x $ b", 'P[T"a $x $ b"]'],
  ["a $x", 'P[T"a $x"]'],
  ["$", 'P[T"$"]'],
  ["$5 or $10, and $y=2$", 'P[T"$5 or $10, and ",M"y=2"]'],
  ["cost \\$5 and \\$10", 'P[T"cost $5 and $10"]'],
  ["$x$१२", 'P[T"$x$१२"]'],
]);

runTable("(h) math: the delimiters, raw source kept untouched", [
  ["$x$", 'P[M"x"]'],
  ["Let $x$ be real.", 'P[T"Let ",M"x",T" be real."]'],
  [R`\(x^2\)`, 'P[M"x^2"]'],
  [R`\( x^2 \)`, 'P[M" x^2 "]'],
  [R`\[x^2\]`, 'P[D"x^2"]'],
  ["$$x^2$$", 'P[D"x^2"]'],
  [R`\(x\) and \(y\)`, 'P[M"x",T" and ",M"y"]'],
  [R`\( a
b \)`, 'P[M" a\\nb "]'],
  [R`\[ x = \frac{-b \pm \sqrt{b^2-4ac}}{2a} \]`, R`P[D" x = \\frac{-b \\pm \\sqrt{b^2-4ac}}{2a} "]`],
  [R`**\( x \)**`, 'P[S[M" x "]]'],
]);

runTable("(h) math: unclosed, empty or unbalanced delimiters stay literal text", [
  [R`\(x`, R`P[T"\\(x"]`],
  [R`x\)`, R`P[T"x\\)"]`],
  [R`\[ x = 1`, R`P[T"\\[ x = 1"]`],
  ["$$ x = 1", 'P[T"$$ x = 1"]'],
  [R`\(\)`, R`P[T"\\(\\)"]`],
  [R`\( \)`, R`P[T"\\( \\)"]`],
  ["$$$$", 'P[T"$$$$"]'],
  ["$$ $$", 'P[T"$$ $$"]'],
  [R`So \( x^2 +`, R`P[T"So \\( x^2 +"]`],
  [R`\( a \) \) \)`, R`P[M" a ",T" \\) \\)"]`],
]);

runTable("(h) math: delimiters inside math are source text, math never nests", [
  [R`\( a \( b \) c \)`, R`P[M" a \\( b ",T" c \\)"]`],
  ["$$ a $ b $$", 'P[D" a $ b "]'],
  [R`\[ a $ b $ c \]`, 'P[D" a $ b $ c "]'],
  [R`$$ a \( b \) c $$`, R`P[D" a \\( b \\) c "]`],
  [R`\( $x$ \)`, 'P[M" $x$ "]'],
  [R`\( a*b*c \) and \( a_b_c \)`, 'P[M" a*b*c ",T" and ",M" a_b_c "]'],
  [R`\( [S1] \)`, 'P[M" [S1] "]'],
  ["$a [S1] b$", 'P[M"a [S1] b"]'],
  [R`\( <img src=x onerror=alert(1)> \)`, 'P[M" <img src=x onerror=alert(1)> "]'],
  [R`\( \href{javascript:alert(1)}{x} \)`, R`P[M" \\href{javascript:alert(1)}{x} "]`],
]);

runTable("(h) math: delimiters inside code stay code", [
  ["`\\( x \\)`", R`P[K"\\( x \\)"]`],
  ["```\n\\( x \\)\n```", R`CB"\\( x \\)"`],
  ["`$x$`", 'P[K"$x$"]'],
]);

runTable("(h) cite: [S1] to [S99] become cite nodes, nothing else does", [
  ["[S1]", "P[C1]"],
  ["a [S12] b", 'P[T"a ",C12,T" b"]'],
  ["[S99]", "P[C99]"],
  ["[S9][S10]", "P[C9,C10]"],
  ["[S100]", 'P[T"[S100]"]'],
  ["[S0]", 'P[T"[S0]"]'],
  ["[S01]", 'P[T"[S01]"]'],
  ["[s1]", 'P[T"[s1]"]'],
  ["[ S1 ]", 'P[T"[ S1 ]"]'],
  ["[S 1]", 'P[T"[S 1]"]'],
  ["[S1, S2]", 'P[T"[S1, S2]"]'],
  ["[S१]", 'P[T"[S१]"]'],
  ["【S1】", 'P[T"【S1】"]'],
  ["[S", 'P[T"[S"]'],
  ["[S1", 'P[T"[S1"]'],
  ["[[S1]]", 'P[T"[",C1,T"]"]'],
  ["[1]", 'P[T"[1]"]'],
]);

runTable("(h) cite: in every position", [
  ["**see [S1]**", 'P[S[T"see ",C1]]'],
  ["*see [S2]*", 'P[E[T"see ",C2]]'],
  ["# Title [S3]", 'H1[T"Title ",C3]'],
  ["- one [S1]\n- two [S2]", 'UL[LI[P[T"one ",C1]],LI[P[T"two ",C2]]]'],
  ["> quoted [S4]", 'Q[P[T"quoted ",C4]]'],
  ["[see [S2] here](http://x.example/y)", 'P[T"see ",C2,T" here"]'],
  ["![alt [S1]](http://x.example/y)", 'P[T"alt ",C1]'],
  ["`a`[S1]", 'P[K"a",C1]'],
  ["`[S1]`", 'P[K"[S1]"]'],
  ["```\n[S1]\n```", 'CB"[S1]"'],
  [R`\( a [S1] b \)`, 'P[M" a [S1] b "]'],
  ["[S1](http://x.example/y)", 'P[T"S1"]'],
]);

// ------------------------------------------------------------------------------------------------ links and images

runTable("links and images: only the visible text stays, the target is never stored", [
  ["[text](http://x.example/a)", 'P[T"text"]'],
  ["a [t](http://x.example/a) b", 'P[T"a t b"]'],
  ["![alt](http://x.example/a.png)", 'P[T"alt"]'],
  ["![](http://x.example/a.png)", ""],
  ["[**b**](http://x.example/a)", 'P[S[T"b"]]'],
  ["[a](b", 'P[T"[a](b"]'],
  ["[a] (b)", 'P[T"[a] (b)"]'],
  ["[x](a(b)c)", 'P[T"x"]'],
  ["[x](a)(b)", 'P[T"x(b)"]'],
  ["[a][b]", 'P[T"[a][b]"]'],
  ["![a [b] c](u)", 'P[T"a [b] c"]'],
  ["[![a](i)](l)", 'P[T"a"]'],
  ["[x](  javascript:alert(1)  )", 'P[T"x"]'],
  ["[x](<javascript:alert(1)>)", 'P[T"x"]'],
  ['[x](http://a.example "title")', 'P[T"x"]'],
  ["<https://x.example>", 'P[T"<https://x.example>"]'],
  ["https://x.example/a_b_c", 'P[T"https://x.example/a_b_c"]'],
  ["<b>x</b>", 'P[T"<b>x</b>"]'],
  ["![x]", 'P[T"![x]"]'],
  ["Wow! [ok]", 'P[T"Wow! [ok]"]'],
]);

// ------------------------------------------------------------------------------------------------ inline rules

runTable("inline: emphasis and code", [
  ["hello", 'P[T"hello"]'],
  ["**bold**", 'P[S[T"bold"]]'],
  ["*it*", 'P[E[T"it"]]'],
  ["***both***", 'P[E[S[T"both"]]]'],
  ["__bold__ and _italic_", 'P[S[T"bold"],T" and ",E[T"italic"]]'],
  ["a*b*c", 'P[T"a",E[T"b"],T"c"]'],
  ["snake_case_name", 'P[T"snake_case_name"]'],
  ["foo_bar_ baz", 'P[T"foo_bar_ baz"]'],
  ["शब्द_एक_ दोन", 'P[T"शब्द_एक_ दोन"]'],
  ["2 * 3 * 4", 'P[T"2 * 3 * 4"]'],
  ["**bold *nested* bold**", 'P[S[T"bold ",E[T"nested"],T" bold"]]'],
  ["*a **b** c*", 'P[E[T"a ",S[T"b"],T" c"]]'],
  ["**Step 1:** add", 'P[S[T"Step 1:"],T" add"]'],
  ["**unclosed", 'P[T"**unclosed"]'],
  ["*unclosed", 'P[T"*unclosed"]'],
  ["**x*", 'P[T"**x*"]'],
  ["*a _b* c_", 'P[E[T"a _b"],T" c_"]'],
  ["_a_ and snake_case", 'P[E[T"a"],T" and snake_case"]'],
  ["\\*not\\* and \\_not\\_", 'P[T"*not* and _not_"]'],
  ["~~gone~~", 'P[T"~~gone~~"]'],
  ["a ****", 'P[T"a ****"]'],
  ["a **** b", 'P[T"a **** b"]'],
  ["a ** ** b", 'P[T"a ** ** b"]'],
  ["`a`", 'P[K"a"]'],
  ["`` a`b ``", 'P[K"a`b"]'],
  ["` a `", 'P[K"a"]'],
  ["`a\nb`", 'P[K"a b"]'],
  ["`**x**`", 'P[K"**x**"]'],
  ["``a`", 'P[T"``a`"]'],
  ["`a", 'P[T"`a"]'],
  ["\\`a`", 'P[T"`a`"]'],
]);

runTable("inline: line breaks", [
  ["a\nb", 'P[T"a\\nb"]'],
  ["a  \nb", 'P[T"a",BR,T"b"]'],
  ["a\\\nb", 'P[T"a",BR,T"b"]'],
  ["a \nb", 'P[T"a\\nb"]'],
  ["end   ", 'P[T"end"]'],
  ["a\r\nb", 'P[T"a\\nb"]'],
  ["a\rb", 'P[T"a\\nb"]'],
  ["   \t  text", 'P[T"text"]'],
]);

// ------------------------------------------------------------------------------------------------ block rules

runTable("blocks: headings, dividers and paragraphs", [
  ["# T", 'H1[T"T"]'],
  ["### T", 'H3[T"T"]'],
  ["# T #", 'H1[T"T"]'],
  ["# C#", 'H1[T"C#"]'],
  ["#", 'P[T"#"]'],
  ["#hashtag", 'P[T"#hashtag"]'],
  ["# **b** [S1]", 'H1[S[T"b"],T" ",C1]'],
  ["---", "HR"],
  ["***", "HR"],
  ["****", "HR"],
  ["___", "HR"],
  ["- - -", "HR"],
  ["* * *", "HR"],
  ["--", 'P[T"--"]'],
  ["a\n\nb", 'P[T"a"],P[T"b"]'],
  ["a\nb", 'P[T"a\\nb"]'],
  ["Other\n-----", 'P[T"Other"],HR'],
  ["Title\n=====", 'P[T"Title\\n====="]'],
  ["| a | b |\n|---|---|\n| 1 | 2 |", 'P[T"| a | b |\\n|---|---|\\n| 1 | 2 |"]'],
  ["    code line", 'P[T"code line"]'],
  ["one\r\ntwo\r\n\r\nthree\r\n", 'P[T"one\\ntwo"],P[T"three"]'],
  ["\n\n  \n\t\n", ""],
  ["", ""],
]);

runTable("blocks: lists", [
  ["- a\n- b", 'UL[LI[P[T"a"]],LI[P[T"b"]]]'],
  ["* a\n* b", 'UL[LI[P[T"a"]],LI[P[T"b"]]]'],
  ["1. a\n2. b", 'OL(1)[LI[P[T"a"]],LI[P[T"b"]]]'],
  ["1) a\n2) b", 'OL(1)[LI[P[T"a"]],LI[P[T"b"]]]'],
  ["5. a", 'OL(5)[LI[P[T"a"]]]'],
  ["- a\n  - b", 'UL[LI[P[T"a"],UL[LI[P[T"b"]]]]]'],
  ["1. a\n   - b", 'OL(1)[LI[P[T"a"],UL[LI[P[T"b"]]]]]'],
  ["1. a\n  - b", 'OL(1)[LI[P[T"a"],UL[LI[P[T"b"]]]]]'],
  ["- a\n - b", 'UL[LI[P[T"a"]],LI[P[T"b"]]]'],
  ["- a\n\n- b", 'UL[LI[P[T"a"]],LI[P[T"b"]]]'],
  ["- a\n\nb", 'UL[LI[P[T"a"]]],P[T"b"]'],
  ["- a\nb", 'UL[LI[P[T"a\\nb"]]]'],
  ["- a\n  b", 'UL[LI[P[T"a\\nb"]]]'],
  ["text\n- a", 'P[T"text"],UL[LI[P[T"a"]]]'],
  ["text\n1. a", 'P[T"text"],OL(1)[LI[P[T"a"]]]'],
  ["text\n2. a", 'P[T"text\\n2. a"]'],
  ["Written in\n2024. It was cold.", 'P[T"Written in\\n2024. It was cold."]'],
  ["-\n- \n-", "UL[LI[],LI[],LI[]]"],
  ["- # H", 'UL[LI[H1[T"H"]]]'],
  ["- a\n  ```\n  x\n  ```", 'UL[LI[P[T"a"],CB"x"]]'],
  ["- a\n\t- b", 'UL[LI[P[T"a"],UL[LI[P[T"b"]]]]]'],
  ["- a\n- b\n1. c", 'UL[LI[P[T"a"]],LI[P[T"b"]]],OL(1)[LI[P[T"c"]]]'],
  ["- **a**: b [S1]", 'UL[LI[P[S[T"a"],T": b ",C1]]]'],
  ["- - - - x", 'UL[LI[UL[LI[UL[LI[P[T"x"]]]]]]]'],
]);

runTable("blocks: quotes", [
  ["> a", 'Q[P[T"a"]]'],
  [">a", 'Q[P[T"a"]]'],
  ["> a\nb", 'Q[P[T"a\\nb"]]'],
  ["> a\n\nb", 'Q[P[T"a"]],P[T"b"]'],
  ["> - a", 'Q[UL[LI[P[T"a"]]]]'],
  [">\n>\n> x", 'Q[P[T"x"]]'],
  ["> a\n> > b", 'Q[P[T"a"],Q[P[T"b"]]]'],
]);

runTable("blocks: code fences", [
  ["```\ncode\n```", 'CB"code"'],
  ["~~~\ncode\n~~~", 'CB"code"'],
  ["```py\nx\n```", 'CB"x"'],
  ["```\n```", 'CB""'],
  ["```py\nprint(1)", 'CB"print(1)"+open'],
  ["```", 'CB""+open'],
  ["```\na\n\nb\n```", 'CB"a\\n\\nb"'],
  ["````\na\n```\nb", 'CB"a\\n```\\nb"+open'],
  ["```\na\n`````", 'CB"a"'],
  ["  ```\n  a\n   b\n  ```", 'CB"a\\n b"'],
  ["```\n**x** [S1] \\( y \\) <b>\n```", 'CB"**x** [S1] \\\\( y \\\\) <b>"'],
  ["Run:\n```\nls\n```\nDone", 'P[T"Run:"],CB"ls",P[T"Done"]'],
  ["```a`b\nx", 'P[T"```a`b\\nx"]'],
  ["use ``` to fence", 'P[T"use ``` to fence"]'],
  ["```\r\nx = 1\r\n```\r\n", 'CB"x = 1"'],
  ["```\nx\n", 'CB"x"+open'],
]);

runTable("blocks: characters removed before parsing", [
  ["a\u0000b", 'P[T"ab"]'],
  ["x\u202Ey", 'P[T"xy"]'],
  ["a\u007fb\u0085c", 'P[T"abc"]'],
  ["a\u200eb\u200fc", 'P[T"a\u200eb\u200fc"]'],
  ["a\u200bb", 'P[T"a\u200bb"]'],
  ["```\na\u0001b\n```", 'CB"ab"'],
]);

// ------------------------------------------------------------------------------------------------ (g) Devanagari

const ZWJ = "\u200d";
const ZWNJ = "\u200c";
const KSHA = `क्${ZWJ}ष`;
const SHRI = `श्री${ZWNJ}मान`;
const MARKS = "क़ ख़ ग़ ऑ ॅ ँ ं ः ़ ्";

test("(g) Devanagari: ZWJ, ZWNJ and combining marks survive byte for byte in text nodes", () => {
  const inputs = [
    KSHA,
    SHRI,
    `${ZWJ}${ZWNJ}${ZWJ}`,
    MARKS,
    `**${KSHA}** आणि *${SHRI}*`,
    `- ${KSHA}\n- ${SHRI}`,
    `> ${SHRI}`,
    `# ${KSHA}`,
    `\`${KSHA}\``,
    `\\( ${KSHA} \\)`,
    `[${SHRI}](http://x.example)`,
    `**शब्द${ZWNJ}** पुढे`,
    `*क्${ZWJ}* पुढे`,
    `${KSHA}${ZWNJ}${ZWNJ}${ZWJ}${SHRI}`,
  ];
  for (const input of inputs) {
    const root = parseAnswer(input);
    const stored = allStrings(root).join("");
    for (const ch of [ZWJ, ZWNJ]) {
      const wanted = input.split(ch).length - 1;
      assert.equal(stored.split(ch).length - 1, wanted, `joiner count for ${JSON.stringify(input.slice(0, 12))}`);
    }
  }
});

test("(g) Devanagari: exact text in text nodes and in toPlainText", () => {
  assert.equal(toPlainText(parseAnswer(KSHA)), KSHA);
  assert.equal(toPlainText(parseAnswer(SHRI)), SHRI);
  assert.equal(toPlainText(parseAnswer(MARKS)), MARKS);
  assert.equal(toPlainText(parseAnswer(`**${KSHA}** x *${SHRI}*`)), `${KSHA} x ${SHRI}`);
  assert.equal(sigBlock(parseAnswer(KSHA)), `P[T${JSON.stringify(KSHA)}]`);
  assert.equal(sigBlock(parseAnswer(`**${SHRI}**`)), `P[S[T${JSON.stringify(SHRI)}]]`);
  assert.equal(sigBlock(parseAnswer(`*${KSHA}*`)), `P[E[T${JSON.stringify(KSHA)}]]`);
  // A joiner right before a closing marker is part of the word, not whitespace.
  assert.equal(sigBlock(parseAnswer(`**शब्द${ZWNJ}** पुढे`)), `P[S[T${JSON.stringify(`शब्द${ZWNJ}`)}],T" पुढे"]`);
  assert.equal(sigBlock(parseAnswer(`*क्${ZWJ}* पुढे`)), `P[E[T${JSON.stringify(`क्${ZWJ}`)}],T" पुढे"]`);
  // Underscores between devanagari letters are not emphasis (intraword).
  assert.equal(sigBlock(parseAnswer("शब्द_एक_दोन")), 'P[T"शब्द_एक_दोन"]');
  assert.equal(sigBlock(parseAnswer("_मराठी_ आणि")), 'P[E[T"मराठी"],T" आणि"]');
});

test("(g) Devanagari: nothing is normalised or trimmed inside words, a long run is kept whole", () => {
  const run = `क्${ZWJ}ष${ZWNJ}`.repeat(2_000);
  assert.equal(toPlainText(parseAnswer(run)), run.slice(0, run.length));
  const decomposed = "क\u093c"; // letter + nukta, not the precomposed form
  assert.equal(toPlainText(parseAnswer(decomposed)), decomposed);
  assert.equal(toPlainText(parseAnswer("e\u0301")), "e\u0301");
  const spaced = `a${ZWJ} ${ZWNJ}b`;
  assert.equal(toPlainText(parseAnswer(spaced)), spaced);
});

test("(g) Devanagari: every corpus sample with joiners keeps all of them", () => {
  for (const s of STATIC_SAMPLES) {
    const joiners = (s.text.match(/[\u200c\u200d]/g) ?? []).length;
    if (joiners === 0) continue;
    if (s.forbid && s.forbid.length > 0) continue;
    const stored = allStrings(parseAnswer(s.text)).join("");
    assert.equal((stored.match(/[\u200c\u200d]/g) ?? []).length, joiners, s.id);
  }
});

// ------------------------------------------------------------------------------------------------ (i) plain text

function plain(input: string): string {
  return toPlainText(parseAnswer(input));
}

test("(i) plain text: visible text with the markers removed", () => {
  const table: Array<[string, string]> = [
    ["Hello **world**", "Hello world"],
    ["*a* _b_ ***c***", "a b c"],
    ["# T\n\npara", "T\n\npara"],
    ["- a\n- b", "a\nb"],
    ["1. a\n2. b", "a\nb"],
    ["- a\n  - b\n- c", "a\nb\nc"],
    ["> q\n\nafter", "q\n\nafter"],
    ["```py\nx = 1\ny = 2\n```", "x = 1\ny = 2"],
    ["Use `code` here", "Use code here"],
    [R`Then \( x^2 \) and $y$ and \[ z \]`, "Then  x^2  and y and  z "],
    ["A [S1] B [S22]", "A [S1] B [S22]"],
    ["a  \nb", "a\nb"],
    ["a\n\n---\n\nb", "a\n\nb"],
    ["[text](http://x.example) and ![alt](http://x.example/i.png)", "text and alt"],
    ["costs $5 and $10", "costs $5 and $10"],
    ["<script>x</script>", "<script>x</script>"],
    ["", ""],
    ["- ", ""],
    ["```\n```", ""],
    ["| a | b |", "| a | b |"],
  ];
  for (const [input, expected] of table) assert.equal(plain(input), expected, `input ${JSON.stringify(input.slice(0, 30))}`);
});

test("(i) plain text: ordinary answers in English and Marathi", () => {
  const byId = (id: string) => (STATIC_SAMPLES.find((s) => s.id === id) as { text: string }).text;
  assert.equal(
    plain(byId("good-en-steps")),
    [
      "Solving the equation",
      "",
      "We solve 2x + 3 = 11 in three steps [S1].",
      "",
      "Subtract 3 from both sides: 2x = 8.",
      "Divide both sides by 2: x = 4.",
      "Check: 2(4) + 3 = 11, so the answer is correct.",
      "",
      "Always check the answer by substituting it back [S2].",
      "",
      "In short, isolate the variable first.",
    ].join("\n"),
  );
  assert.equal(
    plain(byId("good-mr-steps")),
    [
      "समीकरण सोडवणे",
      "",
      "2x + 3 = 11 हे समीकरण तीन पायऱ्यांत सोडवू [S1].",
      "",
      "दोन्ही बाजूंमधून 3 वजा करा: 2x = 8.",
      "दोन्ही बाजूंना 2 ने भागा: x = 4.",
      "पडताळा: 2(4) + 3 = 11, म्हणून उत्तर बरोबर आहे.",
      "",
      "उत्तर नेहमी परत ठेवून तपासा [S2].",
      "",
      "थोडक्यात, चल वेगळे करा.",
    ].join("\n"),
  );
  assert.equal(
    plain(byId("good-en-quadratic")),
    [
      "For  ax^2 + bx + c = 0  the roots are given by the quadratic formula [S1]:",
      "",
      " x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a} ",
      "",
      "The expression  b^2 - 4ac  is the discriminant [S2]:",
      "",
      "if it is positive, there are two real roots;",
      "if it is zero, there is one repeated root;",
      "if it is negative, there are no real roots.",
    ].join("\n"),
  );
  assert.equal(
    plain(byId("good-en-list")),
    [
      "React components have three main ideas [S1][S2]:",
      "",
      "Props: inputs passed from a parent.",
      "State: data a component owns.",
      "Use useState for simple values.",
      "Use useReducer for complex updates.",
      "Effects: work done after rendering.",
      "",
      "function Hello({ name }) {",
      "  return <h1>Hello {name}</h1>;",
      "}",
      "",
      "Try it with your own name.",
    ].join("\n"),
  );
  assert.equal(
    plain(byId("good-currency-math")),
    "A book costs $5 and a pen costs $10. The total is $5 + $10 = $15, or in symbols  p = 5 + 10  [S1].",
  );
});

test("(i) plain text: the plain text of an ordinary answer is a fixed point (parsing it again changes nothing)", () => {
  for (const s of STATIC_SAMPLES) {
    if (!s.good) continue;
    const once = plain(s.text);
    const twice = plain(once);
    assert.equal(twice.replace(/\s+/g, " ").trim(), once.replace(/\s+/g, " ").trim(), s.id);
  }
});

test("(i) plain text: text without any markup is returned unchanged", () => {
  for (const text of ["Hello, world.", "2 + 3 = 5", "नमस्कार, जग.", "a b c", "It is 5 o'clock; ok?"]) assert.equal(plain(text), text);
});

test("(i) plain text: math nodes give their TeX source, cite nodes give [S{n}]", () => {
  const root = parseAnswer(R`\( x_1 \) [S7]`);
  assert.equal(nodesOfType(root, "math").length, 1);
  assert.equal(toPlainText(root), " x_1  [S7]");
});

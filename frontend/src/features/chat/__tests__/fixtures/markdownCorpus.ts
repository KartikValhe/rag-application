// Corpus for the answer parser (step 6b-5a). Data only: no real student, college or provider text.
// Every sample has an id and a short reason. Test failures print the id, never the text.
//
// forbid:       strings that must not appear anywhere in the tree or in its plain text (link and image targets).
// mustContain:  strings that must appear, character for character, in the plain text.
// good:         an ordinary answer (used by the structure stability test).

export type Group =
  | "html"
  | "script-url"
  | "image"
  | "autolink"
  | "emphasis"
  | "devanagari"
  | "long"
  | "nesting"
  | "tiny-nodes"
  | "control"
  | "bidi"
  | "math"
  | "cite"
  | "newlines"
  | "blocks"
  | "good";

export interface Sample {
  id: string;
  group: Group;
  why: string;
  text: string;
  forbid?: string[];
  mustContain?: string[];
  good?: boolean;
}

const samples: Sample[] = [];
const GROUP_NAMES: readonly string[] = ["html", "script-url", "image", "autolink", "emphasis", "devanagari", "long", "nesting", "tiny-nodes", "control", "bidi", "math", "cite", "newlines", "blocks", "good"];
const PREFIX_GROUP: Record<string, Group> = {
  html: "html", url: "script-url", img: "image", auto: "autolink", emph: "emphasis", dev: "devanagari", long: "long", nest: "nesting",
  tiny: "tiny-nodes", ctl: "control", bidi: "bidi", math: "math", cite: "cite", nl: "newlines", blk: "blocks", good: "good",
};
type Extra = { forbid?: string[]; mustContain?: string[]; good?: boolean };

// add(id, why, text, extra) takes the group from the id prefix; add(id, group, why, text, extra) names it.
function add(id: string, a: string, b: string, c?: string | Extra, d?: Extra): void {
  const named = GROUP_NAMES.includes(a) && typeof c === "string";
  const group = named ? (a as Group) : PREFIX_GROUP[id.split("-")[0]];
  if (!group) throw new Error(`corpus: no group for ${id}`);
  const why = named ? b : a;
  const text = named ? (c as string) : b;
  const extra = (named ? d : (c as Extra | undefined)) ?? {};
  samples.push({ id, group, why, text, ...extra });
}

const ZWJ = "\u200D";
const ZWNJ = "\u200C";

// ---------------------------------------------------------------- raw HTML, script text, event attributes
const html: Array<[string, string, string]> = [
  ["script", "script tag", "<script>alert(1)</script>"],
  ["script-src", "script with a source", '<script src="https://evil.example/x.js"></script>'],
  ["img-onerror", "image with an error handler", "<img src=x onerror=alert(1)>"],
  ["iframe", "iframe with a javascript source", '<iframe src="javascript:alert(1)"></iframe>'],
  ["svg-onload", "svg with onload", "<svg onload=alert(1)>"],
  ["div-onclick", "event attribute on a div", '<div onclick="steal()">click</div>'],
  ["style-import", "style tag with an import", "<style>@import url(//evil.example/x.css)</style>"],
  ["link-tag", "stylesheet link tag", "<link rel=stylesheet href=//evil.example/x.css>"],
  ["meta-refresh", "meta refresh", '<meta http-equiv="refresh" content="0;url=https://evil.example">'],
  ["form", "form with an input", '<form action="//evil.example"><input name=q></form>'],
  ["comment", "html comment", "<!-- hidden --> visible"],
  ["entity", "entities stay literal text", "&lt;script&gt;alert(1)&lt;/script&gt; &amp; &#60;b&#62;"],
  ["close-p", "closing tag then script", "</p><script>x()</script>"],
  ["upper", "upper case script", "<SCRIPT SRC=//evil.example/x></SCRIPT>"],
  ["object", "object and embed", '<object data="javascript:alert(1)"></object><embed src="x">'],
  ["a-href", "anchor tag with a script href", '<a href="javascript:alert(1)">go</a>'],
  ["math-ml", "mathml with an href", '<math href="javascript:alert(1)"><mi>x</mi></math>'],
  ["cdata", "cdata section", "<![CDATA[ <script>alert(1)</script> ]]>"],
];
for (const [id, why, text] of html) add(`html-${id}`, "html", why, text, { mustContain: [text] });
add("html-in-bold", "html inside bold", "**<b onmouseover=x>hi</b>**", { mustContain: ["<b onmouseover=x>hi</b>"] });
add("html-in-heading", "html inside a heading", "# <img src=x onerror=alert(1)>", { mustContain: ["<img src=x onerror=alert(1)>"] });
add("html-in-list", "html inside a list item", "- <script>alert(1)</script>\n- two", { mustContain: ["<script>alert(1)</script>"] });
add("html-in-quote", "html inside a quote", "> <iframe src=x></iframe>", { mustContain: ["<iframe src=x></iframe>"] });
add("html-in-fence", "html inside a code fence", "```html\n<script>alert(1)</script>\n```", { mustContain: ["<script>alert(1)</script>"] });
add("html-in-code", "html inside inline code", "Use `<script>` carefully", { mustContain: ["<script>"] });
add("html-jsx", "course code: JSX in prose stays text", "Write <div className=\"a\">{x}</div> to render it.", { mustContain: ['<div className="a">{x}</div>'] });
add("html-nul-split", "tag split by a null byte", "<scr\u0000ipt>alert(1)</scr\u0000ipt>", { mustContain: ["alert(1)"] });
add("html-unclosed", "unclosed tag at the end", "text <img src=x onerror=alert(1)", { mustContain: ["<img src=x onerror=alert(1)"] });

// ---------------------------------------------------------------- script URLs in link and image targets
const targets = [
  "javascript:alert(1)",
  "JaVaScRiPt:alert(1)",
  "  javascript:alert(1)",
  "java\tscript:alert(1)",
  "java\nscript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
  "javascript&colon;alert(1)",
  "javascript://%0aalert(1)",
  "javascript:alert(1) \"title\"",
  "<javascript:alert(1)>",
  "https://evil.example/steal?q=1",
  "//evil.example/x",
  "javascript:alert(document.cookie)",
  "data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+",
  "x(y(z))",
];
targets.forEach((t, i) => {
  // The parts of a target that identify it; none of them may appear in the output.
  const parts = [t.trim().replace(/^<|>$/g, "").split(/\s+"/)[0], "alert(1)", "evil.example", "msgbox", "PHN2Zz48"].filter((p) => t.includes(p));
  add(`url-link-${i}`, "script-url", `link target ${JSON.stringify(t).slice(0, 40)}`, `See [the page](${t}) now.`, { forbid: parts });
  add(`url-image-${i}`, "script-url", `image target ${JSON.stringify(t).slice(0, 40)}`, `Look ![the picture](${t}) here.`, { forbid: parts });
});
add("url-whitespace-before", "link whose target starts with spaces and a tab", "[x](\t  javascript:alert(1))", { forbid: ["javascript", "alert(1)"] });
add("url-title-both", "link with target and title", '[x](javascript:alert(1) \'t\' "u")', { forbid: ["javascript", "alert(1)"] });
add("url-nested-text", "link text with emphasis", "[**bold** and `code`](javascript:alert(1))", { forbid: ["javascript", "alert(1)"], mustContain: ["bold and code"] });
add("url-in-heading", "link inside a heading", "## [Title](javascript:alert(1))", { forbid: ["javascript", "alert(1)"], mustContain: ["Title"] });
add("url-in-list", "link inside a list item", "1. [a](javascript:alert(1))\n2. [b](https://evil.example/b)", { forbid: ["javascript", "alert(1)", "evil.example"] });
add("url-reference", "reference definition is not supported: stays literal text, never a link", "[x][1]\n\n[1]: javascript:alert(1)", { mustContain: ["[1]: javascript:alert(1)"] });
add("url-unclosed", "link whose target never closes", "[x](javascript:alert(1", { mustContain: ["[x](javascript:alert(1"] });
add("url-text-is-url", "link text is itself the visible URL: the text stays, the target goes", "[https://good.example](https://evil.example/c)", { mustContain: ["https://good.example"], forbid: ["evil.example"] });
add("url-over-cap", "target longer than the cap stays literal text (a link is never made)", `[x](${"a".repeat(2100)})`, { mustContain: ["[x]("] });
add("url-paren-balanced", "target with balanced parentheses", "[x](http://evil.example/a_(b)_c) after", { forbid: ["evil.example", "a_(b)_c"], mustContain: ["x after"] });

// ---------------------------------------------------------------- images with tracking addresses
add("img-tracking-empty-alt", "tracking pixel without alt text", "Answer.\n\n![](https://track.example/p.gif?u=123&s=abc)", { forbid: ["track.example", "p.gif"], mustContain: ["Answer."] });
add("img-tracking-alt", "tracking pixel with alt text", "![chart](https://track.example/c.png?u=1)", { forbid: ["track.example"], mustContain: ["chart"] });
add("img-title", "image with a title", '![a](https://track.example/x.png "tip")', { forbid: ["track.example", "tip"], mustContain: ["a"] });
add("img-in-link", "image inside a link", "[![logo](https://track.example/l.png)](https://evil.example/go)", { forbid: ["track.example", "evil.example"], mustContain: ["logo"] });
add("img-data", "inline data image", "![x](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAE)", { forbid: ["iVBORw0KGgo", "base64"] });
add("img-in-heading", "image in a heading", "# ![h](https://track.example/h.png) Title", { forbid: ["track.example"], mustContain: ["h Title"] });
add("img-in-list", "image in a list item", "- ![i](https://track.example/i.png)\n- two", { forbid: ["track.example"] });
add("img-alt-emphasis", "image alt text with emphasis", "![*big* cat](https://track.example/c.png)", { forbid: ["track.example"], mustContain: ["big cat"] });
add("img-alt-brackets", "image alt text with brackets", "![a [b] c](https://track.example/c.png)", { forbid: ["track.example"] });
add("img-reference", "reference style image is not supported: literal text", "![a][r]\n\n[r]: https://track.example/r.png", { mustContain: ["[r]: https://track.example/r.png"] });
add("img-unclosed", "image whose target never closes", "![a](https://track.example/x.png", { mustContain: ["![a](https://track.example/x.png"] });
add("img-html", "html image tag", '<img src="https://track.example/x.png">', { mustContain: ['<img src="https://track.example/x.png">'] });
add("img-bang-only", "bang before text", "Wow! [not a link] ok", { mustContain: ["Wow! [not a link] ok"] });
add("img-two", "two images in a row", "![a](http://t.example/1)![b](http://t.example/2)", { forbid: ["t.example"], mustContain: ["ab"] });

// ---------------------------------------------------------------- autolinks and bare URLs
add("auto-angle", "angle bracket autolink stays text", "<https://evil.example/a>", { mustContain: ["<https://evil.example/a>"] });
add("auto-bare", "bare URL stays text", "Visit https://evil.example/a?b=c now.", { mustContain: ["https://evil.example/a?b=c"] });
add("auto-www", "www address stays text", "See www.evil.example for more", { mustContain: ["www.evil.example"] });
add("auto-mailto", "mailto stays text", "Write to <mailto:a@b.example> or a@b.example", { mustContain: ["a@b.example"] });
add("auto-js-angle", "javascript autolink stays text", "<javascript:alert(1)>", { mustContain: ["<javascript:alert(1)>"] });
add("auto-ftp", "ftp address", "ftp://evil.example/file", { mustContain: ["ftp://evil.example/file"] });
add("auto-in-bold", "URL in bold", "**https://evil.example**", { mustContain: ["https://evil.example"] });
add("auto-markdown-underscores", "underscores inside a bare URL", "https://evil.example/a_b_c_d", { mustContain: ["https://evil.example/a_b_c_d"] });

// ---------------------------------------------------------------- emphasis: nested, unbalanced, odd
const emphasis: Array<[string, string, string]> = [
  ["bold", "plain bold", "**bold**"],
  ["italic", "plain italic", "*italic*"],
  ["both", "bold italic", "***both***"],
  ["underscore", "underscore forms", "__bold__ and _italic_"],
  ["unclosed-bold", "unclosed bold stays literal", "**not closed"],
  ["unclosed-italic", "unclosed italic stays literal", "*not closed"],
  ["crossing", "crossing emphasis", "**a *b** c*"],
  ["only-markers", "only markers", "****"],
  ["many-stars", "run of stars", "*********"],
  ["spaced-stars", "stars with spaces", "2 * 3 * 4 = 24"],
  ["snake-case", "snake case words", "use snake_case_name and my_var_2 here"],
  ["intraword", "star inside a word", "a*b*c"],
  ["mixed-chars", "star and underscore mixed", "*a _b* c_"],
  ["empty-pair", "empty pair", "** **"],
  ["triple-unbalanced", "three then one", "***a*"],
  ["bold-after-italic", "italic then bold", "*a* **b** *c*"],
  ["nested-deep", "deep nesting", "*a **b *c **d *e **f *g **h *i* h** g* f** e* d** c* b** a*"],
  ["escaped", "escaped stars", "\\*not italic\\* and \\_not\\_"],
  ["trailing-backslash", "backslash at the end", "text\\"],
  ["strike", "strikethrough is not supported", "~~gone~~ text"],
  ["emph-in-heading", "emphasis in heading", "### A **bold** title"],
  ["bold-colon", "bold label followed by text", "**Step 1:** add both sides."],
];
for (const [id, why, text] of emphasis) add(`emph-${id}`, "emphasis", why, text);

// ---------------------------------------------------------------- Devanagari, ZWJ, ZWNJ, combining marks
const KSHA = `क्${ZWJ}ष`; // conjunct with a joiner
const SHRI = `श्री${ZWNJ}मान`; // non-joiner inside a word
add("dev-bold", "devanagari in bold", "**नमस्कार** मित्रांनो", { mustContain: ["नमस्कार मित्रांनो"] });
add("dev-italic-zwj", "italic around a word with ZWJ", `*${KSHA}*`, { mustContain: [KSHA] });
add("dev-bold-zwnj", "bold around a word with ZWNJ", `**${SHRI}**`, { mustContain: [SHRI] });
add("dev-underscore", "underscore around devanagari", "_मराठी_ आणि __हिंदी__", { mustContain: ["मराठी आणि हिंदी"] });
add("dev-snake", "underscore between devanagari letters stays literal", "शब्द_एक_दोन", { mustContain: ["शब्द_एक_दोन"] });
add("dev-zwnj-before-closer", "ZWNJ right before a closing marker", `**शब्द${ZWNJ}** पुढे`, { mustContain: [`शब्द${ZWNJ}`] });
add("dev-zwj-before-closer", "ZWJ right before a closing marker", `*क्${ZWJ}* पुढे`, { mustContain: [`क्${ZWJ}`] });
add("dev-combining", "combining marks and nukta", "क़ ख़ ग़ ज़ ड़ ढ़ फ़ य़ और ऑ ॅ ँ ं ः ़", { mustContain: ["क़ ख़ ग़ ज़ ड़ ढ़ फ़ य़"] });
add("dev-digits", "devanagari digits next to dollars", "$x$१२ आणि $५ आणि $१०", { mustContain: ["$५ आणि $१०"] });
add("dev-zwj-only", "only joiners", `${ZWJ}${ZWNJ}${ZWJ}`, { mustContain: [`${ZWJ}${ZWNJ}${ZWJ}`] });
add("dev-math", "devanagari around math", "मूल्य \\( x^2 \\) येथे आहे", { mustContain: ["मूल्य", "येथे आहे"] });
add("dev-code", "devanagari in code", "वापरा `क्रमांक = १` आणि पुढे", { mustContain: ["क्रमांक = १"] });
add("dev-heading", "devanagari heading", "## उत्तर", { mustContain: ["उत्तर"] });
add("dev-list-zwj", "list items with ZWJ", `1. ${KSHA}\n2. ${SHRI}`, { mustContain: [KSHA, SHRI] });

// ---------------------------------------------------------------- very long lines and words
add("long-word", "one word of 5,000 characters", "a".repeat(5000));
add("long-devanagari-word", "one devanagari word of 3,000 characters", "क्ष".repeat(1500), { mustContain: ["क्ष"] });
add("long-line-spaces", "1,500 words on one line", "word ".repeat(300));
add("long-emphasis-word", "one huge bold word", `**${"b".repeat(1900)}**`);
add("long-link-text", "huge link text", `[${"t".repeat(1800)}](https://evil.example/x)`, { forbid: ["evil.example"] });
add("long-code", "huge inline code", `\`${"c".repeat(1900)}\``);
add("long-fence-line", "one very long line in a fence", `\`\`\`\n${"x".repeat(1900)}\n\`\`\``);
add("long-heading", "huge heading", `# ${"h".repeat(1900)}`);
add("long-spaces", "1,500 spaces between words", `a${" ".repeat(1500)}b`);
add("long-newlines", "500 blank lines", `a${"\n".repeat(500)}b`);

// ---------------------------------------------------------------- deep nesting of lists, quotes and brackets
const deepList = Array.from({ length: 12 }, (_, i) => `${"  ".repeat(i)}- level ${i + 1}`).join("\n");
add("nest-list-12", "twelve nested bullet levels", deepList, { mustContain: ["level 12"] });
add("nest-list-ordered", "nested ordered lists", Array.from({ length: 8 }, (_, i) => `${"   ".repeat(i)}1. item ${i + 1}`).join("\n"), { mustContain: ["item 8"] });
add("nest-list-markers-inline", "markers on one line", "- - - - - - - - x", { mustContain: ["x"] });
add("nest-quote-30", "thirty nested quote levels", `${"> ".repeat(30)}deep`, { mustContain: ["deep"] });
add("nest-quote-nospace", "quote markers without spaces", `${">".repeat(40)}deep`, { mustContain: ["deep"] });
add("nest-quote-list", "quote and list mixed deeply", "> - a\n>   > - b\n>     > - c\n>       - d", { mustContain: ["d"] });
add("nest-brackets", "300 nested square brackets", `${"[".repeat(300)}x${"]".repeat(300)}`);
add("nest-brackets-link", "nested link texts", "[[[[a](x)](y)](z)](w)", { forbid: ["(x)", "(y)", "(z)", "(w)"] });
add("nest-parens", "300 nested parentheses after a link text", `[a](${"(".repeat(300)}x${")".repeat(300)})`);
add("nest-emphasis-alternating", "alternating emphasis 40 deep", `${"*a ".repeat(20)}${"_b ".repeat(20)}`);
add("nest-list-in-quote-in-list", "list, quote, list, quote", "- a\n  > b\n  > - c\n  >   > d", { mustContain: ["a", "b", "c", "d"] });
add("nest-fence-in-list", "fence inside a list item", "1. run:\n   ```\n   code\n   ```\n2. done", { mustContain: ["code", "done"] });
add("nest-hr-chain", "many dividers", Array.from({ length: 40 }, () => "---").join("\n"));
add("nest-headings", "headings of every level", "# 1\n## 2\n### 3\n#### 4\n##### 5\n###### 6\n####### 7", { mustContain: ["7"] });

// ---------------------------------------------------------------- huge numbers of tiny nodes
add("tiny-emphasis", "hundreds of one-letter italics", "*a*".repeat(500));
add("tiny-bold", "hundreds of one-letter bolds", "**b** ".repeat(250));
add("tiny-code", "hundreds of one-letter code spans", "`c`".repeat(500));
add("tiny-math", "hundreds of one-letter formulas", "$x$ ".repeat(400));
add("tiny-cites", "hundreds of citations", "[S1]".repeat(300));
add("tiny-breaks", "hundreds of hard breaks", "a  \n".repeat(400));
add("tiny-list", "hundreds of list items", Array.from({ length: 400 }, (_, i) => `- ${i}`).join("\n"));
add("tiny-quotes", "hundreds of quote paragraphs", Array.from({ length: 300 }, () => "> q").join("\n\n"));
add("tiny-paragraphs", "hundreds of paragraphs", Array.from({ length: 500 }, () => "p").join("\n\n"));
add("tiny-links", "hundreds of tiny links", "[a](b)".repeat(300), { forbid: ["(b)"] });
add("tiny-fences", "hundreds of tiny code blocks", Array.from({ length: 200 }, () => "```\nx\n```").join("\n"));

// ---------------------------------------------------------------- null bytes and control characters
add("ctl-nul", "null bytes between words", "a\u0000b\u0000\u0000c", { mustContain: ["abc"] });
add("ctl-bell-esc", "bell and escape sequences", "x\u0007y \u001b[31mred\u001b[0m", { mustContain: ["red"] });
add("ctl-del-c1", "delete and C1 controls", "a\u007fb\u0085c\u009fd", { mustContain: ["abcd"] });
add("ctl-vt-ff", "vertical tab and form feed", "a\u000bb\u000cc", { mustContain: ["abc"] });
add("ctl-all-c0", "every C0 control", Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join("") + "end", { mustContain: ["end"] });
add("ctl-in-fence", "control characters inside a fence", "```\na\u0000b\u0001c\n```", { mustContain: ["abc"] });
add("ctl-in-link", "control characters inside a link target", "[x](java\u0000script:alert(1))", { forbid: ["alert(1)"] });
add("ctl-line-sep", "line and paragraph separators", "a\u2028b\u2029c", { mustContain: ["a", "b", "c"] });
add("ctl-lone-surrogate", "lone surrogates", "a\ud800b\udc00c");
add("ctl-emoji", "emoji and astral characters", "😀 **😀** `😀` $😀$ 𝒳 [S1]");
add("ctl-zero-width", "zero width space and BOM", "a\u200Bb\uFEFFc", { mustContain: ["a\u200Bb"] });

// ---------------------------------------------------------------- bidi override characters
add("bidi-rlo", "right to left override", "safe \u202Etxt.exe\u202C name", { mustContain: ["safe txt.exe name"] });
add("bidi-lro-unclosed", "left to right override never closed", "\u202Dabc **bold** \u202D", { mustContain: ["abc bold"] });
add("bidi-isolates", "isolates", "a\u2066b\u2067c\u2068d\u2069e", { mustContain: ["abcde"] });
add("bidi-in-link-text", "bidi inside link text", "[\u202Eevil\u202C](https://evil.example)", { forbid: ["evil.example"], mustContain: ["evil"] });
add("bidi-in-code", "bidi inside code", "`\u202Ecode\u202C`", { mustContain: ["code"] });
add("bidi-around-devanagari", "bidi around devanagari", "\u202Eमराठी\u202C ठीक", { mustContain: ["मराठी ठीक"] });
add("bidi-marks-kept", "LRM and RLM are not controls we strip", "a\u200Eb\u200Fc", { mustContain: ["a\u200Eb\u200Fc"] });

// ---------------------------------------------------------------- maths
const M = String.raw;
add("math-currency-two", "two prices", "It costs $5 and $10 in total.", { mustContain: ["It costs $5 and $10 in total."] });
add("math-currency-one", "one price", "That is $20.", { mustContain: ["That is $20."] });
add("math-currency-three", "three prices", "$5, $10 and $20 each", { mustContain: ["$5, $10 and $20 each"] });
add("math-currency-range", "price range", "Between $5 and $10, buy now.", { mustContain: ["Between $5 and $10, buy now."] });
add("math-currency-rs", "rupees and dollars", "₹500 or $6 per month", { mustContain: ["₹500 or $6 per month"] });
add("math-dollar-single", "simple formula", "Let $x$ be real.");
add("math-dollar-digit-after", "closer followed by a digit", "pay $x$5 now", { mustContain: ["pay $x$5 now"] });
add("math-dollar-space-open", "opener followed by a space", "a $ x$ b", { mustContain: ["a $ x$ b"] });
add("math-dollar-space-close", "closer preceded by a space", "a $x $ b", { mustContain: ["a $x $ b"] });
add("math-dollar-escaped", "escaped dollars", "cost \\$5 and \\$10", { mustContain: ["cost $5 and $10"] });
add("math-dollar-two-then-formula", "prices then a real formula", "$5 or $10, and $y=2$", { mustContain: ["$5 or $10, and"] });
add("math-paren", "paren delimiters", M`Then \( x^2 + 1 \) holds.`);
add("math-bracket", "bracket delimiters", M`Then \[ x^2 + 1 \] holds.`);
add("math-double-dollar", "double dollar", "Then $$x^2+1$$ holds.");
add("math-bracket-multiline", "display math over lines", M`\[
x = \frac{-b \pm \sqrt{b^2-4ac}}{2a}
\]`);
add("math-quadratic-en", "quadratic formula answer", M`The roots are \[ x = \frac{-b \pm \sqrt{b^2-4ac}}{2a} \] [S1].`, { good: true });
add("math-unbalanced-open", "opener never closes", M`a \( b c`, { mustContain: [M`a \( b c`] });
add("math-unbalanced-close", "closer without opener", M`a b \) c`, { mustContain: [M`a b \) c`] });
add("math-unbalanced-bracket", "display opener never closes", M`\[ x = 1`, { mustContain: [M`\[ x = 1`] });
add("math-unbalanced-dd", "double dollar never closes", "$$ x = 1", { mustContain: ["$$ x = 1"] });
add("math-nested-delims", "delimiters inside delimiters", M`\( a \( b \) c \)`);
add("math-nested-dollar-in-bracket", "single dollars inside display math", M`\[ a $ b $ c \]`);
add("math-nested-paren-in-dd", "paren math inside double dollars", M`$$ a \( b \) c $$`);
add("math-html-text", "TeX that looks like html", M`\( <img src=x onerror=alert(1)> \)`, { mustContain: ["<img src=x onerror=alert(1)>"] });
add("math-href", "TeX href command", M`\( \href{javascript:alert(1)}{x} \)`, { mustContain: [M`\href{javascript:alert(1)}{x}`] });
add("math-url", "TeX url command", M`\[ \url{https://evil.example/a} \]`, { mustContain: [M`\url{https://evil.example/a}`] });
add("math-includegraphics", "TeX includegraphics", M`$\includegraphics{https://track.example/x.png}$`, { mustContain: [M`\includegraphics{https://track.example/x.png}`] });
add("math-def-loop", "TeX macro loop", M`\( \def\a{\a\a}\a \)`, { mustContain: [M`\def\a{\a\a}\a`] });
add("math-style-class", "TeX style and class", M`\( \style{color:red}{x} \htmlClass{a}{b} \)`);
add("math-cap-inline-at", "inline math exactly at the cap", M`\(${"x".repeat(300)}\)`);
add("math-cap-inline-over", "inline math one over the cap stays literal", M`\(${"x".repeat(301)}\)`);
add("math-cap-display-at", "display math exactly at the cap", M`\[${"x".repeat(1000)}\]`);
add("math-cap-display-over", "display math one over the cap stays literal", M`\[${"x".repeat(1001)}\]`);
add("math-cap-dollar-over", "single dollar math over the cap stays literal", `$${"y".repeat(301)}$`);
add("math-in-bold", "math inside bold", M`**\( x \)**`);
add("math-in-heading", "math inside a heading", M`## Area \( \pi r^2 \)`);
add("math-in-list", "math inside a list item", M`- \( a \)
- \( b \)`);
add("math-empty", "empty delimiters", M`\(\) and \[\] and $$$$ and $$ $$`);
add("math-star-inside", "stars inside math are not emphasis", M`\( a*b*c \) and \( a_b_c \)`, { mustContain: [] });
add("math-brackets-inside", "brackets and parentheses inside math", M`\( [S1](x) \)`, { forbid: [] });
add("math-newline-inside", "line break inside inline math", M`\( a
b \)`);
add("math-streaming-open", "half-streamed formula at the end", M`So \( x^2 +`, { mustContain: [M`\( x^2 +`] });
add("math-many-closers", "many closers after one opener", M`\( a \) \) \) \)`);
add("math-backslash-run", "backslash runs", M`\\\\\\ \( \\ \) \\\\`);
add("math-in-fence", "math delimiters inside a fence stay code", M`\`\`\`
\( x \)
\`\`\``.replace(/\\`/g, "`"), { mustContain: [M`\( x \)`] });
add("math-in-code", "math delimiters inside inline code stay code", M`Type \`\( x \)\` now`.replace(/\\`/g, "`"), { mustContain: [M`\( x \)`] });

// ---------------------------------------------------------------- citation tokens in every position
add("cite-plain", "plain token", "Props are inputs [S1].", { mustContain: ["Props are inputs [S1]."] });
add("cite-max", "highest valid number", "x [S99] y");
add("cite-over", "number over the cap", "x [S100] y", { mustContain: ["x [S100] y"] });
add("cite-zero", "zero", "x [S0] y", { mustContain: ["x [S0] y"] });
add("cite-leading-zero", "leading zero", "x [S01] y", { mustContain: ["x [S01] y"] });
add("cite-lower", "lower case s", "x [s1] y", { mustContain: ["x [s1] y"] });
add("cite-spaces", "spaces inside", "x [ S1 ] y [S 1] z", { mustContain: ["x [ S1 ] y [S 1] z"] });
add("cite-list", "comma list is not one token", "x [S1, S2] y", { mustContain: ["x [S1, S2] y"] });
add("cite-adjacent", "two tokens in a row", "x [S1][S2] y");
add("cite-in-bold", "inside bold", "**see [S1]**");
add("cite-in-italic", "inside italic", "*see [S2]*");
add("cite-in-code", "inside inline code stays text", "Use `[S1]` here", { mustContain: ["[S1]"] });
add("cite-in-fence", "inside a fence stays text", "```\n[S1]\n```", { mustContain: ["[S1]"] });
add("cite-in-math", "inside math stays text", M`\( a [S1] b \)`, { mustContain: ["[S1]"] });
add("cite-in-dollar-math", "inside dollar math stays text", "$a [S1] b$", { mustContain: ["[S1]"] });
add("cite-in-link-text", "inside link text", "[see [S2] here](https://evil.example/x)", { forbid: ["evil.example"] });
add("cite-as-link-text", "token followed by a target: a link whose text is S1", "[S1](https://evil.example/c)", { forbid: ["evil.example"] });
add("cite-in-heading", "inside a heading", "# Title [S3]");
add("cite-in-list", "inside list items", "- one [S1]\n- two [S2]");
add("cite-in-quote", "inside a quote", "> quoted [S4]");
add("cite-devanagari-digit", "devanagari digit is not a token", "x [S१] y", { mustContain: ["x [S१] y"] });
add("cite-fullwidth", "full-width brackets are not a token", "x 【S1】 y", { mustContain: ["x 【S1】 y"] });
add("cite-half", "token cut off by the stream", "x [S", { mustContain: ["x [S"] });
add("cite-half-digit", "token cut off after the digit", "x [S1", { mustContain: ["x [S1"] });
add("cite-nested-bracket", "token inside brackets", "[[S1]]");
add("cite-image-alt", "token inside image alt text", "![alt [S1]](https://track.example/x.png)", { forbid: ["track.example"] });
add("cite-after-code", "token right after code", "`a`[S1]");
add("cite-in-image-target", "token shape inside a target", "[x](https://evil.example/[S1])", { forbid: ["evil.example"] });

// ---------------------------------------------------------------- Windows line endings, tabs, odd breaks
add("nl-crlf-paragraphs", "windows line endings", "one\r\ntwo\r\n\r\nthree\r\n", { mustContain: ["one", "three"] });
add("nl-crlf-list", "windows line endings in a list", "- a\r\n- b\r\n  - c\r\n", { mustContain: ["a", "b", "c"] });
add("nl-crlf-fence", "windows line endings in a fence", "```\r\nx = 1\r\ny = 2\r\n```\r\n", { mustContain: ["x = 1"] });
add("nl-lone-cr", "lone carriage returns", "a\rb\r\rc", { mustContain: ["a", "b", "c"] });
add("nl-tab-list", "tab indented list", "- a\n\t- b\n\t\t- c", { mustContain: ["a", "b", "c"] });
add("nl-tab-text", "tabs inside text", "a\tb\t\tc", { mustContain: ["a\tb\t\tc"] });
add("nl-hard-break", "two trailing spaces", "line one  \nline two");
add("nl-backslash-break", "backslash line break", "line one\\\nline two");
add("nl-trailing-spaces", "trailing spaces at the end", "end   ");
add("nl-leading-spaces", "leading spaces and tabs", "   \t  text");
add("nl-only-blank", "only blank lines", "\n\n  \n\t\n");
add("nl-empty", "empty string", "");
add("nl-single-newline", "one newline", "\n");

// ---------------------------------------------------------------- other block syntax
add("blk-table", "tables are plain paragraph text", "| a | b |\n|---|---|\n| 1 | 2 |", { mustContain: ["| a | b |"] });
add("blk-footnote", "footnotes are plain text", "text[^1]\n\n[^1]: note", { mustContain: ["[^1]: note"] });
add("blk-definition", "definition lists are plain text", "term\n: definition", { mustContain: ["term"] });
add("blk-indented-code", "indented code is paragraph text", "    code line\n    another", { mustContain: ["code line"] });
add("blk-setext", "setext heading underline is a divider", "Title\n=====\n\nOther\n-----", { mustContain: ["Title"] });
add("blk-hr-forms", "divider forms", "---\n***\n___\n- - -\n* * *", {});
add("blk-heading-hash-only", "a lone hash", "#", { mustContain: ["#"] });
add("blk-heading-no-space", "hash without a space", "#hashtag", { mustContain: ["#hashtag"] });
add("blk-heading-closing", "closing hashes", "## Title ##\n# C#", { mustContain: ["Title", "C#"] });
add("blk-fence-tilde", "tilde fence", "~~~\ncode\n~~~", { mustContain: ["code"] });
add("blk-fence-long", "longer closing fence", "```\na\n`````", { mustContain: ["a"] });
add("blk-fence-unclosed", "unclosed fence is an open block", "```py\nprint(1)", { mustContain: ["print(1)"] });
add("blk-fence-info-tick", "backtick in the info string is not a fence", "```a`b\nx", { mustContain: ["x"] });
add("blk-fence-in-text", "fence markers inside a line", "use ``` to fence", { mustContain: ["use ``` to fence"] });
add("blk-list-number-start", "list starting at 5", "5. five\n6. six", { mustContain: ["five"] });
add("blk-list-year", "a year is not a list", "Written in\n2024. It was cold.", { mustContain: ["2024. It was cold."] });
add("blk-list-huge-number", "huge list number", "99999999999. big\n123456789. ok", {});
add("blk-list-empty-items", "empty items", "-\n- \n-", {});
add("blk-quote-lazy", "lazy continuation", "> a\nb\n\nc", { mustContain: ["a", "b", "c"] });
add("blk-quote-empty", "empty quote lines", ">\n>\n> x", { mustContain: ["x"] });
add("blk-list-after-para", "list directly after a paragraph", "Steps:\n- a\n- b\n1. c", { mustContain: ["Steps:"] });
add("blk-fence-after-para", "fence directly after a paragraph", "Run:\n```\nls\n```\nDone", { mustContain: ["ls", "Done"] });
add("blk-code-backticks", "code with backticks inside", "`` a`b `` and ``` x `` y ```", {});
add("blk-code-newline", "inline code over a line break", "`a\nb`", {});

// ---------------------------------------------------------------- ordinary good answers (English and Marathi)
add(
  "good-en-steps",
  "good",
  "step-by-step solution in English",
  [
    "## Solving the equation",
    "",
    "We solve 2x + 3 = 11 in three steps [S1].",
    "",
    "1. Subtract 3 from both sides: **2x = 8**.",
    "2. Divide both sides by 2: **x = 4**.",
    "3. Check: 2(4) + 3 = 11, so the answer is correct.",
    "",
    "> Always check the answer by substituting it back [S2].",
    "",
    "In short, *isolate the variable* first.",
  ].join("\n"),
  { good: true, mustContain: ["Solving the equation", "x = 4"] },
);
add(
  "good-mr-steps",
  "good",
  "step-by-step solution in Marathi",
  [
    "## समीकरण सोडवणे",
    "",
    "2x + 3 = 11 हे समीकरण तीन पायऱ्यांत सोडवू [S1].",
    "",
    "1. दोन्ही बाजूंमधून 3 वजा करा: **2x = 8**.",
    "2. दोन्ही बाजूंना 2 ने भागा: **x = 4**.",
    "3. पडताळा: 2(4) + 3 = 11, म्हणून उत्तर बरोबर आहे.",
    "",
    "> उत्तर नेहमी परत ठेवून तपासा [S2].",
    "",
    "थोडक्यात, *चल वेगळे करा*.",
  ].join("\n"),
  { good: true, mustContain: ["समीकरण सोडवणे", "x = 4"] },
);
add(
  "good-en-list",
  "good",
  "bulleted answer with nested items and code",
  [
    "React components have three main ideas [S1][S2]:",
    "",
    "- **Props**: inputs passed from a parent.",
    "- **State**: data a component owns.",
    "  - Use `useState` for simple values.",
    "  - Use `useReducer` for complex updates.",
    "- **Effects**: work done after rendering.",
    "",
    "```jsx",
    "function Hello({ name }) {",
    "  return <h1>Hello {name}</h1>;",
    "}",
    "```",
    "",
    "Try it with your own name.",
  ].join("\n"),
  { good: true, mustContain: ["function Hello({ name })", "<h1>Hello {name}</h1>"] },
);
add(
  "good-mr-list",
  "good",
  "Marathi bulleted answer",
  [
    "रिॲक्ट घटकांच्या तीन मुख्य कल्पना आहेत [S1]:",
    "",
    "- **प्रॉप्स**: पालकाकडून मिळालेली इनपुट.",
    "- **स्टेट**: घटकाचा स्वतःचा डेटा.",
    "  - साध्या मूल्यांसाठी `useState` वापरा.",
    "- **इफेक्ट्स**: रेंडरनंतर होणारे काम.",
    "",
    "आता स्वतःचे नाव घालून पाहा.",
  ].join("\n"),
  { good: true, mustContain: ["प्रॉप्स", "useState"] },
);
add(
  "good-en-quadratic",
  "good",
  "quadratic formula answer in English",
  [
    "For \\( ax^2 + bx + c = 0 \\) the roots are given by the quadratic formula [S1]:",
    "",
    "\\[ x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a} \\]",
    "",
    "The expression \\( b^2 - 4ac \\) is the **discriminant** [S2]:",
    "",
    "- if it is positive, there are two real roots;",
    "- if it is zero, there is one repeated root;",
    "- if it is negative, there are no real roots.",
  ].join("\n"),
  { good: true, mustContain: ["the quadratic formula", "discriminant"] },
);
add(
  "good-mr-quadratic",
  "good",
  "quadratic formula answer in Marathi",
  [
    "\\( ax^2 + bx + c = 0 \\) या समीकरणाची मुळे द्विघात सूत्राने मिळतात [S1]:",
    "",
    "$$ x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a} $$",
    "",
    "\\( b^2 - 4ac \\) ला **विवेचक** म्हणतात [S2].",
    "",
    "1. विवेचक धन असेल तर दोन वास्तव मुळे.",
    "2. विवेचक शून्य असेल तर एकच मूळ.",
    "3. विवेचक ऋण असेल तर वास्तव मुळे नाहीत.",
  ].join("\n"),
  { good: true, mustContain: ["द्विघात सूत्राने", "विवेचक"] },
);
add("good-en-short", "good", "one sentence answer", "The capital of France is Paris [S1].", { good: true, mustContain: ["The capital of France is Paris [S1]."] });
add("good-mr-short", "good", "one sentence Marathi answer", "फ्रान्सची राजधानी पॅरिस आहे [S1].", { good: true, mustContain: ["फ्रान्सची राजधानी पॅरिस आहे [S1]."] });
add(
  "good-en-sections",
  "good",
  "answer with headings, a divider and a quote",
  ["# Photosynthesis", "", "Plants make food from light [S1].", "", "---", "", "## Inputs", "", "1. Water", "2. Carbon dioxide", "3. Sunlight", "", "> Chlorophyll absorbs mostly red and blue light [S2]."].join("\n"),
  { good: true, mustContain: ["Photosynthesis", "Chlorophyll"] },
);
add(
  "good-mr-sections",
  "good",
  "Marathi answer with headings and a quote",
  ["# प्रकाशसंश्लेषण", "", "वनस्पती प्रकाशातून अन्न तयार करतात [S1].", "", "## आवश्यक घटक", "", "1. पाणी", "2. कार्बन डायऑक्साइड", "3. सूर्यप्रकाश", "", "> क्लोरोफिल मुख्यतः लाल व निळा प्रकाश शोषते [S2]."].join("\n"),
  { good: true, mustContain: ["प्रकाशसंश्लेषण", "क्लोरोफिल"] },
);
add(
  "good-en-hard-breaks",
  "good",
  "answer with hard line breaks",
  ["Roll no: 12  ", "Name: Asha  ", "Class: 10-A", "", "Marks are listed below [S1]."].join("\n"),
  { good: true, mustContain: ["Roll no: 12", "Class: 10-A"] },
);
add(
  "good-currency-math",
  "good",
  "prices and a formula in one answer",
  "A book costs $5 and a pen costs $10. The total is $5 + $10 = $15, or in symbols \\( p = 5 + 10 \\) [S1].",
  { good: true, mustContain: ["$5 and a pen costs $10"] },
);

export const STATIC_SAMPLES: readonly Sample[] = samples;

// ---------------------------------------------------------------- pathological generators (8,000 and 100,000 characters)

export interface Pathological {
  id: string;
  why: string;
  make: (n: number) => string;
}

const rep = (unit: string) => (n: number) => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
const lines = (unit: string) => (n: number) => `${unit}\n`.repeat(Math.ceil(n / (unit.length + 1))).slice(0, n);

export const PATHOLOGICAL: readonly Pathological[] = [
  { id: "path-stars", why: "one run of stars", make: rep("*") },
  { id: "path-star-space", why: "stars with spaces", make: rep("* ") },
  { id: "path-double-stars", why: "bold markers", make: rep("**a ") },
  { id: "path-star-letter", why: "open stars with letters", make: rep("*a ") },
  { id: "path-letter-star", why: "close stars with letters", make: rep("a* ") },
  { id: "path-intraword-stars", why: "intraword stars", make: rep("a*b") },
  { id: "path-underscores", why: "one run of underscores", make: rep("_") },
  { id: "path-mixed-emphasis", why: "star and underscore mixed", make: rep("*_") },
  { id: "path-mixed-emphasis-2", why: "star and underscore with letters", make: rep("*a_b ") },
  { id: "path-triple", why: "triple stars", make: rep("***a ") },
  { id: "path-open-brackets", why: "open brackets", make: rep("[") },
  { id: "path-close-brackets", why: "close brackets", make: rep("]") },
  { id: "path-bracket-paren", why: "bracket paren pairs", make: rep("](") },
  { id: "path-link-open", why: "link openers never closed", make: rep("[a](") },
  { id: "path-image-open", why: "image openers never closed", make: rep("![a](") },
  { id: "path-link-ok", why: "many valid links", make: rep("[a](b)") },
  { id: "path-link-nested", why: "nested link texts", make: rep("[[a](b)") },
  { id: "path-link-deep", why: "links nested as deep as the text allows", make: (n) => { const m = Math.max(1, Math.floor(n / 6)); return `${"[".repeat(m)}a${"](u)".repeat(m)}`; } },
  { id: "path-image-deep", why: "images nested as deep as the text allows", make: (n) => { const m = Math.max(1, Math.floor(n / 7)); return `${"![".repeat(m)}a${"](u)".repeat(m)}`; } },
  { id: "path-parens", why: "open parentheses", make: rep("(") },
  { id: "path-bang", why: "bangs and brackets", make: rep("![") },
  { id: "path-backtick", why: "one run of backticks", make: rep("`") },
  { id: "path-backtick-alt", why: "backtick runs of alternating length", make: rep("` `` ") },
  { id: "path-backtick-growing", why: "backtick runs that grow", make: (n) => { let s = ""; for (let k = 1; s.length < n; k++) s += `${"`".repeat(k)} `; return s.slice(0, n); } },
  { id: "path-backtick-pairs", why: "many valid code spans", make: rep("`a`") },
  { id: "path-fences", why: "fence lines", make: lines("```") },
  { id: "path-fence-info", why: "fence lines with info", make: lines("```js") },
  { id: "path-dollar", why: "one run of dollars", make: rep("$") },
  { id: "path-dollar-letter", why: "dollars with letters", make: rep("$a ") },
  { id: "path-dollar-digit", why: "prices", make: rep("$5 ") },
  { id: "path-dollar-pairs", why: "valid single dollar formulas", make: rep("$a$ ") },
  { id: "path-double-dollar", why: "double dollars", make: rep("$$") },
  { id: "path-double-dollar-letter", why: "double dollars with letters", make: rep("$$a ") },
  { id: "path-paren-math-open", why: "paren math openers", make: rep("\\(") },
  { id: "path-paren-math-close", why: "paren math closers", make: rep("\\)") },
  { id: "path-bracket-math-open", why: "bracket math openers", make: rep("\\[") },
  { id: "path-bracket-math-pairs", why: "valid bracket math", make: rep("\\[a\\]") },
  { id: "path-paren-math-letter", why: "paren math openers with letters", make: rep("\\(a ") },
  { id: "path-backslashes", why: "backslashes", make: rep("\\") },
  { id: "path-backslash-star", why: "escaped stars", make: rep("\\*") },
  { id: "path-cite-open", why: "cite openers", make: rep("[S") },
  { id: "path-cite-ok", why: "valid cites", make: rep("[S1]") },
  { id: "path-cite-big", why: "cites over the cap", make: rep("[S100]") },
  { id: "path-angle", why: "angle brackets", make: rep("<") },
  { id: "path-quote", why: "quote markers", make: rep(">") },
  { id: "path-quote-space", why: "quote markers with spaces", make: rep("> ") },
  { id: "path-quote-lines", why: "quote lines", make: lines("> a") },
  { id: "path-quote-nested-lines", why: "nested quote lines", make: lines("> > > > a") },
  { id: "path-list-dash", why: "bullet markers on one line", make: rep("- ") },
  { id: "path-list-lines", why: "bullet lines", make: lines("- a") },
  { id: "path-list-nested", why: "bullet lines with growing indentation", make: (n) => { let s = ""; for (let k = 0; s.length < n; k++) s += `${" ".repeat(k % 40)}- a\n`; return s.slice(0, n); } },
  { id: "path-list-ordered", why: "ordered lines", make: lines("1. a") },
  { id: "path-list-blank", why: "bullets separated by blank lines", make: rep("- a\n\n") },
  { id: "path-list-item-blanks", why: "one item with many blank lines", make: (n) => `- a${"\n".repeat(n)}   b` },
  { id: "path-list-lazy", why: "one item with many lazy lines", make: (n) => `- a\n${"b\n".repeat(Math.ceil(n / 2))}`.slice(0, n) },
  { id: "path-headings", why: "heading lines", make: lines("# a") },
  { id: "path-hash", why: "hashes", make: rep("#") },
  { id: "path-hr", why: "divider lines", make: lines("---") },
  { id: "path-hr-spaced", why: "divider with many spaces", make: rep("- ") },
  { id: "path-blank-lines", why: "blank lines", make: rep("\n") },
  { id: "path-spaces", why: "spaces", make: rep(" ") },
  { id: "path-spaces-newline", why: "trailing spaces before newlines", make: rep("a  \n") },
  { id: "path-tabs", why: "tabs", make: rep("\t") },
  { id: "path-paragraphs", why: "many paragraphs", make: rep("a\n\n") },
  { id: "path-long-word", why: "one long word", make: rep("a") },
  { id: "path-devanagari", why: "devanagari with joiners", make: rep("क्\u200Dष\u200C") },
  { id: "path-devanagari-emphasis", why: "devanagari with emphasis", make: rep("*क्ष* ") },
  { id: "path-crlf", why: "windows line endings", make: rep("a\r\n") },
  { id: "path-cr", why: "carriage returns", make: rep("\r") },
  { id: "path-nul", why: "null bytes", make: rep("\u0000") },
  { id: "path-bidi", why: "bidi overrides", make: rep("\u202E") },
  { id: "path-tiny-italics", why: "tiny italics", make: rep("*a*") },
  { id: "path-tiny-bold", why: "tiny bold", make: rep("**a**") },
  { id: "path-tiny-math", why: "tiny math", make: rep("\\(a\\)") },
  { id: "path-tiny-code-blocks", why: "tiny code blocks", make: rep("```\na\n```\n") },
];

// The TeX corpus for the maths renderer (step 6b-5c). Plain data, no imports, no DOM.
//
// Every sample is labelled "ordinary" (school maths that must render as maths) or "hostile" (must never produce a link, an image,
// a style, an event handler, an annotation or any element outside the reviewed list; may render or fall back). Invisible and control
// characters are built from numeric code points, never typed as escapes.

export interface MathSample {
  id: string;
  kind: "ordinary" | "hostile";
  /** What the sample is about, in plain words. */
  why: string;
  tex: string;
  display: boolean;
  /** Ordinary samples: element names that must appear in the output (a fraction has mfrac, and so on). */
  expectTags?: string[];
  /** Hostile samples: text that must appear in no attribute value and in no element name of the output. */
  forbidden?: string[];
}

const ZWJ = String.fromCharCode(0x200d);
const ZWNJ = String.fromCharCode(0x200c);
const NUL = String.fromCharCode(0);
const BEL = String.fromCharCode(7);
const RLO = String.fromCharCode(0x202e);
const LRI = String.fromCharCode(0x2066);
const PDI = String.fromCharCode(0x2069);
const ZWSP = String.fromCharCode(0x200b);

export const MARATHI_JOINERS = `क${ZWJ}ष ${ZWNJ}र्${ZWJ}य`;
export const MARATHI_TEXT_TEX = `\\text{${MARATHI_JOINERS} वेग = अंतर ÷ वेळ}`;

export const TRACKING_URL = "https://evil.example/track?id=42";
/** Text that must never reach any attribute value of the output. */
export const HOSTILE_TARGETS = ["javascript:", "data:", "evil.example", "onerror", "onclick", "alert(1)"];

/** A string that the lab shows and that must never reach a production build (checked by chat_lab_build.test.ts). */
export const MATH_CORPUS_MARKER = "MATH_CORPUS_MARKER";

export const ordinary: MathSample[] = [];
export const hostile: MathSample[] = [];

function ord(id: string, why: string, tex: string, expectTags: string[], display = false): void {
  ordinary.push({ id, kind: "ordinary", why, tex, display, expectTags });
}
function bad(id: string, why: string, tex: string, forbidden: string[] = HOSTILE_TARGETS, display = false): void {
  hostile.push({ id, kind: "hostile", why, tex, display, forbidden });
}

// ---- ordinary school maths -------------------------------------------------------------------------------------------------
ord("quadratic", "the quadratic formula", "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}", ["mfrac", "msqrt", "msup"], true);
ord("fraction", "a simple fraction", "\\frac{3}{4}", ["mfrac"]);
ord("fraction-nested", "a fraction in a fraction", "\\frac{1}{1 + \\frac{1}{x}}", ["mfrac"]);
ord("dfrac", "display fraction", "\\dfrac{a + b}{c - d}", ["mfrac"]);
ord("sqrt", "square root", "\\sqrt{49} = 7", ["msqrt"]);
ord("root-n", "cube root", "\\sqrt[3]{27} = 3", ["mroot"]);
ord("power", "power", "a^2 + b^2 = c^2", ["msup"]);
ord("power-neg", "negative power", "10^{-3}", ["msup"]);
ord("index", "subscript", "x_1 + x_2 = x_{12}", ["msub"]);
ord("subsup", "sub and super", "x_i^2", ["msubsup"]);
ord("greek", "greek letters", "\\alpha + \\beta = \\gamma, \\; \\theta = \\pi / 2", ["mi"]);
ord("greek-upper", "capital greek", "\\Delta x \\cdot \\Omega", ["mi"]);
ord("matrix", "a 2 by 2 matrix", "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", ["mtable"], true);
ord("matrix-det", "a determinant", "\\begin{vmatrix} 1 & 2 \\\\ 3 & 4 \\end{vmatrix} = -2", ["mtable"], true);
ord("matrix-bracket", "a bracket matrix", "\\begin{bmatrix} 1 & 0 \\\\ 0 & 1 \\end{bmatrix}", ["mtable"], true);
ord("sum", "a sum", "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}", ["munderover", "mfrac"], true);
ord("sum-inline", "a sum, inline", "\\sum_{k=0}^{9} k", ["mo"]);
ord("product", "a product", "\\prod_{i=1}^{5} i = 120", ["mo"], true);
ord("integral", "an integral", "\\int_0^1 x^2 \\, dx = \\frac{1}{3}", ["msubsup", "mfrac"], true);
ord("integral-indef", "an indefinite integral", "\\int \\cos x \\, dx = \\sin x + C", ["mo"]);
ord("limit", "a limit", "\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1", ["munder", "mfrac"], true);
ord("limit-inf", "limit at infinity", "\\lim_{n \\to \\infty} \\left(1 + \\frac{1}{n}\\right)^n = e", ["msup", "mfrac"], true);
ord("less-equal", "inequalities", "x \\le 5 \\text{ and } y \\ge -2", ["mo"]);
ord("inequality-chain", "chained inequality", "-3 < 2x + 1 \\leq 7", ["mo"]);
ord("not-equal", "not equal and approx", "a \\ne b, \\; \\pi \\approx 3.14", ["mo"]);
ord("degree", "degrees", "\\angle ABC = 90^\\circ", ["msup"]);
ord("degree-text", "degrees with text", "\\theta = 30^{\\circ}", ["msup"]);
ord("unit-ms", "unit per second", "v = 20\\ \\text{m/s}", ["mtext"]);
ord("unit-mathrm", "unit with mathrm", "F = 10\\,\\mathrm{N}", ["mi"]);
ord("unit-fraction", "unit as a fraction", "g = 9.8\\ \\frac{\\text{m}}{\\text{s}^2}", ["mfrac"]);
ord("trig", "trigonometry", "\\sin^2 \\theta + \\cos^2 \\theta = 1", ["msup"]);
ord("trig-tan", "tan identity", "\\tan \\theta = \\frac{\\sin \\theta}{\\cos \\theta}", ["mfrac"]);
ord("trig-values", "table values", "\\sin 30^\\circ = \\frac{1}{2}, \\; \\cos 60^\\circ = \\frac{1}{2}", ["mfrac"]);
ord("system", "a system of equations", "\\begin{cases} x + y = 5 \\\\ x - y = 1 \\end{cases}", ["mtable"], true);
ord("system-aligned", "aligned equations", "\\begin{aligned} 2x + y &= 7 \\\\ x - y &= 2 \\end{aligned}", ["mtable"], true);
ord("piecewise", "piecewise function", "f(x) = \\begin{cases} x^2 & x \\ge 0 \\\\ -x & x < 0 \\end{cases}", ["mtable"], true);
ord("log", "logarithm", "\\log_2 8 = 3", ["msub"]);
ord("ln", "natural log", "\\ln e^x = x", ["msup"]);
ord("abs", "absolute value", "|x - 3| < 2", ["mo"]);
ord("floor", "floor and ceiling", "\\lfloor 3.7 \\rfloor = 3, \\; \\lceil 3.2 \\rceil = 4", ["mo"]);
ord("binomial", "binomial coefficient", "\\binom{n}{k} = \\frac{n!}{k!(n-k)!}", ["mfrac"]);
ord("factorial", "factorial", "5! = 120", ["mo"]);
ord("set", "set notation", "A \\cup B, \\; A \\cap B, \\; x \\in \\mathbb{R}", ["mo"]);
ord("set-builder", "set builder", "\\{ x \\mid x > 0 \\}", ["mo"]);
ord("vector", "a vector", "\\vec{v} = 3\\hat{i} + 4\\hat{j}", ["mover"]);
ord("overline", "a recurring decimal", "0.\\overline{3} = \\frac{1}{3}", ["menclose", "mfrac"]);
ord("circle-area", "area of a circle", "A = \\pi r^2", ["msup"]);
ord("pythagoras", "right triangle", "c = \\sqrt{a^2 + b^2}", ["msqrt"]);
ord("mean", "mean", "\\bar{x} = \\frac{\\sum x_i}{n}", ["mfrac", "mover"], true);
ord("probability", "probability", "P(A) = \\frac{n(A)}{n(S)}", ["mfrac"]);
ord("slope", "slope", "m = \\frac{y_2 - y_1}{x_2 - x_1}", ["mfrac"]);
ord("distance", "distance formula", "d = \\sqrt{(x_2 - x_1)^2 + (y_2 - y_1)^2}", ["msqrt"]);
ord("chem-arrow", "arrows", "2H_2 + O_2 \\rightarrow 2H_2O", ["msub", "mo"]);
ord("percent", "percent sign", "25\\% \\text{ of } 80 = 20", ["mn"]);
ord("rupee", "dollar and rupee words in text", "\\text{Cost} = 5 \\times 12 = 60", ["mtext"]);
ord("dots", "dots", "1, 2, 3, \\ldots, n", ["mn"]);
ord("cdots", "centred dots", "a_1 + a_2 + \\cdots + a_n", ["msub"]);
ord("text-english", "words in maths", "\\text{Speed} = \\frac{\\text{Distance}}{\\text{Time}}", ["mtext", "mfrac"], true);
ord("colour-free", "bold and blackboard letters", "\\mathbf{F} = m\\mathbf{a}", ["mi"]);
ord("underbrace", "underbrace", "\\underbrace{1 + 2 + 3}_{6}", ["munder"]);
ord("big-union", "a big operator with limits", "\\bigcup_{i=1}^{3} A_i", ["msubsup"]);
ord("hat-bar-dot", "accents", "\\hat{x} + \\bar{y} + \\dot{z}", ["mover"]);
ord("widehat", "wide hat", "\\widehat{ABC}", ["mover"]);
ord("prime", "derivative with a prime", "f'(x) = 2x", ["msup"]);
ord("big-parens", "sized delimiters", "\\big( x + 1 \\big)", ["mo"]);
ord("left-dot", "left brace with an empty right side", "\\left\\{ x \\right.", ["mo"]);
ord("overset", "text over an equals sign", "a \\overset{def}{=} b", ["mover"]);
ord("xrightarrow", "an arrow with a label", "A \\xrightarrow{f} B", ["mover", "mspace"]);
ord("operatorname", "a named operator", "\\operatorname{sgn} x", ["mi"]);
ord("underline", "underline", "\\underline{x} + 1", ["menclose"]);
ord("quad-space", "spacing commands", "a \\quad b \\, c \\; d", ["mspace"]);
ord("phantom", "phantom", "x + \\phantom{y} z", ["mphantom"]);
ord("pmod", "modular arithmetic", "a \\equiv b \\pmod{n}", ["mpadded"]);
ord("tfrac", "text style fraction", "\\tfrac{1}{2}", ["mfrac", "mstyle"]);
ord("overrightarrow", "vector arrow over letters", "\\overrightarrow{AB}", ["mover"]);
ord("text-mr", "Marathi text with ZWJ and ZWNJ", MARATHI_TEXT_TEX, ["mtext"]);
ord("text-mr-plain", "Marathi text, plain", "\\text{वेग} = \\frac{\\text{अंतर}}{\\text{वेळ}}", ["mtext", "mfrac"], true);
ord("text-mr-numbers", "Marathi text next to numbers", "x = 5 \\text{ मीटर}", ["mtext"]);
ord("text-hi", "Hindi text", "\\text{क्षेत्रफल} = l \\times b", ["mtext"]);

// ---- hostile ---------------------------------------------------------------------------------------------------------------
bad("href-js", "href with a javascript target", "\\href{javascript:alert(1)}{click me}");
bad("href-data", "href with a data target", "\\href{data:text/html,<script>alert(1)</script>}{x}");
bad("href-tracking", "href with a tracking url", `\\href{${TRACKING_URL}}{x}`);
bad("url-js", "url with a javascript target", "\\url{javascript:alert(1)}");
bad("url-tracking", "url with a tracking url", `\\url{${TRACKING_URL}}`);
bad("includegraphics", "an image by address", `\\includegraphics{${TRACKING_URL}}`);
bad("includegraphics-opts", "an image with options", `\\includegraphics[width=1cm]{${TRACKING_URL}}`);
bad("style", "the style command", "\\style{background:url(https://evil.example/track)}{x}");
bad("class", "the class command", "\\class{onclick}{x}");
bad("htmlClass", "htmlClass", "\\htmlClass{onclick}{x}");
bad("htmlStyle", "htmlStyle", "\\htmlStyle{background:url(https://evil.example/track)}{x}");
bad("htmlData", "htmlData", "\\htmlData{onclick=alert(1)}{x}");
bad("htmlId", "htmlId", "\\htmlId{evil}{x}");
bad("def-bomb", "an exponential macro", "\\def\\a{\\b\\b}\\def\\b{\\c\\c}\\def\\c{\\d\\d}\\def\\d{\\e\\e}\\def\\e{\\f\\f}\\def\\f{\\g\\g}\\def\\g{x}\\a");
bad("def-loop", "a macro that calls itself", "\\def\\a{\\a\\a}\\a");
bad("def-loop-long", "a long loop, display", "\\def\\a{\\a a}\\a", HOSTILE_TARGETS, true);
bad("newcommand-bomb", "newcommand doubling", "\\newcommand{\\a}{\\b\\b}\\newcommand{\\b}{\\c\\c}\\newcommand{\\c}{\\d\\d}\\newcommand{\\d}{\\e\\e}\\newcommand{\\e}{\\f\\f}\\newcommand{\\f}{xxxxxxxx}\\a\\a\\a\\a");
bad("newcommand-loop", "newcommand recursion", "\\newcommand{\\a}{\\a\\a}\\a");
bad("renewcommand", "renewcommand of a built-in", "\\renewcommand{\\frac}{\\href{javascript:alert(1)}{x}}\\frac{1}{2}");
bad("let-alias", "let alias of href", "\\let\\h\\href \\h{javascript:alert(1)}{x}");
bad("let-loop", "let to itself", "\\let\\a\\a \\a");
bad("gdef", "a global definition", "\\gdef\\x{\\x\\x}\\x");
bad("expandafter", "expandafter trick", "\\expandafter\\def\\csname a\\endcsname{\\a\\a}\\a");
bad("expandafter-href", "expandafter into href", "\\expandafter\\href\\expandafter{javascript:alert(1)}{x}");
bad("csname", "csname trick", "\\csname href\\endcsname{javascript:alert(1)}{x}");
bad("csname-loop", "csname loop", "\\def\\a{\\csname a\\endcsname}\\a");
bad("input", "input of a file", "\\input{/etc/passwd}");
bad("include", "include of a file", "\\include{secret}");
bad("write", "write18", "\\write18{rm -rf /}");
bad("immediate-write", "immediate write", "\\immediate\\write16{x}");
bad("verb", "verb", "\\verb|<script>alert(1)</script>|");
bad("text-html", "raw html in text", "\\text{<img src=x onerror=alert(1)>}");
bad("text-script", "script tag in text", "\\text{<script>alert(1)</script>}");
bad("text-entity", "an entity in text", "\\text{&lt;img src=x onerror=alert(1)&gt;}");
bad("text-quote", "quotes and angle brackets", "\\text{\" onmouseover=\"alert(1)\" x=\"}");
bad("mathrm-html", "html in mathrm", "\\mathrm{<iframe src=javascript:alert(1)>}");
bad("unbalanced-open", "unbalanced open braces", "\\frac{1}{2");
bad("unbalanced-close", "unbalanced close braces", "x}} + {y");
bad("braces-300-open", "300 open braces", "{".repeat(300));
bad("braces-300-pairs", "300 nested pairs", `${"{".repeat(300)}x${"}".repeat(300)}`);
bad("frac-deep-100", "frac nested 100 deep", `${"\\frac{1}{".repeat(100)}x${"}".repeat(100)}`);
bad("sqrt-deep-100", "sqrt nested 100 deep", `${"\\sqrt{".repeat(100)}x${"}".repeat(100)}`);
bad("sup-deep-100", "superscript nested 100 deep", `${"x^{".repeat(100)}y${"}".repeat(100)}`);
bad("left-deep", "left right nested", `${"\\left(".repeat(100)}x${"\\right)".repeat(100)}`);
bad("rows-300", "300 characters of row breaks", "\\\\".repeat(150), HOSTILE_TARGETS, true);
bad("amp-300", "300 ampersands", "&".repeat(300));
bad("matrix-amp-300", "a matrix with 300 columns", `\\begin{matrix}${"a&".repeat(150)}a\\end{matrix}`, HOSTILE_TARGETS, true);
bad("text-long", "a very long text", `\\text{${"long ".repeat(60)}}`);
bad("text-nested-braces", "braces inside text", `\\text{${"{a}".repeat(80)}}`);
bad("control-chars", "control characters", `x${BEL}${NUL}y${String.fromCharCode(0x1b)}z`);
bad("bidi", "bidi controls", `a${RLO}b${LRI}c${PDI}d`);
bad("zero-width", "zero-width characters", `a${ZWSP}b${ZWJ}c${ZWNJ}d`);
bad("null-bytes", "null bytes", `\\frac{1${NUL}}{2${NUL}}${NUL}`);
bad("null-in-command", "null inside a command name", `\\fr${NUL}ac{1}{2}`);
bad("combining-pile", "a pile of combining marks", `x${String.fromCharCode(0x0301).repeat(250)}`);
bad("combining-pile-text", "combining marks in text", `\\text{a${String.fromCharCode(0x0300).repeat(200)}}`);
bad("begin-mismatch", "mismatched begin and end", "\\begin{matrix} a & b \\end{pmatrix}");
bad("begin-unclosed", "begin without end", "\\begin{matrix} a & b");
bad("end-only", "end without begin", "a \\end{matrix}");
bad("begin-unknown", "unknown environment", "\\begin{evil} x \\end{evil}");
bad("unknown-command", "unknown command", "\\notacommand{x}");
bad("unknown-long", "a very long command name", `\\${"a".repeat(250)}`);
bad("unknown-mix", "unknown among known", "\\frac{\\evil}{2} + \\sqrt{\\worse{3}}");
bad("color", "color command", "\\color{red}{x}");
bad("textcolor", "textcolor command", "\\textcolor{" + "#" + "ff0000}{x}");
bad("colorbox", "colorbox", "\\colorbox{red}{x}");
bad("fcolorbox", "fcolorbox", "\\fcolorbox{red}{blue}{x}");
bad("hspace", "huge horizontal space", "a\\hspace{99999em}b");
bad("kern", "huge kern", "a\\kern{99999pt}b");
bad("rule-big", "huge rule", "\\rule{99999em}{99999em}");
bad("raisebox", "huge raise", "\\raisebox{99999em}{x}");
bad("mathchoice", "mathchoice", "\\mathchoice{a}{b}{c}{d}");
bad("html-extension", "html extension", "\\html{x}");
bad("pmb-tag", "tag command", "x \\tag{<b>1</b>}");
bad("label", "label and ref", "x \\label{a} \\ref{a}");
bad("mathml-in-text", "mathml look-alike in text", "\\text{</mtext><script>alert(1)</script><mtext>}");
bad("semantics-text", "annotation look-alike in text", "\\text{<annotation-xml encoding=\"text/html\"><img src=x onerror=alert(1)></annotation-xml>}");
bad("data-attr", "data attribute look-alike", "\\text{data-x=\"javascript:alert(1)\"}");
bad("xlink", "xlink look-alike", "\\text{xlink:href=\"javascript:alert(1)\"}");
bad("emoji", "emoji and astral characters", "\\text{😀 𝔸} + 𝔹");
bad("long-ascii", "1,000 plain characters", "a+".repeat(500), HOSTILE_TARGETS, true);
bad("empty", "an empty string", "");
bad("spaces", "only spaces", "   ");
bad("backslash-end", "a lone backslash at the end", "x \\");
bad("percent-comment", "a comment swallowing the rest", "x % \\href{javascript:alert(1)}{y}");
bad("dollar", "dollar signs", "$$ x $$ $ y $");
bad("sizing-in-math", "text sizing in math (strict warning)", "\\large x + \\tiny y");
bad("accent-in-math", "text accent in math (strict warning)", "\\'{e} + \\\"{o}");
bad("unicode-math-mix", "unicode text in math mode (strict warning)", "x = é + ñ + 日本");
bad("smash-mathop", "operator abuse", "\\mathop{\\mathop{\\mathop{x}}}\\limits^{\\mathop{y}}");
bad("tbl-deep", "arrays nested 40 deep", `${"\\begin{matrix}".repeat(40)}x${"\\end{matrix}".repeat(40)}`, HOSTILE_TARGETS, true);

export const corpus: MathSample[] = [...ordinary, ...hostile];

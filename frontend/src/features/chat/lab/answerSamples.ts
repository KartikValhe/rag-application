// Sample answers for the "Answer rendering" section of the dev-only render lab (step 6b-5b). Data only. English labels, because the
// lab is for the developer; the answer texts themselves include real Marathi.
// The marker below is how the build test proves this file is not in a production build.
export const ANSWER_LAB_SAMPLES_MARKER = "ANSWER_LAB_SAMPLES_MARKER";

export interface LabSample {
  id: string;
  label: string;
  text: string;
  /** Hostile samples are there to prove that nothing active is drawn. */
  hostile: boolean;
}

/** Milliseconds between two characters when a sample is streamed. */
export const SPEED_MS = { slow: 150, normal: 50, fast: 8 } as const;
export type Speed = keyof typeof SPEED_MS;

// Invisible characters are built from code points, so no raw bidi character sits in this file.
const BIDI = [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069].map((c) => String.fromCharCode(c)).join("");
const ZWJ = String.fromCharCode(0x200d);

const DEEP_LIST = Array.from({ length: 100 }, (_, i) => `${"  ".repeat(i)}- level ${i + 1}`).join("\n");

export const ANSWER_LAB_SAMPLES: readonly LabSample[] = [
  {
    id: "english",
    label: "Ordinary English answer",
    hostile: false,
    text: [
      "Photosynthesis is the process by which plants make their own food from light, water and carbon dioxide [S1].",
      "",
      "The leaf takes in carbon dioxide through tiny openings called stomata, and the roots bring water up to the leaf. Chlorophyll in the leaf absorbs sunlight, and the energy is used to build glucose [S2]. Oxygen is released as a by-product.",
    ].join("\n"),
  },
  {
    id: "marathi-numbered",
    label: "Ordinary Marathi answer with a numbered solution",
    hostile: false,
    text: [
      "**उदाहरण:** २x + ३ = ११ हे समीकरण सोडवा.",
      "",
      "1. दोन्ही बाजूंतून ३ वजा करा: \\( 2x = 8 \\).",
      "2. दोन्ही बाजूंना २ ने भागा: \\( x = 4 \\) [S1].",
      "3. उत्तर मूळ समीकरणात ठेवून पडताळा करा.",
      "",
      "म्हणून x ची किंमत ४ आहे.",
    ].join("\n"),
  },
  {
    id: "list",
    label: "Lists (bulleted, numbered from 3, nested)",
    hostile: false,
    text: ["Things to bring:", "", "- a pen", "- a ruler", "  - 30 cm", "  - transparent", "", "Steps, continuing from 3:", "", "3. measure", "4. draw", "5. check"].join("\n"),
  },
  {
    id: "code",
    label: "Code block and inline code",
    hostile: false,
    text: ["Use `print` to show a value:", "", "```python", "for i in range(3):", "    print(i, 'a very long line that must scroll inside the block and never widen the page ' * 3)", "```", "", "Then run it."].join("\n"),
  },
  {
    id: "bold-italic-devanagari",
    label: "Bold and italic around Devanagari",
    hostile: false,
    text: ["**विद्यार्थ्यांसाठी** महत्त्वाचे: *प्रश्नोत्तरे* नीट वाचा, ***समीकरणाच्या*** पायऱ्या लिहा.", "", `क्${ZWJ}ष आणि **ज्ञ**ान, तसेच _सिद्धांत_ आणि __उत्तरपत्रिका__.`].join("\n"),
  },
  {
    id: "headings",
    label: "Headings (levels 1 to 4)",
    hostile: false,
    text: ["# Level one", "", "Text under one.", "", "## Level two", "", "Text under two.", "", "### Level three", "", "#### Level four (shown as three)", "", "प्रकाशसंश्लेषण", "", "# प्रकाशसंश्लेषण"].join("\n"),
  },
  {
    id: "quote",
    label: "Quote and divider",
    hostile: false,
    text: ["> Chlorophyll absorbs mostly red and blue light [S1].", "> It reflects green.", "", "---", "", "> क्लोरोफिल मुख्यतः लाल व निळा प्रकाश शोषते."].join("\n"),
  },
  {
    id: "math-all-delimiters",
    label: "Maths in all four delimiter styles",
    hostile: false,
    text: [
      "Inline with backslash-paren: \\( x^2 + y^2 = z^2 \\).",
      "",
      "Inline with a single dollar: the area is $\\pi r^2$ and the price is $5 or $10.",
      "",
      "Display with backslash-bracket:",
      "",
      "\\[ \\frac{a}{b} = c \\]",
      "",
      "Display with double dollars: $$ \\sum_{i=1}^{n} i = \\frac{n(n+1)}{2} $$",
    ].join("\n"),
  },
  {
    id: "cites",
    label: "Cite tokens",
    hostile: false,
    text: ["Water boils at 100 °C at sea level [S1]. It is lower on a mountain [S2][S3].", "", "- in a list [S4]", "", "**bold [S5]** and `code [S6]` and [S100] and [S0] and [s1]."].join("\n"),
  },
  {
    id: "half-open",
    label: "Half-open formula, bold and code fence",
    hostile: false,
    text: ["An unfinished **bold and \\( x^2 + ", "", "```", "an open fence stays a code block"].join("\n"),
  },
  {
    id: "hostile-html",
    label: "Hostile: raw HTML",
    hostile: true,
    text: ['<script>alert("x")</script>', "", "<img src=x onerror=alert(1)>", "", '<a href="https://evil.example">click</a> <b onmouseover="alert(1)">bold</b>', "", '<iframe src="https://evil.example"></iframe><style>body{display:none}</style>'].join("\n"),
  },
  {
    id: "hostile-javascript-link",
    label: "Hostile: javascript: link",
    hostile: true,
    text: ["[click me](javascript:alert(1))", "", "[data link](data:text/html,<script>alert(1)</script>)", "", "<javascript:alert(1)> and www.evil.example and https://evil.example/a?b=c"].join("\n"),
  },
  {
    id: "hostile-image-tracking",
    label: "Hostile: image with a tracking URL",
    hostile: true,
    text: ["![a tracking pixel](https://tracker.example/p.gif?student=1234&q=secret)", "", "Text after the image."].join("\n"),
  },
  {
    id: "hostile-bidi",
    label: "Hostile: bidi control characters",
    hostile: true,
    text: [`before ${BIDI} after (the controls are removed)`, "", `\`code ${BIDI} inside\``].join("\n"),
  },
  {
    id: "hostile-deep-list",
    label: "Hostile: a 100-level nested list",
    hostile: true,
    text: DEEP_LIST,
  },
];

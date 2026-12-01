// Sample answers with citations for the dev-only Sources lab (step 6b-8). Made-up data: no real document, no backend.
// Special characters are built from code points, never typed.
import type { Citation } from "../api/chatSchemas.ts";

export interface SourceSample {
  id: string;
  why: string;
  /** The answer text, with [S{n}] tokens. */
  text: string;
  /** The turn language that goes to AnswerView (null: none). */
  language: string | null;
  citations: Citation[];
  /** Start with no citations, and let the lab button deliver them (the streaming case). */
  streaming?: boolean;
}

// The marker below is how the build test proves these samples are not in a production build.
export const SOURCES_LAB_SAMPLES_MARKER = "SOURCES_LAB_SAMPLES_MARKER";

const ch = (code: number): string => String.fromCharCode(code);

function make(n: number, over: Record<string, unknown> = {}): Citation {
  return {
    label: `S${n}`,
    document_title: `Science notes, chapter ${n}`,
    location_kind: "page",
    page_start: n * 2,
    page_end: n * 2,
    heading_path: `Chapter ${n} > Key ideas`,
    snippet: `Passage ${n}: a force is a push or a pull. It can change the speed or the direction of a moving body, or the shape of a body at rest.`,
    ...over,
  } as Citation;
}

const eight = Array.from({ length: 8 }, (_, i) => make(i + 1, i % 3 === 1 ? { location_kind: "section", page_start: null, page_end: null } : i % 3 === 2 ? { location_kind: "slide", page_end: (i + 1) * 2 + 2 } : {}));
const twelve = Array.from({ length: 12 }, (_, i) => make(i + 1));

const HOSTILE_TITLE = `<img src=x onerror="alert(1)"> **bold** [t](javascript:alert(1)) ${ch(0x202e)}reversed${ch(0)}`;
const HOSTILE_SNIPPET = [
  "<script>alert(1)</script>",
  '<a href="https://evil.example/x">click me</a>',
  "[link](javascript:alert(2))",
  "![pixel](https://evil.example/p.png)",
  "$$\\frac{1}{2}$$ and \\(x^2\\)",
  "**bold** _em_ `code` # heading",
  "[S1] [S2] [S3]",
  `control${ch(1)}${ch(7)}${ch(0x1b)}${ch(0x7f)}characters`,
].join(" ");

export const SOURCE_SAMPLES: SourceSample[] = [
  {
    id: "one-source",
    why: "one source, one chip",
    text: "A force is a push or a pull [S1].",
    language: "en",
    citations: [make(1)],
  },
  {
    id: "three-sources",
    why: "three sources, a page, a slide range and a section",
    text: "A force can change speed [S1], direction [S2] or shape [S3]. A token with no source stays text [S4].",
    language: "en",
    citations: [make(1), make(2, { location_kind: "slide", page_start: 4, page_end: 6 }), make(3, { location_kind: "section", page_start: null, page_end: null, heading_path: "Forces > Effects of a force > Change of shape" })],
  },
  {
    id: "eight-sources",
    why: "eight sources: the panel gets long, the highlight must still be found",
    text: Array.from({ length: 8 }, (_, i) => `Point ${i + 1} [S${i + 1}].`).join(" "),
    language: "en",
    citations: eight,
  },
  {
    id: "twelve-sources",
    why: "twelve citations: only the first ten are shown, [S11] and [S12] stay plain text",
    text: Array.from({ length: 12 }, (_, i) => `[S${i + 1}]`).join(" "),
    language: "en",
    citations: twelve,
  },
  {
    id: "fallback",
    why: "a retrieval-only answer: the three tokens become chips like any other",
    text: "I may not be able to answer this, but these passages from your class material might help. [S1] [S2] [S3]",
    language: "en",
    citations: [make(1), make(2), make(3)],
  },
  {
    id: "streaming",
    why: "press the button: tokens are text first, chips appear when the citations event lands (the text must not change)",
    text: "A force is a push or a pull [S1] and it is measured in newtons [S2].",
    language: "en",
    citations: [make(1), make(2)],
    streaming: true,
  },
  {
    id: "long-title",
    why: "a very long title with no spaces and a very long heading path: they must wrap or be cut, never widen the page",
    text: "Long names [S1] [S2].",
    language: "en",
    citations: [
      make(1, { document_title: "A".repeat(260) }),
      make(2, { location_kind: "section", page_start: null, page_end: null, heading_path: Array.from({ length: 30 }, (_, i) => `Heading${"x".repeat(12)}${i}`).join(" > "), snippet: "Z".repeat(600) }),
    ],
  },
  {
    id: "devanagari",
    why: "a Marathi answer with a Marathi title and snippet (no lang attribute on the source: the contract gives no language per source)",
    text: "बल म्हणजे ढकलणे किंवा ओढणे [S1]. बलामुळे वेग बदलतो [S2].",
    language: "mr",
    citations: [
      make(1, { document_title: "विज्ञान: बल आणि गती", location_kind: "section", page_start: null, page_end: null, heading_path: "प्रकरण ४ > बलाचे परिणाम", snippet: "बल म्हणजे वस्तूला ढकलण्याची किंवा ओढण्याची क्रिया. बलामुळे विश्रांतीतील वस्तू गतिमान होऊ शकते आणि गतिमान वस्तूचा वेग किंवा दिशा बदलू शकते." }),
      make(2, { document_title: "विद्यार्थ्यांसाठी प्रश्नोत्तरे", snippet: "समीकरणाच्या दोन्ही बाजूंना समान संख्येने गुणले तर उत्तर बदलत नाही.", page_start: 12, page_end: 14 }),
    ],
  },
  {
    id: "hostile",
    why: "hostile title, heading and snippet: HTML, a javascript: link, a markdown image, TeX, control characters. All must show as plain text",
    text: "Hostile document [S1] and [S2].",
    language: "en",
    citations: [
      make(1, { document_title: HOSTILE_TITLE, snippet: HOSTILE_SNIPPET, location_kind: "section", page_start: null, page_end: null, heading_path: "<b onclick=1 > [h](javascript:alert(3)) > $x$" }),
      make(2, { document_title: "Second, ordinary", snippet: "The snippet of the first source says [S2] on purpose; it must not become a chip." }),
    ],
  },
  {
    id: "missing-fields",
    why: "missing and odd fields: no title, no snippet, an unknown kind, a missing page, a duplicate label (the first is shown), a bad label",
    text: "[S1] [S2] [S3] [S4] [S5] [S6]",
    language: "en",
    citations: [
      make(1, { document_title: "", snippet: "Only a snippet." }),
      make(2, { snippet: "", location_kind: "page", page_start: null, page_end: null }),
      make(3, { location_kind: "chapter", document_title: "Unknown kind: no location line" }),
      make(4, { document_title: "Fourth (first of two with this label)" }),
      make(4, { document_title: "Fourth again: must not be shown" }),
      { label: "Source 5", document_title: "Bad label: must not be shown", location_kind: "page", page_start: 1, page_end: 1, heading_path: null, snippet: "x" } as Citation,
    ],
  },
];

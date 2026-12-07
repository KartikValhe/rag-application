// The table of the break-and-restore harness of step 6b-12c (run it with scripts/mutation_6b12c.ts). Every entry breaks one place of the
// PRODUCTION changes of this step: the chip (touch width, hover and idle colours, the source number), the closed phone drawer, the login
// page landmarks, the chat page's h1 and lang, the dialog language, the 403 heading, the heading levels of the shared components, the
// dark danger button, the label of the admin search box, and the branding cache whitelist (B199).
// Two layers kill them: the unit and component suites (default run) and the browser flows (run with --e2e: each mutant runs only the
// flows named in its `e2e` field, so the run takes minutes, not hours). The engine is runMatrix of mutation_6b15_lib.ts.
import type { Mutation } from "./mutation_6b15_lib.ts";

export const NODE_SUITES = [
  "src/features/chat/__tests__/chipSizing.test.ts",
  "src/features/chat/__tests__/a11y_source.test.ts",
  "src/features/branding/__tests__/storage.test.ts",
  "e2e/__tests__/a11y_known.test.ts",
] as const;
export const COMPONENT_SUITES = ["src/features/chat/__tests__/a11y_page.test.tsx", "src/features/chat/__tests__/chip_spacing.test.tsx"] as const;

const C = "src/features/chat";
const U = "src/components/ui";

export const MUTATIONS: readonly Mutation[] = [
  // the chip (B200 and the colours)
  { id: "C1", what: "the chip's touch box reaches only 6 px from the padding edge again (42 px wide)", file: `${C}/sources/chipSizing.ts`, find: 'reachClass: "after:-inset-x-[7px]",', replace: 'reachClass: "after:-inset-x-[6px]",', e2e: { project: "phone", grep: "hit area of a source chip is 44" } },
  { id: "C2", what: "the chip's hover colour is the old border fill (4.1:1 in the light theme)", file: `${C}/sources/chipSizing.ts`, find: '"hover:border-primary focus:outline-none', replace: '"hover:bg-border-subtle focus:outline-none', e2e: { project: "desktop", grep: "sources panel open @phone" } },
  { id: "C3", what: "the chip's idle fill is the tinted one again (3.96:1 in the dark theme)", file: `${C}/sources/chipSizing.ts`, find: "border border-border bg-surface px-1 align-baseline", replace: "border border-border bg-surface-muted px-1 align-baseline", e2e: { project: "desktop", grep: "dark: chat answered with chips" } },
  { id: "C4", what: "the number of a source is on the tinted fill again (3.96:1 in the dark theme)", file: `${C}/sources/SourceItem.tsx`, find: "rounded-md border border-border bg-surface px-1 text-xs", replace: "rounded-md border border-border bg-surface-muted px-1 text-xs", e2e: { project: "desktop", grep: "dark: sources panel open" } },
  // the phone drawer
  { id: "D1", what: "the closed phone drawer is visible to the keyboard and the screen reader again", file: "src/components/layout/Sidebar.tsx", find: '"-translate-x-full invisible transition-[transform,visibility]"', replace: '"-translate-x-full transition-[transform,visibility]"', e2e: { project: "phone", grep: "Tab order follows the page" } },
  { id: "D2", what: "the open phone drawer is invisible", file: "src/components/layout/Sidebar.tsx", find: '"translate-x-0 visible transition-transform"', replace: '"translate-x-0 invisible transition-transform"', e2e: { project: "phone", grep: "navigation drawer is out of the page" } },
  // landmarks and headings
  { id: "L1", what: "the login page has no main landmark", file: "src/features/auth/LoginPage.tsx", find: '<main className="w-full max-w-md">', replace: '<main role="presentation" className="w-full max-w-md">', e2e: { project: "desktop", grep: "login @phone" } },
  { id: "L2", what: "the login page's title is an h2 again", file: "src/features/auth/LoginPage.tsx", find: '<h1 className="text-2xl font-bold tracking-tight text-text">\n                {branding.display_name || "Sign In"}\n              </h1>', replace: '<h2 className="text-2xl font-bold tracking-tight text-text">\n                {branding.display_name || "Sign In"}\n              </h2>', e2e: { project: "desktop", grep: "login: one h1" } },
  { id: "H1", what: "the chat page has no h1", file: `${C}/page/ChatPage.tsx`, find: '        <h1 className="sr-only">{t(preview ? "preview.title" : "chat.title")}</h1>\n', replace: "", e2e: { project: "desktop", grep: "chat empty: one h1" } },
  { id: "H2", what: "the chat page's h1 is inside the chat area again (hidden when a phone shows History)", file: `${C}/page/ChatPage.tsx`, find: '        <h1 className="sr-only">{t(preview ? "preview.title" : "chat.title")}</h1>\n        {historyOpen ? (', replace: '        {historyOpen ? (', e2e: { project: "phone", grep: "history list: one h1" } },
  { id: "H3", what: "the 403 page's title is an h2 again", file: "src/components/layout/ForbiddenState.tsx", find: '<h1 className="text-xl font-bold text-text mb-2">{title}</h1>', replace: '<h2 className="text-xl font-bold text-text mb-2">{title}</h2>', e2e: { project: "desktop", grep: "403 page: one h1" } },
  { id: "H4", what: "the empty state's title is an h3 again (a skipped level under the page h1)", file: `${U}/EmptyState.tsx`, find: '<h2 className="text-base font-semibold text-text">{title}</h2>', replace: '<h3 className="text-base font-semibold text-text">{title}</h3>', e2e: { project: "desktop", grep: "student classes empty: one h1" } },
  { id: "H5", what: "the card title is an h3 again", file: `${U}/Card.tsx`, find: '    <h2\n      className={cn("text-base font-semibold leading-none tracking-tight text-text", className)}', replace: '    <h3\n      className={cn("text-base font-semibold leading-none tracking-tight text-text", className)}', e2e: { project: "desktop", grep: "student classes list: one h1" } },
  { id: "H6", what: "the confirm dialog's title is an h3 again", file: `${U}/ConfirmDialog.tsx`, find: '<h2 id={titleId} className="text-base font-semibold text-text break-words">{title}</h2>', replace: '<h3 id={titleId} className="text-base font-semibold text-text break-words">{title}</h3>', e2e: { project: "desktop", grep: "delete dialog opened from the menu keeps the heading levels" } },
  // language
  { id: "G1", what: "the chat page no longer says which language its labels are in", file: `${C}/page/ChatPage.tsx`, find: '<div lang={language} className="flex min-h-0 w-full flex-1 flex-col lg:flex-row">', replace: '<div className="flex min-h-0 w-full flex-1 flex-col lg:flex-row">', e2e: { project: "desktop", grep: "the chat in Marathi" } },
  { id: "G2", what: "the modal does not carry the language of its text", file: `${U}/Modal.tsx`, find: "      aria-describedby={describedBy}\n      lang={lang}\n", replace: "      aria-describedby={describedBy}\n", e2e: { project: "desktop", grep: "the delete dialog in Marathi carries lang=mr" } },
  // colours and names
  { id: "K1", what: "the danger button has white text in the dark theme again (2.8:1)", file: "src/styles/theme.css", find: "  --color-danger-foreground: #450a0a;", replace: "  --color-danger-foreground: #ffffff;", e2e: { project: "desktop", grep: "dark: delete dialog" } },
  { id: "K2", what: "the search box of the admin users table has no name again", file: "src/features/admin/AdminDashboardPage.tsx", find: '                  aria-label="Search users"\n', replace: "", e2e: { project: "desktop", grep: "every button, link and menu item has a name" } },
  // B199 (the mock's answer is already exactly the public fields, so only the unit test can tell the difference)
  { id: "S1", what: "the branding cache stores the whole response, not the public fields", file: "src/features/branding/utils/storage.ts", find: "        branding: pickPublicBranding(branding),", replace: "        branding," },
];

/** The browser tests of the table, as one title pattern per project (used for the baseline run). */
export function e2eGreps(project: "desktop" | "phone"): string {
  return MUTATIONS.filter((m) => m.e2e?.project === project).map((m) => (m.e2e as { grep: string }).grep).join("|");
}

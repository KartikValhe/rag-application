// The table of the break-and-restore harness of step 6b-12b (run it with scripts/mutation_6b12b.ts). Every entry breaks one place of the
// three PRODUCTION changes of this step: B195 (the member dashboard refuses a user with no role), the double tap on Send/Stop guard (i)
// and the tight chip before a closing mark (j). Two layers must kill them: the unit and component suites below (default run), and the
// browser flows g, i and j (run with --e2e). The engine (refuses to start unless the unmutated suites are green, restores every file,
// checks its SHA-256) is runMatrix of mutation_6b15_lib.ts.
import type { Mutation } from "./mutation_6b15_lib.ts";

export const NODE_SUITES = [
  "src/features/auth/__tests__/route_access.test.ts",
  "src/features/auth/__tests__/no_access.test.ts",
  "src/features/chat/__tests__/composerKeys.test.ts",
  "src/features/chat/__tests__/chipPunctuation.test.ts",
] as const;
export const COMPONENT_SUITES = [
  "src/features/auth/__tests__/no_access_routes.test.tsx",
  "src/features/chat/__tests__/composer.test.tsx",
  "src/features/chat/__tests__/thinking_page.test.tsx",
  "src/features/chat/__tests__/chip_spacing.test.tsx",
  "src/features/chat/__tests__/answer_view.test.tsx",
] as const;
/** The browser flows that must also kill every mutant (desktop project, first failure stops the run). */
export const E2E_SPECS = ["e2e/flows/g_roles.spec.ts", "e2e/flows/i_double_tap.spec.ts", "e2e/flows/j_chip_punctuation.spec.ts"] as const;

const A = "src/features/auth";
const C = "src/features/chat";

export const MUTATIONS: readonly Mutation[] = [
  // B195
  { id: "B1", what: "the portal rule lets every user in", file: `${A}/routeAccess.ts`, find: "  portal: hasPortalRole,", replace: "  portal: () => true," },
  { id: "B2", what: "the /dashboard entry of the table is a plain member route again", file: `${A}/routeAccess.ts`, find: '{ path: "/dashboard", guard: "portal" },', replace: '{ path: "/dashboard", guard: "member" },' },
  { id: "B3", what: "ProtectedRoute portalOnly refuses nobody", file: `${A}/guards.tsx`, find: "if (portalOnly && !hasPortalRole(user)) {", replace: "if (false as boolean) {" },
  { id: "B4", what: "App.tsx no longer asks the /dashboard route for portalOnly", file: "src/App.tsx", find: "<ProtectedRoute portalOnly>", replace: "<ProtectedRoute>" },
  // i: double tap on Send/Stop
  { id: "D1", what: "the second click of a double click (detail 2) stops the answer", file: `${C}/page/composerKeys.ts`, find: "if (tap.detail >= 2) return true;", replace: "if (tap.detail >= 99) return true;" },
  { id: "D2", what: "the guard time after a send is 0 ms", file: `${C}/page/composerKeys.ts`, find: "export const STOP_GUARD_MS = 400;", replace: "export const STOP_GUARD_MS = 0;" },
  { id: "D3", what: "a tap in the guard time is never ignored", file: `${C}/page/composerKeys.ts`, find: "return elapsed >= 0 && elapsed < STOP_GUARD_MS;", replace: "return false;" },
  { id: "D4", what: "a keyboard press on Stop is ignored in the guard time too", file: `${C}/page/composerKeys.ts`, find: "if (tap.detail === 0 || tap.sentAtMs === null) return false;", replace: "if (tap.sentAtMs === null) return false;" },
  { id: "D5", what: "a tap is ignored for ever when the clock moved backwards (Stop locked)", file: `${C}/page/composerKeys.ts`, find: "return elapsed >= 0 && elapsed < STOP_GUARD_MS;", replace: "return elapsed < STOP_GUARD_MS;" },
  { id: "D6", what: "the box does not remember when it sent (the guard never has a time)", file: `${C}/page/Composer.tsx`, find: "sentAtRef.current = performance.now();", replace: "sentAtRef.current = null;" },
  { id: "D7", what: "the Stop button is back to the old rule (only the second click of a double click is ignored)", file: `${C}/page/Composer.tsx`, find: "if (stopTapIgnored({ detail: event.detail, sentAtMs: sentAtRef.current, nowMs: performance.now() })) return;", replace: "if (event.detail >= 2) return;" },
  // j: a chip before a closing mark
  { id: "J1", what: "no chip is ever tight", file: `${C}/render/chipPunctuation.ts`, find: "return TIGHT_END_MARKS.includes(first);", replace: "return false;" },
  { id: "J2", what: "the tight class cancels nothing (the 6 px gap is back)", file: `${C}/render/chipPunctuation.ts`, find: 'export const CITE_WRAP_TIGHT_CLASS = "inline -mr-1.5";', replace: 'export const CITE_WRAP_TIGHT_CLASS = "inline";' },
  { id: "J3", what: "the renderer never asks whether a mark follows", file: `${C}/render/renderNodes.tsx`, find: "tight={chipEndsTight(textAfter(next))}", replace: "tight={false}" },
  { id: "J4", what: "the renderer does not pass the next node to a chip", file: `${C}/render/renderNodes.tsx`, find: "renderInline(node, ctx, i, nodes[i + 1])", replace: "renderInline(node, ctx, i)" },
  { id: "J5", what: "the chip wrapper ignores the tight flag", file: `${C}/render/renderNodes.tsx`, find: "<span className={tight ? CLS.citeWrapTight : CLS.citeWrap}>", replace: "<span className={CLS.citeWrap}>" },
  { id: "J6", what: "the comma is not a closing mark", file: `${C}/render/chipPunctuation.ts`, find: '[".", ",", ";"', replace: '[".", ";"' },
  { id: "J7", what: "the Devanagari danda (the Marathi full stop) is not a closing mark", file: `${C}/render/chipPunctuation.ts`, find: '"…", "।", "॥"]', replace: '"…", "॥"]' },
];

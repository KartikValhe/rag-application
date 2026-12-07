// The table of the break-and-restore harness of step 6b-12d (run it with scripts/mutation_6b12d.ts). Every entry breaks one place of the
// router change (B198): each of the two future flags, the router that takes them, a third flag, the catch-all splat route, and the saved-link
// and role-guard logic that the router change must not disturb. The engine is runMatrix of mutation_6b15_lib.ts.
// Two layers: the unit and component suites (default run) and the browser flows (--e2e: each mutant runs only the flows in its `e2e` field).
import type { Mutation } from "./mutation_6b15_lib.ts";

export const NODE_SUITES = [
  "src/__tests__/router_future.test.ts",
  "e2e/__tests__/guard_rules.test.ts",
  "src/features/auth/__tests__/saved_link.test.ts",
  "src/features/auth/__tests__/route_access.test.ts",
] as const;
export const COMPONENT_SUITES = [
  "src/__tests__/router_future_warning.test.tsx",
  "src/features/auth/__tests__/saved_link_routes.test.tsx",
  "src/features/auth/__tests__/no_access_routes.test.tsx",
  "src/features/chat/__tests__/a11y_page.test.tsx",
] as const;

const FLAGS = "{ v7_startTransition: true, v7_relativeSplatPath: true }";
const SPLAT = '<Route path="*" element={<Navigate to="/login" replace />} />';

export const MUTATIONS: readonly Mutation[] = [
  { id: "R1", what: "the router does not opt in to v7_startTransition", file: "src/routerFuture.ts", find: FLAGS, replace: "{ v7_relativeSplatPath: true }", e2e: { project: "desktop", grep: "login lands on /chat" } },
  { id: "R2", what: "the router does not opt in to v7_relativeSplatPath", file: "src/routerFuture.ts", find: FLAGS, replace: "{ v7_startTransition: true }", e2e: { project: "desktop", grep: "login lands on /chat" } },
  { id: "R3", what: "the BrowserRouter of the app takes no future flags", file: "src/App.tsx", find: "<BrowserRouter future={ROUTER_FUTURE}>", replace: "<BrowserRouter>", e2e: { project: "desktop", grep: "login lands on /chat" } },
  { id: "R4", what: "a third flag (v7_fetcherPersist) is adopted that the warnings do not name", file: "src/routerFuture.ts", find: FLAGS, replace: "{ v7_startTransition: true, v7_relativeSplatPath: true, v7_fetcherPersist: true }" },
  { id: "R5", what: "the catch-all splat route sends a stranger to /chat instead of /login", file: "src/App.tsx", find: SPLAT, replace: '<Route path="*" element={<Navigate to="/chat" replace />} />', e2e: { project: "desktop", grep: "a user with no role lands on /no-access" } },
  { id: "R6", what: "the catch-all splat route renders nothing (a blank page)", file: "src/App.tsx", find: SPLAT, replace: '<Route path="*" element={null} />', e2e: { project: "desktop", grep: "an address that does not exist" } },
  { id: "R7", what: "the saved link is dropped: a signed-in student never returns to the page they were heading to", file: "src/features/auth/guards.tsx", find: "<Navigate to={postLoginPath(user, from)} replace />", replace: "<Navigate to={postLoginPath(user, undefined)} replace />" },
  { id: "R8", what: "the student-only guard lets every signed-in user into the student chat", file: "src/features/auth/guards.tsx", find: "if (studentOnly && !isStudentRole(user)) {", replace: "if (false && studentOnly && !isStudentRole(user)) {", e2e: { project: "desktop", grep: "opens /preview/chat" } },
];

/** The browser tests of the table, as one title pattern per project (used for the baseline run). */
export function e2eGreps(project: "desktop" | "phone"): string {
  return [...new Set(MUTATIONS.filter((m) => m.e2e?.project === project).map((m) => (m.e2e as { grep: string }).grep))].join("|");
}

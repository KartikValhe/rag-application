// Break-and-restore mutation matrix for the guard, landing and no-access logic (step 6b-15). Pure logic with injected file and
// process functions, so a test can drive it with fakes. The real wiring (files, child processes) is in mutation_6b15.ts.
//
// What it proves: every listed breakage of the logic is caught (a "mutant" is killed) by the suites below. Rules:
//  1. It REFUSES to start unless the unmutated suites are green: a red suite kills every mutant and proves nothing.
//  2. One file at a time is mutated, and it is ALWAYS written back (also when the suites throw). After every restore the SHA-256 of
//     the file must equal the hash taken before the first mutation; a different hash stops the whole run with an error.
//  3. At the end every file is checked once more against its first hash.
import { createHash } from "node:crypto";

export interface Mutation {
  id: string;
  /** What the breakage does, in plain words. */
  what: string;
  /** Path of the file, relative to the frontend folder, with forward slashes. */
  file: string;
  /** Text that must occur exactly once in the file. */
  find: string;
  replace: string;
  /** Only used by the browser mode of the 6b-12c harness: the browser project and the title pattern of the tests that must kill it. */
  e2e?: { project: "desktop" | "phone"; grep: string };
}

/** The suites that must kill every mutant. Paths are relative to the frontend folder. */
export const NODE_SUITES = [
  "src/features/auth/__tests__/no_access.test.ts",
  "src/features/auth/__tests__/landing.test.ts",
  "src/features/auth/__tests__/saved_link.test.ts",
  "src/features/auth/__tests__/route_access.test.ts",
  "src/features/auth/__tests__/preview_access.test.ts",
  "src/features/auth/__tests__/settings_access.test.ts",
] as const;
export const COMPONENT_SUITES = [
  "src/features/auth/__tests__/no_access_routes.test.tsx",
  "src/features/auth/__tests__/landing_routes.test.tsx",
  "src/features/auth/__tests__/saved_link_routes.test.tsx",
] as const;

export const MUTATIONS: readonly Mutation[] = [
  { id: "L1", what: "a user with no role lands on the student dashboard again", file: "src/features/auth/landing.ts", find: "portalFor(user)?.path ?? NO_ACCESS_PATH;", replace: 'portalFor(user)?.path ?? "/student/dashboard";' },
  { id: "L2", what: "the teacher portal is skipped in the portal choice", file: "src/features/auth/landing.ts", find: "if (isTeacher(user)) return PORTALS.teacher;", replace: "if (isTeacher(user) && false) return PORTALS.teacher;" },
  { id: "L3", what: "the 403 button of a user with no role offers the teacher portal", file: "src/features/auth/landing.ts", find: 'portal ? { path: portal.path, label: portal.label } : { path: NO_ACCESS_PATH, label: "Go to the start page" };', replace: 'portal ? { path: portal.path, label: portal.label } : { path: "/teacher/dashboard", label: "Go to teacher portal" };' },
  { id: "L4", what: "a saved link is followed even when the role may not open it", file: "src/features/auth/landing.ts", find: "return canOpenPath(user, withoutQueryAndHash(link)) ? link : STUDENT_CHAT_PATH;", replace: "return link;" },
  { id: "L5", what: "the no-access page can be saved as a place to return to", file: "src/features/auth/landing.ts", find: '"/platform", NO_ACCESS_PATH];', replace: '"/platform"];' },
  { id: "L6", what: "the student portal button says teacher portal", file: "src/features/auth/landing.ts", find: 'label: "Go to student portal"', replace: 'label: "Go to teacher portal"' },
  { id: "L7", what: "a user with only an unknown role counts as a student", file: "src/features/auth/landing.ts", find: "if (isStudentRole(user)) return PORTALS.student;", replace: "if (isStudentRole(user) || (user?.roles?.length ?? 0) > 0) return PORTALS.student;" },
  { id: "R1", what: "a signed-out visitor may open every member page", file: "src/features/auth/routeAccess.ts", find: "member: (user) => user != null,", replace: "member: () => true," },
  { id: "R2", what: "a path that is not in the table is allowed (default allow)", file: "src/features/auth/routeAccess.ts", find: "return rule !== undefined && GUARD_RULES[rule.guard](user);", replace: "return rule === undefined || GUARD_RULES[rule.guard](user);" },
  { id: "R3", what: "paths are matched by prefix, not by whole segments", file: "src/features/auth/routeAccess.ts", find: "if (parts.length !== segments.length) return false;", replace: "if (parts.length > segments.length) return false;" },
  { id: "R4", what: "a user with no role holds a portal", file: "src/features/auth/routeAccess.ts", find: "return isAdminUser(user) || isTeacherRole(user) || isStudentRole(user);", replace: "return user != null;" },
  { id: "R5", what: "the no-access page is closed to everyone but students", file: "src/features/auth/routeAccess.ts", find: "{ path: NO_ACCESS_PATH, guard: \"member\" },", replace: "{ path: NO_ACCESS_PATH, guard: \"studentOnly\" }," },
  { id: "G1", what: "the 403 page always offers the teacher portal", file: "src/features/auth/guards.tsx", find: "const back = forbiddenBack(user);", replace: 'const back = { path: "/teacher/dashboard", label: "Return to Teacher Portal" };' },
  { id: "G2", what: "the student-only check of the chat route is switched off", file: "src/features/auth/guards.tsx", find: "if (studentOnly && !isStudentRole(user)) {", replace: "if (false) {" },
  { id: "G3", what: "a signed-in visitor of the login page ignores the saved link rule", file: "src/features/auth/guards.tsx", find: "return <Navigate to={postLoginPath(user, from)} replace />;", replace: "return <Navigate to={from ? String((from as { pathname?: string }).pathname ?? '/') : '/'} replace />;" },
  { id: "N1", what: "a user with a role stays on the no-access page", file: "src/features/auth/NoAccessPage.tsx", find: "if (hasPortalRole(user)) {", replace: "if (false as boolean) {" },
  { id: "N2", what: "the Log out button does nothing", file: "src/features/auth/NoAccessPage.tsx", find: "onClick={() => void logout()}", replace: "onClick={() => undefined}" },
  { id: "N3", what: "the no-access page shows the e-mail address", file: "src/features/auth/NoAccessPage.tsx", find: "No access yet</h1>", replace: "No access yet</h1>\n        <p>{user?.email}</p>" },
  { id: "A1", what: "the logout no longer marks the tab (the next sign-in follows a stale link)", file: "src/features/auth/AuthContext.tsx", find: "    markLoggedOutByUser();", replace: "    void 0;" },
  { id: "P1", what: "the no-access route is left unguarded in App.tsx", file: "src/App.tsx", find: "<ProtectedRoute>\n                        <NoAccessPage />\n                      </ProtectedRoute>", replace: "<NoAccessPage />" },
];

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export interface SuiteResult {
  ok: boolean;
}

export interface MatrixDeps {
  readFile: (file: string) => string;
  writeFile: (file: string, text: string) => void;
  /** Runs the node suites; with `stopAtFirstFailure` it may return as soon as one is red. */
  runNode: () => SuiteResult;
  runComponents: () => SuiteResult;
  log: (line: string) => void;
  /** Called with the mutation that is about to be run (null for the baseline), so a runner can pick the tests that belong to it. */
  current?: (m: Mutation | null) => void;
}

export class RefuseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefuseError";
  }
}

export class RestoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RestoreError";
  }
}

export interface MutantResult {
  id: string;
  what: string;
  file: string;
  killedBy: "node" | "components" | null;
  restoredHash: string;
}

/** Throws when a mutation cannot be applied (the text is missing or not unique): the table has rotted. */
export function applyMutation(source: string, m: Mutation): string {
  // A file with Windows line ends is matched with Windows line ends in the mutation text.
  const crlf = source.includes("\r\n");
  const find = crlf ? m.find.replace(/\n/g, "\r\n") : m.find;
  const replace = crlf ? m.replace.replace(/\n/g, "\r\n") : m.replace;
  const first = source.indexOf(find);
  if (first === -1) throw new Error(`mutation ${m.id}: text not found in ${m.file}`);
  if (source.indexOf(find, first + 1) !== -1) throw new Error(`mutation ${m.id}: text occurs more than once in ${m.file}`);
  if (find === replace) throw new Error(`mutation ${m.id}: replacement equals the original`);
  return source.slice(0, first) + replace + source.slice(first + find.length);
}

export function runMatrix(mutations: readonly Mutation[], deps: MatrixDeps): MutantResult[] {
  const files = [...new Set(mutations.map((m) => m.file))];
  const original = new Map<string, string>();
  const hashes = new Map<string, string>();
  for (const f of files) {
    const text = deps.readFile(f);
    original.set(f, text);
    hashes.set(f, sha256(text));
  }
  // Every mutation must be applicable BEFORE anything is touched.
  for (const m of mutations) applyMutation(original.get(m.file) as string, m);

  deps.log("baseline: the unmutated suites must be green");
  deps.current?.(null);
  const baselineNode = deps.runNode();
  if (!baselineNode.ok) throw new RefuseError("the unmutated node suites are not green: nothing was mutated");
  const baselineComponents = deps.runComponents();
  if (!baselineComponents.ok) throw new RefuseError("the unmutated component suites are not green: nothing was mutated");

  const results: MutantResult[] = [];
  for (const m of mutations) {
    const text = original.get(m.file) as string;
    let killedBy: MutantResult["killedBy"] = null;
    try {
      deps.writeFile(m.file, applyMutation(text, m));
      deps.current?.(m);
      if (!deps.runNode().ok) killedBy = "node";
      else if (!deps.runComponents().ok) killedBy = "components";
    } finally {
      deps.writeFile(m.file, text);
    }
    const restoredHash = sha256(deps.readFile(m.file));
    if (restoredHash !== hashes.get(m.file)) {
      throw new RestoreError(`file ${m.file} differs from its original after mutation ${m.id} (hash ${restoredHash}): restore it from version control`);
    }
    deps.log(`${m.id} ${killedBy === null ? "SURVIVED" : `killed by ${killedBy} suites`}: ${m.what}`);
    results.push({ id: m.id, what: m.what, file: m.file, killedBy, restoredHash });
  }

  for (const f of files) {
    if (sha256(deps.readFile(f)) !== hashes.get(f)) throw new RestoreError(`file ${f} differs from its original at the end of the run`);
  }
  return results;
}

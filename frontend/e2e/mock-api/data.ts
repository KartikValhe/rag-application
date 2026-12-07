// Fake data of the mock API (step 6b-12b). Everything here is invented: no real person, school, token or document.
// Plain TypeScript that Node runs directly (no enum, no parameter property, imports with the .ts ending).

export const MOCK_PASSWORD = "mock-password-not-real";
export const MOCK_TENANT_ID = "00000000-0000-4000-8000-00000000aaaa";

export type UserKey = "student" | "student2" | "teacher" | "admin" | "roleless";

export interface MockUser {
  key: UserKey;
  id: string;
  email: string;
  roles: string[];
  isAdmin: boolean;
  permissions: string[];
}

export const USERS: Record<UserKey, MockUser> = {
  student: { key: "student", id: "00000000-0000-4000-8000-000000000101", email: "student.one@mock.invalid", roles: ["student"], isAdmin: false, permissions: ["chat:use"] },
  student2: { key: "student2", id: "00000000-0000-4000-8000-000000000102", email: "student.two@mock.invalid", roles: ["student"], isAdmin: false, permissions: ["chat:use"] },
  teacher: { key: "teacher", id: "00000000-0000-4000-8000-000000000201", email: "teacher.one@mock.invalid", roles: ["teacher"], isAdmin: false, permissions: ["chat:use", "document:view"] },
  admin: { key: "admin", id: "00000000-0000-4000-8000-000000000301", email: "admin.one@mock.invalid", roles: ["tenant_admin"], isAdmin: true, permissions: ["*"] },
  roleless: { key: "roleless", id: "00000000-0000-4000-8000-000000000401", email: "member.one@mock.invalid", roles: [], isAdmin: false, permissions: [] },
};

export function userByEmail(email: unknown): MockUser | null {
  if (typeof email !== "string") return null;
  return Object.values(USERS).find((u) => u.email === email.trim().toLowerCase()) ?? null;
}

// ---- tokens: obviously fake, but shaped like a JWT because the app reads the middle part with atob ----

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64");

export function makeToken(user: MockUser, nowSeconds: number): string {
  const header = b64({ alg: "none", typ: "FAKE-MOCK-TOKEN" });
  const payload = b64({
    sub: user.id,
    tenant_id: MOCK_TENANT_ID,
    email: user.email,
    is_admin: user.isAdmin,
    roles: user.roles,
    permissions: user.permissions,
    exp: nowSeconds + 3600,
  });
  return `${header}.${payload}.FAKE-SIGNATURE-NOT-A-REAL-TOKEN`;
}

/** The user of a "Bearer ..." header made by makeToken, or null. */
export function userFromAuthorization(header: string | undefined): MockUser | null {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return null;
  const parts = header.slice(7).split(".");
  if (parts.length !== 3 || parts[2] !== "FAKE-SIGNATURE-NOT-A-REAL-TOKEN") return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64").toString("utf8")) as { email?: string };
    return userByEmail(payload.email);
  } catch {
    return null;
  }
}

// ---- classes and subjects ----

export interface MockClass {
  id: string;
  name: string;
  subjects: { id: string; name: string }[];
}

export const CLASSES: MockClass[] = [
  {
    id: "00000000-0000-4000-8000-000000001001",
    name: "Class 10-A",
    subjects: [
      { id: "00000000-0000-4000-8000-000000002001", name: "Mathematics" },
      { id: "00000000-0000-4000-8000-000000002002", name: "Computer Science" },
    ],
  },
  {
    id: "00000000-0000-4000-8000-000000001002",
    name: "Class 10-B",
    subjects: [{ id: "00000000-0000-4000-8000-000000002003", name: "Physics" }],
  },
];

export function classesFor(user: MockUser): MockClass[] {
  return user.roles.length === 0 ? [] : CLASSES;
}

export const BRANDING = {
  display_name: "Mock School",
  tagline: "Fake data for the end-to-end tests",
  footer_text: null,
  support_email: null,
  tokens: { primary: "#2563eb", secondary: "#475569", accent: "#0ea5e9", radius: "md", font_family: "system-ui" },
  logo_url: null,
  favicon_url: null,
  version: 1,
};

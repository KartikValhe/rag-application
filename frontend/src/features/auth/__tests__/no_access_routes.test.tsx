// Step 6b-15. A signed-in account with no role used to land on /student/dashboard and meet "Student Access Required (403)" with a
// button "Return to Teacher Portal". These tests use the real AuthProvider, the real guards, the real login form and the real pages
// of this step; only the HTTP calls are faked. They pin: where each kind of user lands, that a role-less user reaches the neutral
// page and cannot open any portal, and that the button of every 403 page follows the user's real role.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { MemoryRouter, Navigate, Routes, Route, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "@/features/auth/AuthContext";
import { LoginPage } from "@/features/auth/LoginPage";
import { NoAccessPage } from "@/features/auth/NoAccessPage";
import { RootRedirect } from "@/features/auth/RootRedirect";
import { AdminRoute, PublicRoute, ProtectedRoute, StudentRoute, TeacherRoute } from "@/features/auth/guards";
import { getAccessToken, setAccessToken } from "@/api/client";
import { authApi } from "@/api/auth";
import { CONSOLE_METHODS } from "@/features/chat/__tests__/pageHarness";

vi.mock("@/features/branding", () => ({
  useBranding: () => ({
    branding: { tenant_id: "t1", name: "Acme Academy", display_name: "Acme Academy", logo_url: null, favicon_url: null, footer_text: "" },
    isLoading: false,
    isCustomTheme: false,
    tenantSlug: "acme",
    refreshBranding: vi.fn(),
  }),
}));
vi.mock("@/theme/ThemeProvider", () => ({
  useTheme: () => ({ theme: "light", setTheme: vi.fn(), resolvedTheme: "light", tenantSlug: "acme", setTenantSlug: vi.fn() }),
}));

const ROUTER_FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true } as const;
const EMAIL = "secret.person@example.test";

type Who = "student" | "teacher" | "admin" | "none" | "unknown";
const ROLES: Record<Who, string[]> = { student: ["student"], teacher: ["teacher"], admin: ["tenant_admin"], none: [], unknown: ["librarian"] };

function fakeToken(who: Who, permissions: string[] = []): string {
  const payload = { sub: "u1", tenant_id: "t1", email: EMAIL, roles: ROLES[who], permissions, is_admin: who === "admin", exp: 4102444800 };
  return `h.${btoa(JSON.stringify(payload))}.s`;
}

let nextWho: Who = "student";
let nextPermissions: string[] = [];
function fakeHttp() {
  vi.spyOn(authApi, "refresh").mockRejectedValue(new Error("no session"));
  vi.spyOn(authApi, "login").mockImplementation((async () => {
    const token = fakeToken(nextWho, nextPermissions);
    setAccessToken(token);
    return { access_token: token, user_id: "u1", is_admin: nextWho === "admin", roles: ROLES[nextWho] };
  }) as never);
  vi.spyOn(authApi, "logout").mockImplementation(async () => {
    setAccessToken(null);
  });
}

const Where: React.FC = () => <div data-testid="where">{useLocation().pathname}</div>;
const LogoutButton: React.FC = () => {
  const { logout } = useAuth();
  return (
    <button type="button" onClick={() => void logout()}>
      log out
    </button>
  );
};

// The route table of the app, with a stub page for every portal. The guards, the no-access page, the root redirect and the login
// page are the real ones.
function Tree({ start }: { start: string }) {
  const client = new QueryClient();
  const stub = (name: string) => (
    <>
      <div>{name}</div>
      <LogoutButton />
    </>
  );
  return (
    <QueryClientProvider client={client}>
      <AuthProvider>
        <MemoryRouter initialEntries={[start]} future={ROUTER_FUTURE}>
          <Where />
          <Routes>
            <Route path="/" element={<RootRedirect />} />
            <Route path="/login" element={<PublicRoute><LoginPage /></PublicRoute>} />
            <Route path="/no-access" element={<ProtectedRoute><NoAccessPage /></ProtectedRoute>} />
            <Route path="/chat" element={<StudentRoute studentOnly>{stub("CHAT PAGE")}</StudentRoute>} />
            {/* B195 (step 6b-12b): the member dashboard needs a role with a portal, exactly like App.tsx */}
            <Route path="/dashboard" element={<ProtectedRoute portalOnly>{stub("MEMBER DASHBOARD")}</ProtectedRoute>} />
            <Route path="/student/dashboard" element={<StudentRoute>{stub("STUDENT DASHBOARD")}</StudentRoute>} />
            <Route path="/student/settings" element={<StudentRoute studentOnly>{stub("STUDENT SETTINGS")}</StudentRoute>} />
            <Route path="/teacher/dashboard" element={<TeacherRoute>{stub("TEACHER DASHBOARD")}</TeacherRoute>} />
            <Route path="/teacher/settings" element={<TeacherRoute teacherOnly>{stub("TEACHER SETTINGS")}</TeacherRoute>} />
            <Route path="/teacher/materials" element={<TeacherRoute permission="document:view">{stub("TEACHER MATERIALS")}</TeacherRoute>} />
            <Route path="/admin" element={<AdminRoute>{stub("ADMIN DASHBOARD")}</AdminRoute>} />
            <Route path="/admin/materials" element={<AdminRoute permission="document:view">{stub("ADMIN MATERIALS")}</AdminRoute>} />
            <Route path="/dashboard-redirect" element={<Navigate to="/no-access" replace />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}

let spies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  vi.restoreAllMocks();
  setAccessToken(null);
  nextPermissions = [];
  spies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
  fakeHttp();
});
afterEach(() => {
  cleanup();
  setAccessToken(null);
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
});

async function signIn(who: Who, permissions: string[] = []) {
  nextWho = who;
  nextPermissions = permissions;
  await userEvent.type(await screen.findByLabelText("Email Address"), "someone@example.test");
  await userEvent.type(screen.getByLabelText("Password"), "Password123!");
  await userEvent.click(screen.getByRole("button", { name: "Sign In" }));
}
const where = () => screen.getByTestId("where").textContent;

describe("where each kind of user lands after signing in", () => {
  const cases: Array<[string, Who, string, string]> = [
    ["a student", "student", "CHAT PAGE", "/chat"],
    ["a teacher", "teacher", "TEACHER DASHBOARD", "/teacher/dashboard"],
    ["a tenant admin", "admin", "ADMIN DASHBOARD", "/admin"],
  ];
  for (const [name, who, text, path] of cases) {
    it(`${name} lands on their own portal`, async () => {
      render(<Tree start="/login" />);
      await signIn(who);
      expect(await screen.findByText(text)).toBeTruthy();
      expect(where()).toBe(path);
    });
  }

  for (const who of ["none", "unknown"] as const) {
    it(`an account with ${who === "none" ? "no role" : "an unknown role"} lands on the no-access page, not on a portal`, async () => {
      render(<Tree start="/login" />);
      await signIn(who);
      expect(await screen.findByText(/does not have access to a portal yet/)).toBeTruthy();
      expect(where()).toBe("/no-access");
      expect(screen.queryByText(/Access Required \(403\)/)).toBeNull();
      expect(screen.queryByText("STUDENT DASHBOARD")).toBeNull();
    });
  }

  it("a role-less account that was heading to a student page is not sent there: the saved link is ignored", async () => {
    render(<Tree start="/student/dashboard" />);
    // signed out: the guard saves the page and sends the visitor to the login page
    await signIn("none");
    expect(await screen.findByText(/does not have access to a portal yet/)).toBeTruthy();
    expect(where()).toBe("/no-access");
  });

  it("opening the login page or the app root while signed in as a role-less account ends on the no-access page", async () => {
    render(<Tree start="/login" />);
    await signIn("none");
    await screen.findByText(/does not have access to a portal yet/);
    cleanup();
    // the session lives in memory of the provider, so open the root in the same tree: sign in first, then the root redirect runs
    render(<Tree start="/" />);
    await screen.findByLabelText("Email Address");
    await signIn("none");
    expect(await screen.findByText(/does not have access to a portal yet/)).toBeTruthy();
  });
});

describe("the no-access page", () => {
  async function open() {
    render(<Tree start="/login" />);
    await signIn("none");
    await screen.findByText(/does not have access to a portal yet/);
  }

  it("says what to do, and offers Log out and nothing else", async () => {
    await open();
    expect(screen.getByText("Your account does not have access to a portal yet. Please ask your administrator to assign you a role.")).toBeTruthy();
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Log out"]);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("No access yet");
  });

  it("is calm: no error styling and no alert", async () => {
    await open();
    expect(screen.queryByRole("alert")).toBeNull();
    const page = document.body.innerHTML;
    expect(page).not.toMatch(/text-danger|bg-danger|border-danger/);
  });

  it("shows no e-mail address, no organisation name, no role name and no promise about data", async () => {
    await open();
    const text = document.body.textContent ?? "";
    expect(text).not.toContain(EMAIL);
    expect(text).not.toContain("secret.person");
    expect(text).not.toMatch(/Acme|acme/);
    expect(text).not.toMatch(/tenant_admin|student|teacher|librarian|Member/i);
    expect(text).not.toMatch(/retain|retention|privacy|deleted|erase|stored|kept/i);
  });

  it("Log out ends the session and shows the login page", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Log out" }));
    expect(await screen.findByLabelText("Email Address")).toBeTruthy();
    expect(getAccessToken()).toBeNull();
    expect(authApi.logout).toHaveBeenCalledTimes(1);
  });

  it("the logout mark still holds: after Log out nothing is saved as a place to return to", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Log out" }));
    await screen.findByLabelText("Email Address");
    // a student signs in on the same tab: the chat page, not the no-access page
    await signIn("student");
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
    expect(where()).toBe("/chat");
  });

  it("a signed-out visitor who opens /no-access is sent to the login page", async () => {
    render(<Tree start="/no-access" />);
    expect(await screen.findByLabelText("Email Address")).toBeTruthy();
    expect(where()).toBe("/login");
  });

  it("a user WITH a role who opens /no-access is sent to their own portal and never reads this text", async () => {
    render(<Tree start="/no-access" />);
    await signIn("teacher");
    expect(await screen.findByText("TEACHER DASHBOARD")).toBeTruthy();
    expect(screen.queryByText(/does not have access to a portal yet/)).toBeNull();
  });

  for (const [who, text, path] of [
    ["student", "CHAT PAGE", "/chat"],
    ["teacher", "TEACHER DASHBOARD", "/teacher/dashboard"],
    ["admin", "ADMIN DASHBOARD", "/admin"],
  ] as const) {
    it(`a signed-in ${who} who types /no-access is sent on to ${path} (the page itself decides, not a saved link)`, async () => {
      const token = fakeToken(who);
      vi.spyOn(authApi, "refresh").mockResolvedValue({ access_token: token } as never);
      setAccessToken(token);
      render(<Tree start="/no-access" />);
      expect(await screen.findByText(text)).toBeTruthy();
      expect(where()).toBe(path);
      expect(screen.queryByText(/does not have access to a portal yet/)).toBeNull();
    });
  }

  it("makes no request of its own", async () => {
    await open();
    expect(authApi.login).toHaveBeenCalledTimes(1);
    expect(authApi.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("a role-less account cannot open any portal route", () => {
  const portalRoutes: Array<[string, string]> = [
    ["/chat", "CHAT PAGE"],
    ["/dashboard", "MEMBER DASHBOARD"],
    ["/student/dashboard", "STUDENT DASHBOARD"],
    ["/student/settings", "STUDENT SETTINGS"],
    ["/teacher/dashboard", "TEACHER DASHBOARD"],
    ["/teacher/settings", "TEACHER SETTINGS"],
    ["/admin", "ADMIN DASHBOARD"],
  ];
  for (const [path, page] of portalRoutes) {
    it(`${path}: the page is refused and the 403 button leads to the no-access page`, async () => {
      render(<Tree start={path} />);
      await signIn("none");
      // the saved link is ignored after sign-in, so the visitor lands on the no-access page; open the portal route again in a tree with the session
      await screen.findByText(/does not have access to a portal yet/);
      cleanup();
      setAccessToken(fakeToken("none"));
      vi.spyOn(authApi, "refresh").mockResolvedValue({ access_token: fakeToken("none") } as never);
      render(<Tree start={path} />);
      expect(await screen.findByText(/Access Required \(403\)/)).toBeTruthy();
      expect(screen.queryByText(page)).toBeNull();
      const back = screen.getByRole("link", { name: "Go to the start page" });
      expect(back.getAttribute("href")).toBe("/no-access");
      expect(document.body.textContent).not.toMatch(/Teacher Portal|Student Portal|Admin Overview|Return to/);
      expect(screen.queryByRole("link", { name: /Go to (student|teacher|admin) portal/ })).toBeNull();
    });
  }

  it("the 403 button of a role-less account leads to the no-access page and that page opens", async () => {
    vi.spyOn(authApi, "refresh").mockResolvedValue({ access_token: fakeToken("none") } as never);
    setAccessToken(fakeToken("none"));
    render(<Tree start="/student/dashboard" />);
    const back = await screen.findByRole("link", { name: "Go to the start page" });
    await userEvent.click(back);
    expect(await screen.findByText(/does not have access to a portal yet/)).toBeTruthy();
    expect(where()).toBe("/no-access");
  });
});

describe("B195: /dashboard is open to a user with a portal role and refused to a user with none", () => {
  for (const who of ["student", "teacher", "admin"] as const) {
    it(`a ${who} opens /dashboard`, async () => {
      vi.spyOn(authApi, "refresh").mockResolvedValue({ access_token: fakeToken(who) } as never);
      setAccessToken(fakeToken(who));
      render(<Tree start="/dashboard" />);
      expect(await screen.findByText("MEMBER DASHBOARD")).toBeTruthy();
      expect(screen.queryByText(/Access Required \(403\)/)).toBeNull();
    });
  }

  for (const who of ["none", "unknown"] as const) {
    it(`an account with ${who === "none" ? "no role" : "an unknown role"} gets the 403 page at /dashboard, and the page behind it never shows`, async () => {
      vi.spyOn(authApi, "refresh").mockResolvedValue({ access_token: fakeToken(who) } as never);
      setAccessToken(fakeToken(who));
      render(<Tree start="/dashboard" />);
      expect(await screen.findByText(/Access Required \(403\)/)).toBeTruthy();
      expect(screen.queryByText("MEMBER DASHBOARD")).toBeNull();
      expect(screen.getByRole("link", { name: "Go to the start page" }).getAttribute("href")).toBe("/no-access");
    });
  }

  it("a signed-out visitor at /dashboard is still sent to the login page", async () => {
    render(<Tree start="/dashboard" />);
    expect(await screen.findByLabelText("Email Address")).toBeTruthy();
    expect(where()).toBe("/login");
  });
});

describe("the 403 button follows the real role (label and target)", () => {
  async function openAs(who: Who, path: string, permissions: string[] = []) {
    const token = fakeToken(who, permissions);
    vi.spyOn(authApi, "refresh").mockResolvedValue({ access_token: token } as never);
    setAccessToken(token);
    render(<Tree start={path} />);
    await screen.findByText(/\(403\)/);
  }
  const button = (name: string) => screen.getByRole("link", { name });

  it("a student at a teacher page: Go to student portal, to the chat", async () => {
    await openAs("student", "/teacher/dashboard");
    expect(button("Go to student portal").getAttribute("href")).toBe("/chat");
    expect(document.body.textContent).not.toMatch(/Teacher Portal|Return to/);
  });

  it("a student at an admin page: Go to student portal", async () => {
    await openAs("student", "/admin");
    expect(button("Go to student portal").getAttribute("href")).toBe("/chat");
    expect(screen.queryByRole("link", { name: /teacher portal/i })).toBeNull();
  });

  it("a student at the teacher settings page: Go to student portal (this one used to offer the student dashboard by another name)", async () => {
    await openAs("student", "/teacher/settings");
    expect(button("Go to student portal").getAttribute("href")).toBe("/chat");
  });

  it("a teacher at the student chat: Go to teacher portal", async () => {
    await openAs("teacher", "/chat");
    expect(button("Go to teacher portal").getAttribute("href")).toBe("/teacher/dashboard");
  });

  it("a teacher at an admin page: Go to teacher portal", async () => {
    await openAs("teacher", "/admin");
    expect(button("Go to teacher portal").getAttribute("href")).toBe("/teacher/dashboard");
    expect(document.body.textContent).not.toMatch(/Student Portal/);
  });

  it("a tenant admin at the student chat: Go to admin portal", async () => {
    await openAs("admin", "/chat");
    expect(button("Go to admin portal").getAttribute("href")).toBe("/admin");
  });

  it("a tenant admin at the teacher settings page: Go to admin portal", async () => {
    await openAs("admin", "/teacher/settings");
    expect(button("Go to admin portal").getAttribute("href")).toBe("/admin");
  });

  it("a teacher who lacks a permission is sent back to the teacher portal", async () => {
    await openAs("teacher", "/teacher/materials", ["chat:use"]);
    expect(button("Go to teacher portal").getAttribute("href")).toBe("/teacher/dashboard");
  });

  it("a tenant admin who lacks a permission is sent back to the admin portal", async () => {
    // an admin by role only (the flag is off) with a permission list that has no document:view
    const token = `h.${btoa(JSON.stringify({ sub: "u1", tenant_id: "t1", email: EMAIL, roles: ["tenant_admin"], permissions: ["chat:use"], is_admin: false, exp: 4102444800 }))}.s`;
    vi.spyOn(authApi, "refresh").mockResolvedValue({ access_token: token } as never);
    setAccessToken(token);
    render(<Tree start="/admin/materials" />);
    await screen.findByText(/\(403\)/);
    expect(button("Go to admin portal").getAttribute("href")).toBe("/admin");
  });

  it("the page shows the button once and it is a real link the user can open (the target is a route of their role)", async () => {
    await openAs("student", "/teacher/dashboard");
    const goLinks = within(document.body).getAllByRole("link").filter((l) => (l.textContent ?? "").startsWith("Go to"));
    expect(goLinks.map((l) => l.textContent)).toEqual(["Go to student portal"]);
    await userEvent.click(goLinks[0]);
    await waitFor(() => expect(screen.getByText("CHAT PAGE")).toBeTruthy());
  });
});

// Landing page tests (step 6b-6). WHY these exist: chat is the main feature, so a student now lands on the chat page.
// Before this step a student landed on /student/dashboard after login (LoginPage) and after opening /login while signed in
// (PublicRoute); "/" always went to /login. Teachers, tenant admins and platform admins must land exactly where they did.
// The guards that already exist (loading, signed-in check, role check) keep their order. The project has no forced
// password-change or similar gate in the frontend (searched in 6b-6), so the guard order pinned here is: loading, then
// signed in, then role.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from "react-router-dom";
import * as AuthContextModule from "@/features/auth/AuthContext";
import { LoginPage } from "@/features/auth/LoginPage";
import { PublicRoute, StudentRoute, TeacherRoute, AdminRoute, ProtectedRoute } from "@/features/auth/guards";
import { RootRedirect } from "@/features/auth/RootRedirect";
import { NoAccessPage } from "@/features/auth/NoAccessPage";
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

// Opt in to the router's next-version behaviour, so it does not print its upgrade warnings (a test must see no console output).
const ROUTER_FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true } as const;

type Role = "student" | "teacher" | "tenant_admin" | "none";
const rolesOf = (role: Role): string[] => (role === "none" ? [] : [role]);

interface AuthState {
  role: Role | null; // null: signed out
  loading?: boolean;
  login?: ReturnType<typeof vi.fn>;
}

function mockAuth({ role, loading = false, login }: AuthState) {
  vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
    user: role === null ? null : { id: "u1", isAdmin: role === "tenant_admin", roles: rolesOf(role), permissions: ["chat:use"], email: "a@example.test" },
    isAuthenticated: role !== null && !loading,
    isLoading: loading,
    login: login ?? vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
  } as never);
}

const paths: string[] = [];
const Where: React.FC = () => {
  const location = useLocation();
  paths.push(location.pathname);
  return <div data-testid="where">{location.pathname}</div>;
};
const BackButton: React.FC = () => {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      go back
    </button>
  );
};

function Tree({ entries, index }: { entries: Array<string | { pathname: string; state?: unknown }>; index?: number }) {
  return (
    <MemoryRouter initialEntries={entries} initialIndex={index} future={ROUTER_FUTURE}>
      <Where />
      <BackButton />
      <Routes>
        <Route path="/" element={<RootRedirect />} />
        <Route path="/login" element={<PublicRoute><LoginPage /></PublicRoute>} />
        <Route path="/chat" element={<StudentRoute studentOnly><div>CHAT PAGE</div></StudentRoute>} />
        <Route path="/student/dashboard" element={<StudentRoute><div>STUDENT DASHBOARD</div></StudentRoute>} />
        <Route path="/student/classes/:classId" element={<StudentRoute><div>CLASS PAGE</div></StudentRoute>} />
        <Route path="/teacher/dashboard" element={<TeacherRoute><div>TEACHER DASHBOARD</div></TeacherRoute>} />
        <Route path="/admin" element={<AdminRoute><div>ADMIN DASHBOARD</div></AdminRoute>} />
        <Route path="/dashboard" element={<ProtectedRoute><div>MEMBER DASHBOARD</div></ProtectedRoute>} />
        <Route path="/no-access" element={<ProtectedRoute><NoAccessPage /></ProtectedRoute>} />
        <Route path="/before" element={<div>BEFORE PAGE</div>} />
      </Routes>
    </MemoryRouter>
  );
}

// A login function that, like the real one, leaves the user signed in: later renders of the guards see the new user.
function signInMock(role: Role) {
  const login: ReturnType<typeof vi.fn> = vi.fn(async () => {
    mockAuth({ role, login });
    return { access_token: "t", user_id: "u1", is_admin: role === "tenant_admin", roles: rolesOf(role) };
  });
  mockAuth({ role: null, login });
  return login;
}

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  paths.length = 0;
  window.localStorage.clear();
  vi.restoreAllMocks();
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
});

async function submitLogin(login: ReturnType<typeof vi.fn>) {
  await userEvent.type(screen.getByLabelText("Email Address"), "someone@example.test");
  await userEvent.type(screen.getByLabelText("Password"), "Password123!");
  await userEvent.click(screen.getByRole("button", { name: "Sign In" }));
  await waitFor(() => expect(login).toHaveBeenCalled());
}

describe("after a successful login (the login form decides)", () => {
  const cases: Array<[string, Role, string, string]> = [
    ["a student goes to the chat page", "student", "CHAT PAGE", "/chat"],
    ["a teacher still goes to the teacher dashboard", "teacher", "TEACHER DASHBOARD", "/teacher/dashboard"],
    ["a tenant admin still goes to the admin overview", "tenant_admin", "ADMIN DASHBOARD", "/admin"],
  ];
  for (const [name, role, text, path] of cases) {
    it(name, async () => {
      const login = signInMock(role);
      render(<Tree entries={["/login"]} />);
      await submitLogin(login);
      expect(await screen.findByText(text)).toBeTruthy();
      expect(screen.getByTestId("where").textContent).toBe(path);
    });
  }

  it("a student who was heading somewhere (a saved deep link) goes there, not to the chat page", async () => {
    const login = signInMock("student");
    render(<Tree entries={[{ pathname: "/login", state: { from: { pathname: "/student/classes/abc", search: "", hash: "" } } }]} />);
    await submitLogin(login);
    expect(await screen.findByText("CLASS PAGE")).toBeTruthy();
    expect(screen.queryByText("CHAT PAGE")).toBeNull();
  });

  it("a saved deep link that is not a path inside the app is ignored (the chat page)", async () => {
    const login = signInMock("student");
    render(<Tree entries={[{ pathname: "/login", state: { from: { pathname: "//evil.example/x", search: "", hash: "" } } }]} />);
    await submitLogin(login);
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
  });

  it("a teacher with a saved link still goes to the teacher dashboard (unchanged)", async () => {
    const login = signInMock("teacher");
    render(<Tree entries={[{ pathname: "/login", state: { from: { pathname: "/student/classes/abc", search: "", hash: "" } } }]} />);
    await submitLogin(login);
    expect(await screen.findByText("TEACHER DASHBOARD")).toBeTruthy();
  });
});

describe("visiting the login page while signed in (PublicRoute)", () => {
  const cases: Array<[string, Role, string]> = [
    ["a student goes to the chat page", "student", "CHAT PAGE"],
    ["a teacher goes to the teacher dashboard", "teacher", "TEACHER DASHBOARD"],
    ["a tenant admin goes to the admin overview", "tenant_admin", "ADMIN DASHBOARD"],
    ["a user with no role goes to the neutral no-access page (6b-15), not to the student dashboard", "none", "No access yet"],
  ];
  for (const [name, role, text] of cases) {
    it(name, async () => {
      mockAuth({ role });
      render(<Tree entries={["/login"]} />);
      expect(await screen.findByText(text)).toBeTruthy();
    });
  }

  it("a signed-in student with a saved deep link goes to that link", async () => {
    mockAuth({ role: "student" });
    render(<Tree entries={[{ pathname: "/login", state: { from: { pathname: "/student/classes/abc", search: "", hash: "" } } }]} />);
    expect(await screen.findByText("CLASS PAGE")).toBeTruthy();
  });
});

describe("opening the app root (/)", () => {
  it("a student is redirected to the chat page", async () => {
    mockAuth({ role: "student" });
    render(<Tree entries={["/"]} />);
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe("/chat");
  });

  it("the redirect replaces the entry: Back goes to the page before, and does not loop", async () => {
    mockAuth({ role: "student" });
    render(<Tree entries={["/before", "/"]} index={1} />);
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "go back" }));
    expect(await screen.findByText("BEFORE PAGE")).toBeTruthy();
    expect(screen.queryByText("CHAT PAGE")).toBeNull();
    expect(paths.filter((p) => p === "/chat").length).toBe(1);
  });

  it("a teacher and a tenant admin end where they always did (root, then login, then their page)", async () => {
    mockAuth({ role: "teacher" });
    const first = render(<Tree entries={["/"]} />);
    expect(await screen.findByText("TEACHER DASHBOARD")).toBeTruthy();
    expect(paths).not.toContain("/chat");
    first.unmount();
    paths.length = 0;
    mockAuth({ role: "tenant_admin" });
    render(<Tree entries={["/"]} />);
    expect(await screen.findByText("ADMIN DASHBOARD")).toBeTruthy();
    expect(paths).not.toContain("/chat");
  });

  it("signed out: / goes to the login page, as before", async () => {
    mockAuth({ role: null });
    render(<Tree entries={["/"]} />);
    expect(await screen.findByRole("button", { name: "Sign In" })).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe("/login");
  });

  it("while the session is still loading nothing is decided: a spinner, no redirect", async () => {
    mockAuth({ role: "student", loading: true });
    render(<Tree entries={["/"]} />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByTestId("where").textContent).toBe("/");
    expect(screen.queryByText("CHAT PAGE")).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign In" })).toBeNull();
  });
});

describe("guards keep their priority over the landing choice", () => {
  it("signed out at the chat page: to the login page first, with the chat page saved as the way back", async () => {
    mockAuth({ role: null });
    render(<Tree entries={["/chat"]} />);
    expect(await screen.findByRole("button", { name: "Sign In" })).toBeTruthy();
    expect(screen.queryByText("CHAT PAGE")).toBeNull();
  });

  it("signed out at the chat page, then signing in as a student returns to the chat page", async () => {
    const login = signInMock("student");
    render(<Tree entries={["/chat"]} />);
    await screen.findByRole("button", { name: "Sign In" });
    await submitLogin(login);
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe("/chat");
  });

  it("signed out at a student deep link, then signing in as a student returns to that link", async () => {
    const login = signInMock("student");
    render(<Tree entries={["/student/classes/abc"]} />);
    await screen.findByRole("button", { name: "Sign In" });
    await submitLogin(login);
    expect(await screen.findByText("CLASS PAGE")).toBeTruthy();
  });

  it("the session check comes first: while loading, the chat page route shows a spinner, not the page and not the login form", async () => {
    mockAuth({ role: "student", loading: true });
    render(<Tree entries={["/chat"]} />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByText("CHAT PAGE")).toBeNull();
    expect(screen.queryByRole("button", { name: "Sign In" })).toBeNull();
    expect(screen.getByTestId("where").textContent).toBe("/chat");
  });

  it("the role check is not bypassed: a teacher or an admin at /chat sees the existing not-allowed page, not the chat and not a redirect", async () => {
    mockAuth({ role: "teacher" });
    const first = render(<Tree entries={["/chat"]} />);
    expect(await screen.findByText("Student Access Required (403)")).toBeTruthy();
    expect(screen.queryByText("CHAT PAGE")).toBeNull();
    expect(screen.getByTestId("where").textContent).toBe("/chat");
    first.unmount();
    mockAuth({ role: "tenant_admin" });
    render(<Tree entries={["/chat"]} />);
    expect(await screen.findByText("Student Access Required (403)")).toBeTruthy();
    expect(screen.queryByText("CHAT PAGE")).toBeNull();
  });

  it("a student reaches the chat page; the other student pages are still open to them", async () => {
    mockAuth({ role: "student" });
    render(<Tree entries={["/chat"]} />);
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
    cleanup();
    render(<Tree entries={["/student/dashboard"]} />);
    expect(await screen.findByText("STUDENT DASHBOARD")).toBeTruthy();
  });

  it("the student pages (not the chat page) still let a tenant admin in, as before", async () => {
    mockAuth({ role: "tenant_admin" });
    render(<Tree entries={["/student/dashboard"]} />);
    expect(await screen.findByText("STUDENT DASHBOARD")).toBeTruthy();
  });
});

describe("no redirect loop between the chat page and the student workspace", () => {
  it("the student workspace does not send a student back to the chat page, and the chat page does not send them away", async () => {
    mockAuth({ role: "student" });
    render(<Tree entries={["/student/dashboard"]} />);
    await screen.findByText("STUDENT DASHBOARD");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(new Set(paths)).toEqual(new Set(["/student/dashboard"]));
  });
});

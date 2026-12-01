// Fix 6b-6b. The screenshot: a student logged in on a tab where a teacher had just logged out, and landed on /teacher/dashboard.
// Cause: logout empties the session, the teacher page's guard then redirects to /login and SAVES the page as state.from, and the
// next login in the same tab followed that link for a student without asking whether a student may open it.
// These tests use the real AuthProvider, the real guards and the real login form; only the HTTP calls are faked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { Link, MemoryRouter, Routes, Route, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "@/features/auth/AuthContext";
import { LoginPage } from "@/features/auth/LoginPage";
import { PublicRoute, StudentRoute, TeacherRoute, AdminRoute } from "@/features/auth/guards";
import { getAccessToken, setAccessToken } from "@/api/client";
import { authApi } from "@/api/auth";
import { CONSOLE_METHODS } from "@/features/chat/__tests__/pageHarness";

vi.mock("@/features/branding", () => ({
  useBranding: () => ({
    branding: { tenant_id: "t1", name: "Acme", display_name: "Acme", logo_url: null, favicon_url: null, footer_text: "" },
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

type Role = "student" | "teacher" | "tenant_admin";

function fakeToken(role: Role): string {
  const payload = { sub: "u1", tenant_id: "t1", email: `${role}@example.test`, roles: [role], is_admin: role === "tenant_admin", exp: 4102444800 };
  return `h.${btoa(JSON.stringify(payload))}.s`;
}

let nextRole: Role = "student";
function fakeHttp() {
  vi.spyOn(authApi, "refresh").mockRejectedValue(new Error("no session"));
  vi.spyOn(authApi, "login").mockImplementation((async () => {
    const token = fakeToken(nextRole);
    setAccessToken(token);
    return { access_token: token, user_id: "u1", is_admin: nextRole === "tenant_admin", roles: [nextRole] };
  }) as never);
  vi.spyOn(authApi, "logout").mockImplementation(async () => {
    setAccessToken(null);
  });
}

const LogoutButton: React.FC = () => {
  const { logout } = useAuth();
  return (
    <button type="button" onClick={() => void logout()}>
      log out
    </button>
  );
};
const Where: React.FC = () => <div data-testid="where">{useLocation().pathname}</div>;

function App({ start }: { start: string }) {
  const client = new QueryClient();
  return (
    <QueryClientProvider client={client}>
      <AuthProvider>
        <MemoryRouter initialEntries={[start]} future={ROUTER_FUTURE}>
          <Where />
          <Link to="/student/schedule">open schedule</Link>
          <Routes>
            <Route path="/login" element={<PublicRoute><LoginPage /></PublicRoute>} />
            <Route path="/chat" element={<StudentRoute studentOnly><div>CHAT PAGE</div><LogoutButton /></StudentRoute>} />
            <Route path="/student/schedule" element={<StudentRoute><div>SCHEDULE PAGE</div><LogoutButton /></StudentRoute>} />
            <Route path="/teacher/dashboard" element={<TeacherRoute><div>TEACHER DASHBOARD</div><LogoutButton /></TeacherRoute>} />
            <Route path="/admin" element={<AdminRoute><div>ADMIN DASHBOARD</div><LogoutButton /></AdminRoute>} />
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
  spies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
  fakeHttp();
});
afterEach(() => {
  cleanup();
  setAccessToken(null);
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
});

async function signIn(role: Role) {
  nextRole = role;
  await userEvent.type(await screen.findByLabelText("Email Address"), "someone@example.test");
  await userEvent.type(screen.getByLabelText("Password"), "Password123!");
  await userEvent.click(screen.getByRole("button", { name: "Sign In" }));
}
async function signOut() {
  await userEvent.click(await screen.findByRole("button", { name: "log out" }));
  await screen.findByLabelText("Email Address");
  expect(getAccessToken()).toBeNull();
}

describe("a saved link does not survive a logout", () => {
  it("teacher logs out on the teacher page, then a student signs in in the same tab: the chat page, not the teacher page", async () => {
    render(<App start="/login" />);
    await signIn("teacher");
    expect(await screen.findByText("TEACHER DASHBOARD")).toBeTruthy();
    await signOut();
    await signIn("student");
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
    expect(screen.getByTestId("where").textContent).toBe("/chat");
    expect(screen.queryByText(/Faculty Access Required/)).toBeNull();
  });

  it("student logs out on a student page, then a teacher signs in: the teacher dashboard", async () => {
    render(<App start="/login" />);
    await signIn("student");
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
    await signOut();
    await signIn("teacher");
    expect(await screen.findByText("TEACHER DASHBOARD")).toBeTruthy();
  });

  it("a student who logs out on /student/schedule and signs in again lands on the chat page (no link left)", async () => {
    render(<App start="/student/schedule" />);
    await screen.findByLabelText("Email Address");
    await signIn("student");
    expect(await screen.findByText("SCHEDULE PAGE")).toBeTruthy(); // a visitor who was signed out still follows the link
    await signOut();
    await signIn("student");
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
  });

  it("a signed-out visitor who opened a student page and then signs in still goes there (the feature is kept)", async () => {
    render(<App start="/student/schedule" />);
    await signIn("student");
    expect(await screen.findByText("SCHEDULE PAGE")).toBeTruthy();
  });

  it("after a logout, a visitor who then opens a student page signed out is saved again and returns there after signing in", async () => {
    render(<App start="/login" />);
    await signIn("student");
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
    await signOut();
    await userEvent.click(screen.getByRole("link", { name: "open schedule" }));
    await screen.findByLabelText("Email Address");
    await signIn("student");
    expect(await screen.findByText("SCHEDULE PAGE")).toBeTruthy();
  });

  it("an expired session (no logout) on a teacher page, then a student signs in: the role check sends them to the chat page", async () => {
    render(<App start="/teacher/dashboard" />);
    await signIn("student");
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/Faculty Access Required/)).toBeNull());
  });
});

// Opening /login while a session already exists (the app boots from the refresh cookie), with a saved link in the history entry.
function Booted({ role, from }: { role: Role; from: unknown }) {
  vi.spyOn(authApi, "refresh").mockImplementation(async () => {
    const token = fakeToken(role);
    setAccessToken(token);
    return { access_token: token };
  });
  const client = new QueryClient();
  return (
    <QueryClientProvider client={client}>
      <AuthProvider>
        <MemoryRouter initialEntries={[{ pathname: "/login", state: { from } }]} future={ROUTER_FUTURE}>
          <Where />
          <Routes>
            <Route path="/login" element={<PublicRoute><LoginPage /></PublicRoute>} />
            <Route path="/chat" element={<StudentRoute studentOnly><div>CHAT PAGE</div></StudentRoute>} />
            <Route path="/student/schedule" element={<StudentRoute><div>SCHEDULE PAGE</div></StudentRoute>} />
            <Route path="/teacher/dashboard" element={<TeacherRoute><div>TEACHER DASHBOARD</div></TeacherRoute>} />
            <Route path="/admin" element={<AdminRoute><div>ADMIN DASHBOARD</div></AdminRoute>} />
            <Route path="/admin/users" element={<AdminRoute><div>ADMIN USERS</div></AdminRoute>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
const link = (pathname: string, search = "") => ({ pathname, search, hash: "" });

describe("a signed-in user opening /login with a saved link (PublicRoute uses the same rule)", () => {
  it("a student with a saved teacher link goes to the chat page", async () => {
    render(<Booted role="student" from={link("/teacher/dashboard")} />);
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
    expect(screen.queryByText(/Faculty Access Required/)).toBeNull();
  });
  it("a student with a saved admin link goes to the chat page", async () => {
    render(<Booted role="student" from={link("/admin/users")} />);
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
  });
  it("a student with a saved student link keeps it", async () => {
    render(<Booted role="student" from={link("/student/schedule")} />);
    expect(await screen.findByText("SCHEDULE PAGE")).toBeTruthy();
  });
  it("a student with a saved chat link with a query keeps it", async () => {
    render(<Booted role="student" from={link("/chat", "?class=1")} />);
    expect(await screen.findByText("CHAT PAGE")).toBeTruthy();
  });
  it("a teacher ignores a saved link (teacher dashboard)", async () => {
    render(<Booted role="teacher" from={link("/student/schedule")} />);
    expect(await screen.findByText("TEACHER DASHBOARD")).toBeTruthy();
  });
  it("a tenant admin ignores a saved link (admin overview)", async () => {
    render(<Booted role="tenant_admin" from={link("/admin/users")} />);
    expect(await screen.findByText("ADMIN DASHBOARD")).toBeTruthy();
  });
});

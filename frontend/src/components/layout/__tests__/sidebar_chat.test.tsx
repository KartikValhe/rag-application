// Step 6b-6: the sidebar item of the chat page. Students only, and the first item of the student navigation.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import * as AuthContextModule from "@/features/auth/AuthContext";
import { Sidebar } from "../Sidebar";

vi.mock("@/features/branding", () => ({
  useBranding: () => ({
    branding: { tenant_id: "t1", name: "Acme", display_name: "Acme", logo_url: null, favicon_url: null, footer_text: "" },
    isLoading: false,
    isCustomTheme: false,
    tenantSlug: "acme",
    refreshBranding: vi.fn(),
  }),
}));

function renderSidebar(roles: string[], permissions: string[], path = "/student/dashboard") {
  vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
    user: { id: "u1", isAdmin: roles.includes("tenant_admin"), roles, permissions, email: "a@example.test" },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
  } as never);
  render(
    <MemoryRouter initialEntries={[path]}>
      <Sidebar isCollapsed={false} onToggleCollapse={vi.fn()} isMobileOpen={false} onCloseMobile={vi.fn()} />
    </MemoryRouter>,
  );
  // The sidebar is drawn twice (phone drawer and desktop column); the first navigation is enough.
  const nav = screen.getAllByRole("navigation", { name: "Sidebar Navigation" })[0];
  return within(nav).queryAllByRole("link");
}

beforeEach(() => {
  vi.restoreAllMocks();
});
afterEach(() => cleanup());

describe("chat item in the sidebar", () => {
  it("a student sees it, and it is the first item", () => {
    const links = renderSidebar(["student"], ["chat:use", "timetable:view"]);
    expect(links[0].getAttribute("href")).toBe("/chat");
    expect(links[0].textContent).toContain("Study Assistant");
    // 6b-14 (deliberate change): the student portal got a last item, Settings. The chat item is still first, the other three are unchanged.
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/chat", "/student/dashboard", "/student/classes", "/student/schedule", "/student/settings"]);
  });

  it("it is marked as the current page on the chat page", () => {
    const links = renderSidebar(["student"], ["chat:use"], "/chat");
    expect(links[0].className).toMatch(/text-primary/);
  });

  it("a teacher does not see it", () => {
    const links = renderSidebar(["teacher"], ["chat:use", "document:view", "timetable:manage"]);
    expect(links.map((l) => l.getAttribute("href"))).not.toContain("/chat");
  });

  it("a tenant admin does not see it", () => {
    const links = renderSidebar(["tenant_admin"], ["*"]);
    expect(links.map((l) => l.getAttribute("href"))).not.toContain("/chat");
  });

  it("a student whose role has lost the chat permission does not see it (the item is gated like the others)", () => {
    const links = renderSidebar(["student"], ["timetable:view"]);
    expect(links.map((l) => l.getAttribute("href"))).not.toContain("/chat");
    expect(links.map((l) => l.getAttribute("href"))).toContain("/student/dashboard");
  });
});

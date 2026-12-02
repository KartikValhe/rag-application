// Step 6b-12a: the sidebar item "Try the assistant" for teachers and tenant admins, and nobody else.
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

function renderSidebar(roles: string[], permissions: string[], path = "/teacher/dashboard") {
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
  const nav = screen.getAllByRole("navigation", { name: "Sidebar Navigation" })[0];
  return within(nav).queryAllByRole("link");
}
const hrefs = (links: HTMLElement[]) => links.map((l) => l.getAttribute("href"));

beforeEach(() => {
  vi.restoreAllMocks();
});
afterEach(() => cleanup());

describe("the preview item in the sidebar", () => {
  it("a teacher sees 'Try the assistant' linking to the preview, and not 'Study Assistant'", () => {
    const links = renderSidebar(["teacher"], ["chat:use", "document:view", "timetable:manage"]);
    const item = links.find((l) => l.getAttribute("href") === "/preview/chat");
    expect(item?.textContent).toContain("Try the assistant");
    expect(hrefs(links)).not.toContain("/chat");
    expect(links.some((l) => l.textContent?.includes("Study Assistant"))).toBe(false);
  });

  it("a tenant admin sees it, and not the student chat", () => {
    const links = renderSidebar(["tenant_admin"], ["*"], "/admin");
    expect(links.find((l) => l.getAttribute("href") === "/preview/chat")?.textContent).toContain("Try the assistant");
    expect(hrefs(links)).not.toContain("/chat");
  });

  it("a student never sees the preview item and keeps 'Study Assistant' as the first item", () => {
    const links = renderSidebar(["student"], ["chat:use", "timetable:view"], "/chat");
    expect(hrefs(links)).not.toContain("/preview/chat");
    expect(links.some((l) => l.textContent?.includes("Try the assistant"))).toBe(false);
    expect(links[0].getAttribute("href")).toBe("/chat");
    expect(links[0].textContent).toContain("Study Assistant");
  });

  it("a teacher whose role lost the chat permission does not see it", () => {
    const links = renderSidebar(["teacher"], ["document:view"]);
    expect(hrefs(links)).not.toContain("/preview/chat");
  });

  it("the item is marked as the current page on the preview", () => {
    const links = renderSidebar(["teacher"], ["chat:use"], "/preview/chat");
    const item = links.find((l) => l.getAttribute("href") === "/preview/chat");
    expect(item?.className).toMatch(/text-primary/);
  });

  it("a user with no role sees neither item", () => {
    const links = renderSidebar([], ["chat:use"], "/dashboard");
    expect(hrefs(links)).not.toContain("/preview/chat");
    expect(hrefs(links)).not.toContain("/chat");
  });
});

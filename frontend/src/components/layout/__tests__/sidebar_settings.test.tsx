// Step 6b-14: the "Settings" item, last in the student, teacher and tenant admin portals, and nowhere else.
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

function renderSidebar(roles: string[], permissions: string[], path = "/chat") {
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
const SETTINGS = ["/student/settings", "/teacher/settings", "/admin/settings"];

beforeEach(() => {
  vi.restoreAllMocks();
});
afterEach(() => cleanup());

describe("the Settings item in the sidebar", () => {
  it("a student sees Settings as the last item, linking to the student settings and to no other", () => {
    const links = renderSidebar(["student"], ["chat:use", "timetable:view"]);
    const last = links[links.length - 1];
    expect(last.getAttribute("href")).toBe("/student/settings");
    expect(last.textContent).toContain("Settings");
    expect(hrefs(links).filter((h) => SETTINGS.includes(h ?? ""))).toEqual(["/student/settings"]);
    // The first item is still the study assistant.
    expect(links[0].getAttribute("href")).toBe("/chat");
  });

  it("a teacher sees Settings as the last item, linking to the teacher settings and to no other", () => {
    const links = renderSidebar(["teacher"], ["chat:use", "document:view", "timetable:manage"], "/teacher/dashboard");
    const last = links[links.length - 1];
    expect(last.getAttribute("href")).toBe("/teacher/settings");
    expect(last.textContent).toContain("Settings");
    expect(hrefs(links).filter((h) => SETTINGS.includes(h ?? ""))).toEqual(["/teacher/settings"]);
  });

  it("a tenant admin sees Settings as the last item, linking to the admin settings and to no other", () => {
    const links = renderSidebar(["tenant_admin"], ["*"], "/admin");
    const last = links[links.length - 1];
    expect(last.getAttribute("href")).toBe("/admin/settings");
    expect(last.textContent).toContain("Settings");
    expect(hrefs(links).filter((h) => SETTINGS.includes(h ?? ""))).toEqual(["/admin/settings"]);
  });

  it("a user with two roles sees the item of each portal, each last in its own section", () => {
    const links = renderSidebar(["student", "teacher"], ["chat:use"], "/teacher/dashboard");
    const list = hrefs(links);
    expect(list.filter((h) => SETTINGS.includes(h ?? "")).sort()).toEqual(["/student/settings", "/teacher/settings"]);
    expect(list.indexOf("/teacher/settings")).toBeLessThan(list.indexOf("/student/settings"));
    expect(list[list.length - 1]).toBe("/student/settings");
    expect(list[list.indexOf("/teacher/settings") + 1]).not.toBe("/teacher/settings");
  });

  it("a role without the chat permission has no Settings item (the page would have no section)", () => {
    for (const [roles, path] of [[["student"], "/student/dashboard"], [["teacher"], "/teacher/dashboard"]] as const) {
      cleanup();
      const links = renderSidebar([...roles], ["document:view"], path);
      expect(hrefs(links).filter((h) => SETTINGS.includes(h ?? ""))).toEqual([]);
      expect(links.some((l) => l.textContent?.trim() === "Settings")).toBe(false);
    }
  });

  it("a user with no role sees no Settings item", () => {
    const links = renderSidebar([], ["chat:use"], "/dashboard");
    expect(hrefs(links).filter((h) => SETTINGS.includes(h ?? ""))).toEqual([]);
  });

  it("a student never sees the teacher or admin settings, a teacher never the student or admin ones", () => {
    const student = hrefs(renderSidebar(["student"], ["chat:use"]));
    expect(student).not.toContain("/teacher/settings");
    expect(student).not.toContain("/admin/settings");
    cleanup();
    const teacher = hrefs(renderSidebar(["teacher"], ["chat:use"], "/teacher/dashboard"));
    expect(teacher).not.toContain("/student/settings");
    expect(teacher).not.toContain("/admin/settings");
  });
});

// Users Directory (/admin): Activate / Deactivate / Delete with a confirmation for each.
// No timers and no sleeps: every wait is a findBy / waitFor on something the page must show.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as AuthContextModule from "@/features/auth/AuthContext";
import { adminApi } from "@/api/admin";
import { timetableApi } from "@/features/timetable/api/timetableApi";
import { rolesApi } from "@/features/roles/api/rolesApi";
import { AdminDashboardPage } from "@/features/admin/AdminDashboardPage";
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

const FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true } as const;
const ME = "u-me";
type Row = { id: string; email: string; full_name: string; is_admin: boolean; status: string; created_at: string };
const row = (id: string, full_name: string, status: string, is_admin = false): Row => ({
  id,
  email: `${id}@example.test`,
  full_name,
  is_admin,
  status,
  created_at: "2026-01-01T00:00:00Z",
});

const ME_ROW = row(ME, "Me Myself", "active", true);
const ACTIVE = row("u-act", "Ann Active", "active");
const OFF = row("u-off", "Dan Deactivated", "deactivated");
const PENDING = row("u-pen", "Pat Pending", "pending");
const OTHER_ADMIN = row("u-adm", "Ada Admin", "active", true);

/** The "server": a mutable list the mocked list call answers from. */
let server: Row[] = [];
let spies: Array<ReturnType<typeof vi.spyOn>> = [];

function mockAuth(opts: { permissions?: string[]; isAdmin?: boolean } = {}) {
  const isAdmin = opts.isAdmin ?? true;
  vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
    user: { id: ME, isAdmin, roles: isAdmin ? ["tenant_admin"] : ["teacher"], permissions: opts.permissions ?? (isAdmin ? ["*"] : []), email: "me@example.test" },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
  } as never);
}

function arrange(rows: Row[]) {
  server = rows.map((r) => ({ ...r }));
  vi.spyOn(adminApi, "listUsers").mockImplementation(async () => ({ items: server.map((r) => ({ ...r })), total: server.length }) as never);
  vi.spyOn(adminApi, "getRegistrationMode").mockResolvedValue({ registration_mode: "open" });
  vi.spyOn(adminApi, "listPendingApprovals").mockResolvedValue({ items: [], total: 0 } as never);
  vi.spyOn(rolesApi, "listPermissions").mockResolvedValue([] as never);
  vi.spyOn(timetableApi, "getMyNextLecture").mockResolvedValue({ status: "ok", message: "", current_lecture: null, next_lecture: null, tenant_timezone: "UTC" } as never);
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/admin"]} future={FUTURE}>
        <Routes>
          <Route path="/admin" element={<AdminDashboardPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  spies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
  mockAuth();
});
afterEach(() => {
  cleanup();
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
});

/** The table renders both a phone card list and a desktop table (CSS picks one), so every action exists twice. */
const buttons = (name: string) => screen.queryAllByRole("button", { name });
const labelsFor = (who: string) =>
  screen
    .queryAllByRole("button")
    .map((b) => b.getAttribute("aria-label") ?? "")
    .filter((l) => l.endsWith(who));

async function ready(name: string) {
  await screen.findAllByText(name);
}

describe("which actions each status gets", () => {
  it("active: Deactivate and Delete, nothing else", async () => {
    arrange([ME_ROW, ACTIVE]);
    renderPage();
    await ready("Ann Active");
    expect(labelsFor("Ann Active").sort()).toEqual(["Deactivate Ann Active", "Deactivate Ann Active", "Delete Ann Active", "Delete Ann Active"]);
  });

  it("deactivated: Activate and Delete, no Deactivate (the old empty Actions cell is gone)", async () => {
    arrange([ME_ROW, OFF]);
    renderPage();
    await ready("Dan Deactivated");
    expect(labelsFor("Dan Deactivated").sort()).toEqual(["Activate Dan Deactivated", "Activate Dan Deactivated", "Delete Dan Deactivated", "Delete Dan Deactivated"]);
  });

  it("pending: no lifecycle button (unchanged from before)", async () => {
    arrange([ME_ROW, PENDING]);
    renderPage();
    await ready("Pat Pending");
    expect(labelsFor("Pat Pending")).toEqual([]);
  });

  it("another admin is not hidden: an active admin row can be deactivated or deleted (the backend guards the last one)", async () => {
    arrange([ME_ROW, OTHER_ADMIN]);
    renderPage();
    await ready("Ada Admin");
    expect(buttons("Deactivate Ada Admin")).toHaveLength(2);
    expect(buttons("Delete Ada Admin")).toHaveLength(2);
  });

  it("the signed-in admin's own row has no Deactivate and no Delete", async () => {
    arrange([ME_ROW, ACTIVE]);
    renderPage();
    await ready("Me Myself");
    expect(labelsFor("Me Myself")).toEqual([]);
  });

  it("a row that comes back as deleted is not listed", async () => {
    arrange([ME_ROW, row("u-del", "Gone Person", "deleted"), ACTIVE]);
    renderPage();
    await ready("Ann Active");
    expect(screen.queryAllByText("Gone Person")).toHaveLength(0);
    expect(labelsFor("Gone Person")).toEqual([]);
  });

  it("the list asks the server without a status filter, so deleted users stay hidden by the backend", async () => {
    arrange([ME_ROW, ACTIVE]);
    renderPage();
    await ready("Ann Active");
    const call = vi.mocked(adminApi.listUsers).mock.calls[0]?.[0] ?? {};
    expect(call).not.toHaveProperty("status_filter");
  });
});

describe("permission: only through the permission component", () => {
  it("a user without user:manage sees no lifecycle action", async () => {
    mockAuth({ isAdmin: false, permissions: ["chat:use"] });
    arrange([ME_ROW, ACTIVE, OFF]);
    renderPage();
    await ready("Ann Active");
    expect(labelsFor("Ann Active")).toEqual([]);
    expect(labelsFor("Dan Deactivated")).toEqual([]);
  });

  it("a non-admin who holds user:manage does see them", async () => {
    mockAuth({ isAdmin: false, permissions: ["user:manage"] });
    arrange([ME_ROW, ACTIVE]);
    renderPage();
    await ready("Ann Active");
    expect(buttons("Delete Ann Active")).toHaveLength(2);
  });
});

describe("confirmation dialogs", () => {
  it("Delete: plain permanent warning, nothing is sent until Confirm", async () => {
    arrange([ME_ROW, ACTIVE]);
    const del = vi.spyOn(adminApi, "deleteUser").mockResolvedValue(undefined);
    renderPage();
    await ready("Ann Active");
    await userEvent.click(buttons("Delete Ann Active")[0]);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/permanent/i)).toBeTruthy();
    expect(within(dialog).getByText(/can no longer log in/i)).toBeTruthy();
    expect(within(dialog).getByText(/Ann Active/)).toBeTruthy();
    expect(del).not.toHaveBeenCalled();
    // Cancel leaves everything as it was.
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(del).not.toHaveBeenCalled();
  });

  it("Deactivate: says the person is logged out and cannot sign in until activated again", async () => {
    arrange([ME_ROW, ACTIVE]);
    const off = vi.spyOn(adminApi, "deactivateUser").mockResolvedValue({ ...ACTIVE, status: "deactivated" } as never);
    renderPage();
    await ready("Ann Active");
    await userEvent.click(buttons("Deactivate Ann Active")[0]);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/logged out/i)).toBeTruthy();
    expect(within(dialog).getByText(/until (they are|you) activate/i)).toBeTruthy();
    expect(off).not.toHaveBeenCalled();
  });

  it("Activate: says the person can sign in again", async () => {
    arrange([ME_ROW, OFF]);
    const on = vi.spyOn(adminApi, "activateUser").mockResolvedValue({ ...OFF, status: "active" } as never);
    renderPage();
    await ready("Dan Deactivated");
    await userEvent.click(buttons("Activate Dan Deactivated")[0]);
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/can sign in again/i)).toBeTruthy();
    expect(on).not.toHaveBeenCalled();
  });

  it("Delete and Deactivate confirm with the danger style; Activate does not", async () => {
    arrange([ME_ROW, ACTIVE, OFF]);
    renderPage();
    await ready("Ann Active");
    await userEvent.click(buttons("Delete Ann Active")[0]);
    let dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Delete user" }).className).toContain("btn-danger");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await userEvent.click(buttons("Deactivate Ann Active")[0]);
    dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Deactivate user" }).className).toContain("btn-danger");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await userEvent.click(buttons("Activate Dan Deactivated")[0]);
    dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Activate user" }).className).not.toContain("btn-danger");
  });
});

describe("after a confirmed action", () => {
  it("Delete: calls the API for that id, refreshes the list, shows a success message and leaves no stale row", async () => {
    arrange([ME_ROW, ACTIVE, OFF]);
    const del = vi.spyOn(adminApi, "deleteUser").mockImplementation(async (id: string) => {
      server = server.filter((r) => r.id !== id);
    });
    renderPage();
    await ready("Ann Active");
    const listCallsBefore = vi.mocked(adminApi.listUsers).mock.calls.length;
    await userEvent.click(buttons("Delete Ann Active")[0]);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete user" }));
    await waitFor(() => expect(screen.queryAllByText("Ann Active")).toHaveLength(0));
    expect(del).toHaveBeenCalledTimes(1);
    expect(del.mock.calls[0][0]).toBe("u-act");
    expect(vi.mocked(adminApi.listUsers).mock.calls.length).toBeGreaterThan(listCallsBefore);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await screen.findByText(/user deleted/i)).toBeTruthy();
    // The other rows and the tab count follow the list.
    expect(screen.queryAllByText("Dan Deactivated").length).toBeGreaterThan(0);
    expect(screen.getByText(/Users Directory \(2\)/)).toBeTruthy();
  });

  it("Delete: the row is gone at once even if the refresh has not answered yet", async () => {
    arrange([ME_ROW, ACTIVE]);
    vi.spyOn(adminApi, "deleteUser").mockResolvedValue(undefined);
    renderPage();
    await ready("Ann Active");
    // From now on the list call never answers, so only the cache can remove the row.
    vi.mocked(adminApi.listUsers).mockImplementation(() => new Promise(() => undefined));
    await userEvent.click(buttons("Delete Ann Active")[0]);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete user" }));
    await waitFor(() => expect(screen.queryAllByText("Ann Active")).toHaveLength(0));
  });

  it("Deactivate: calls PATCH for that id, then the row offers Activate", async () => {
    arrange([ME_ROW, ACTIVE]);
    const off = vi.spyOn(adminApi, "deactivateUser").mockImplementation(async (id: string) => {
      server = server.map((r) => (r.id === id ? { ...r, status: "deactivated" } : r));
      return { ...ACTIVE, status: "deactivated" } as never;
    });
    renderPage();
    await ready("Ann Active");
    await userEvent.click(buttons("Deactivate Ann Active")[0]);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Deactivate user" }));
    expect(await screen.findByText(/user deactivated/i)).toBeTruthy();
    expect(off.mock.calls[0][0]).toBe("u-act");
    await waitFor(() => expect(buttons("Activate Ann Active")).toHaveLength(2));
    expect(buttons("Deactivate Ann Active")).toHaveLength(0);
  });

  it("Activate: calls POST for that id, then the row offers Deactivate", async () => {
    arrange([ME_ROW, OFF]);
    const on = vi.spyOn(adminApi, "activateUser").mockImplementation(async (id: string) => {
      server = server.map((r) => (r.id === id ? { ...r, status: "active" } : r));
      return { ...OFF, status: "active" } as never;
    });
    renderPage();
    await ready("Dan Deactivated");
    await userEvent.click(buttons("Activate Dan Deactivated")[0]);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Activate user" }));
    expect(await screen.findByText(/user activated/i)).toBeTruthy();
    expect(on.mock.calls[0][0]).toBe("u-off");
    await waitFor(() => expect(buttons("Deactivate Dan Deactivated")).toHaveLength(2));
    expect(buttons("Activate Dan Deactivated")).toHaveLength(0);
  });
});

describe("when the backend refuses", () => {
  const refusal = (status: number, code: string) => ({ isAxiosError: true, response: { status, data: { detail: { code, message: "RAW SERVER TEXT" } } } });

  it("last_admin_protection: the error-table message shows inside the dialog, the dialog stays and the row stays", async () => {
    arrange([ME_ROW, OTHER_ADMIN]);
    vi.spyOn(adminApi, "deactivateUser").mockRejectedValue(refusal(400, "last_admin_protection"));
    renderPage();
    await ready("Ada Admin");
    await userEvent.click(buttons("Deactivate Ada Admin")[0]);
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Deactivate user" }));
    expect(await within(dialog).findByText(/last (active )?administrator/i)).toBeTruthy();
    expect(screen.queryByText(/RAW SERVER TEXT/)).toBeNull();
    expect(screen.queryByText(/user deactivated/i)).toBeNull();
    expect(screen.queryAllByText("Ada Admin").length).toBeGreaterThan(0);
  });

  it("user_not_found on Delete: friendly message, and the list is refreshed so the stale row can go", async () => {
    arrange([ME_ROW, ACTIVE]);
    vi.spyOn(adminApi, "deleteUser").mockImplementation(async (id: string) => {
      server = server.filter((r) => r.id !== id); // somebody else deleted it first
      throw refusal(404, "user_not_found");
    });
    renderPage();
    await ready("Ann Active");
    await userEvent.click(buttons("Delete Ann Active")[0]);
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete user" }));
    expect(await within(dialog).findByText(/could not find that user/i)).toBeTruthy();
    await waitFor(() => expect(screen.queryAllByText("Ann Active")).toHaveLength(0));
  });

  it("an error is cleared when the dialog is closed and opened again", async () => {
    arrange([ME_ROW, ACTIVE]);
    vi.spyOn(adminApi, "deleteUser").mockRejectedValue(refusal(409, "user_already_deleted"));
    renderPage();
    await ready("Ann Active");
    await userEvent.click(buttons("Delete Ann Active")[0]);
    let dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete user" }));
    await within(dialog).findByText(/already deleted/i);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await userEvent.click(buttons("Delete Ann Active")[0]);
    dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).queryByText(/already deleted/i)).toBeNull();
  });
});

describe("mobile first: visible, touchable, central theme", () => {
  it("every action button is a real button with a 44px target, no hover-only or hidden class, no inline style", async () => {
    arrange([ME_ROW, ACTIVE, OFF]);
    renderPage();
    await ready("Ann Active");
    const all = [...buttons("Deactivate Ann Active"), ...buttons("Delete Ann Active"), ...buttons("Activate Dan Deactivated"), ...buttons("Delete Dan Deactivated")];
    expect(all).toHaveLength(8);
    for (const b of all) {
      expect(b.className).toContain("min-h-[44px]");
      expect(b.className).not.toMatch(/(^|\s)(hidden|invisible|opacity-0|group-hover:|sr-only)/);
      expect(b.hasAttribute("style")).toBe(false);
      // No ancestor up to the card hides the button either.
      for (let el: HTMLElement | null = b; el && el !== document.body; el = el.parentElement) {
        expect(el.className).not.toMatch(/(^|\s)(invisible|opacity-0)(\s|$)/);
      }
    }
  });

  it("Delete is the danger style", async () => {
    arrange([ME_ROW, ACTIVE]);
    renderPage();
    await ready("Ann Active");
    for (const b of buttons("Delete Ann Active")) expect(b.className).toContain("btn-danger");
  });

  it("the actions wrap and never force a sideways scroll on a phone", async () => {
    arrange([ME_ROW, ACTIVE]);
    renderPage();
    await ready("Ann Active");
    const group = buttons("Delete Ann Active")[0].parentElement as HTMLElement;
    expect(group.className).toMatch(/flex-wrap|flex-col/);
    expect(group.className).not.toMatch(/overflow-x-(auto|scroll)|whitespace-nowrap/);
  });
});

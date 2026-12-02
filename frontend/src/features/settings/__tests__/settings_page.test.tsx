// Step 6b-14: the shared Settings page, inside each portal's own layout. Vitest and jsdom.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import * as AuthContextModule from "@/features/auth/AuthContext";
import { SettingsPage } from "../SettingsPage";
import { resetLanguageStore } from "@/features/chat/i18n/languageStore";
import { useChatLabels } from "@/features/chat/i18n/useChatLabels";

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
  useTheme: () => ({ theme: "light", setTheme: vi.fn(), resolvedTheme: "light", tenantSlug: "acme" }),
}));

function Probe() {
  const { language, t } = useChatLabels();
  return <p data-testid="probe">{`${language}:${t("composer.send")}`}</p>;
}

function mount(roles: string[], permissions: string[], path: string) {
  vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
    user: { id: "u1", isAdmin: roles.includes("tenant_admin"), roles, permissions, email: "a@example.test" },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
  } as never);
  return render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <SettingsPage />
      <Probe />
    </MemoryRouter>,
  );
}

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.spyOn(window.navigator, "language", "get").mockReturnValue("en-US");
  resetLanguageStore();
  consoleSpies = (["log", "warn", "error", "info", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

const CASES: Array<[string, string[], string[], string]> = [
  ["student", ["student"], ["chat:use"], "/student/settings"],
  ["teacher", ["teacher"], ["chat:use"], "/teacher/settings"],
  ["tenant admin", ["tenant_admin"], ["*"], "/admin/settings"],
];

describe.each(CASES)("the settings page of a %s", (_name, roles, permissions, path) => {
  it("has one h1 'Settings', one h2 'Chat language', one sentence, and the radio group labelled by that heading", () => {
    mount(roles, permissions, path);
    const h1 = screen.getAllByRole("heading", { level: 1 });
    expect(h1).toHaveLength(1);
    expect(h1[0].textContent).toBe("Settings");
    const h2 = screen.getAllByRole("heading", { level: 2 });
    expect(h2.map((h) => h.textContent)).toEqual(["Chat language"]);
    const group = screen.getByRole("radiogroup", { name: "Chat language" });
    expect(group.getAttribute("aria-labelledby")).toBe(h2[0].id);
    const section = h2[0].closest("section") as HTMLElement;
    expect(section.getAttribute("aria-labelledby")).toBe(h2[0].id);
    expect(section.querySelectorAll("p:not([role='status'])")).toHaveLength(1);
  });

  it("sits inside the portal's own layout: its navigation and one main landmark", () => {
    mount(roles, permissions, path);
    expect(screen.getAllByRole("navigation", { name: "Sidebar Navigation" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(within(screen.getByRole("main")).getByRole("radiogroup")).toBeTruthy();
  });

  it("offers English and Marathi, and a change applies at once, is announced politely and moves the chat labels", async () => {
    const user = userEvent.setup();
    mount(roles, permissions, path);
    expect(screen.getAllByRole("radio").map((r) => r.getAttribute("value"))).toEqual(["en", "mr"]);
    await user.click(screen.getByRole("radio", { name: "मराठी" }));
    expect(screen.getByTestId("probe").textContent).toMatch(/^mr:/);
    expect(window.localStorage.getItem("chat_ui_language")).toBe("mr");
    expect(window.localStorage.length).toBe(1);
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.textContent).toContain("मराठी");
    // The page text itself stays English.
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Settings");
  });

  it("a saved choice is still there after a reload (a fresh read of storage)", async () => {
    const user = userEvent.setup();
    const first = mount(roles, permissions, path);
    await user.click(screen.getByRole("radio", { name: "मराठी" }));
    first.unmount();
    cleanup();
    resetLanguageStore();
    mount(roles, permissions, path);
    expect(screen.getByRole("radio", { name: "मराठी", checked: true })).toBeTruthy();
    expect(screen.getByTestId("probe").textContent).toMatch(/^mr:/);
  });

  it("with the Marathi flag off only English is offered", () => {
    vi.stubEnv("VITE_CHAT_MARATHI_UI", "false");
    mount(roles, permissions, path);
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    expect(screen.getByRole("radio", { name: "English", checked: true })).toBeTruthy();
  });

  it("does not claim how answers are written (the contract has no answer-language setting) and has no other settings", () => {
    mount(roles, permissions, path);
    const main = screen.getByRole("main");
    expect(main.textContent).not.toMatch(/answer/i);
    expect(within(main).queryAllByRole("checkbox")).toHaveLength(0);
    expect(within(main).queryAllByRole("switch")).toHaveLength(0);
    expect(within(main).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(main).queryAllByRole("radiogroup")).toHaveLength(1);
    expect(main.textContent).not.toMatch(/password|theme|dark mode/i);
  });
});

describe("a user without the chat permission", () => {
  it("sees the page title and a plain line, and no language section", () => {
    mount(["student"], ["timetable:view"], "/student/settings");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Settings");
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Chat language" })).toBeNull();
    expect(screen.getByText("There are no settings for your account.")).toBeTruthy();
  });
});

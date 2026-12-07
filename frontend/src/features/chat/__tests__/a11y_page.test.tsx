// Step 6b-12c: accessibility facts of the chat page and of the shared components that the browser scan found wrong. Vitest and jsdom; the
// browser suite (flows k to p) proves the same on a real page, these keep them from slipping back between browser runs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadFailed } from "@/components/ui/LoadFailed";
import { Alert } from "@/components/ui/Alert";
import { Card, CardHeader, CardTitle } from "@/components/ui/Card";
import { ForbiddenState } from "@/components/layout/ForbiddenState";
import { BookOpen } from "lucide-react";
import { CONSOLE_METHODS, renderChatPage } from "./pageHarness";
import { en } from "../i18n/en";
import { mr } from "../i18n/mr";
import { resetLanguageStore, setUiLanguage } from "../i18n/languageStore";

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
  useTheme: () => ({ theme: "light", setTheme: vi.fn(), resolvedTheme: "light", tenantSlug: "acme" }),
}));

let consoleSpies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetLanguageStore();
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  // Only the two React Router future-flag warnings are let through, by name (the e2e console check does the same).
  for (const spy of consoleSpies) {
    const other = spy.mock.calls.filter((args) => !/React Router Future Flag Warning: (React Router will begin wrapping|Relative route resolution within Splat)/.test(String(args[0])));
    expect(other).toEqual([]);
  }
});

describe("the chat page: its h1 and its language", () => {
  it("has one h1, and it comes before the History column (also when History is open)", async () => {
    renderChatPage();
    const h1 = await screen.findByRole("heading", { level: 1, name: en["chat.title"] });
    await userEvent.click(await screen.findByRole("button", { name: en["history.open"] }));
    const history = await screen.findByTestId("history-panel");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    // the h1 is not inside the chat area (a phone hides that area when History is shown), and it comes first in the page
    expect(screen.getByTestId("chat-area").contains(h1)).toBe(false);
    expect(h1.compareDocumentPosition(history) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("marks the language of the chat labels: lang=en, and lang=mr when the chat language is Marathi", async () => {
    renderChatPage();
    const h1 = await screen.findByRole("heading", { level: 1, name: en["chat.title"] });
    expect(h1.closest("[lang]")?.getAttribute("lang")).toBe("en");
    act(() => setUiLanguage("mr"));
    const h1Mr = await screen.findByRole("heading", { level: 1, name: mr["chat.title"] });
    expect(h1Mr.closest("[lang]")?.getAttribute("lang")).toBe("mr");
    // the question box and the Send button are under the same lang
    expect(screen.getByLabelText(mr["aria.composer"]).closest("[lang]")?.getAttribute("lang")).toBe("mr");
    expect(screen.getByRole("button", { name: mr["composer.send"] }).closest("[lang]")?.getAttribute("lang")).toBe("mr");
  });
});

describe("the dialog carries the language of its text", () => {
  const base = { isOpen: true, title: "T", message: "M", onConfirm: () => undefined, onClose: () => undefined };
  it("a lang given to the confirm dialog is on the dialog element", () => {
    render(<ConfirmDialog {...base} alert lang="mr" />);
    expect(screen.getByRole("alertdialog").getAttribute("lang")).toBe("mr");
  });
  it("without a lang the dialog says nothing (it follows the page)", () => {
    render(<ConfirmDialog {...base} alert />);
    expect(screen.getByRole("alertdialog").hasAttribute("lang")).toBe(false);
  });
  it("its title is an h2, so it never skips a level below the page's h1", () => {
    render(<ConfirmDialog {...base} alert />);
    expect(screen.getByRole("heading", { level: 2, name: "T" })).toBeTruthy();
  });
});

describe("shared components keep the heading levels in order (the page has an h1, these are its next level)", () => {
  it("empty state, failed state and card title are h2", () => {
    render(
      <div>
        <EmptyState icon={BookOpen} title="Nothing here" />
        <LoadFailed title="Could not load" />
        <Card>
          <CardHeader>
            <CardTitle>Card</CardTitle>
          </CardHeader>
        </Card>
      </div>,
    );
    for (const name of ["Nothing here", "Could not load", "Card"]) expect(screen.getByRole("heading", { level: 2, name })).toBeTruthy();
  });
  it("an alert's title is bold text, not a heading (it has no place in the outline)", () => {
    render(<Alert variant="danger" title="Login Failed">text</Alert>);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getByText("Login Failed")).toBeTruthy();
  });
  it("the 403 page's title is the page's h1", () => {
    render(
      <MemoryRouter>
        <ForbiddenState title="Access Required (403)" />
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Access Required (403)" })).toBeTruthy();
  });
});

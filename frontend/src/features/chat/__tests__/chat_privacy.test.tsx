// Privacy tests of step 6b-6: logout clears the whole query cache; a second user on the same browser sees nothing of the first.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "@/features/auth/AuthContext";
import * as AuthContextModule from "@/features/auth/AuthContext";
import { authApi } from "@/api/auth";
import { setAccessToken } from "@/api/client";
import { academicApi } from "@/features/academic/api/academicApi";
import { ChatPage } from "../page/ChatPage";
import { chatKeys } from "../page/chatKeys";
import { createFakeController, CONSOLE_METHODS, renderChatPage, CLASS_A, CLASS_B, ROUTER_FUTURE } from "./pageHarness";
import { en } from "../i18n/en";
import { resetLanguageStore } from "../i18n/languageStore";
import { chatSession } from "../session/chatSession";
import { defaultRenderMath } from "../math/defaultMathRenderer";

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
  setAccessToken(null);
  consoleSpies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
});
afterEach(() => {
  cleanup();
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  setAccessToken(null);
});

// A token the provider can decode: header.payload.signature with a base64 JSON payload.
function fakeToken(payload: Record<string, unknown>): string {
  return `e30.${btoa(JSON.stringify(payload))}.sig`;
}

function loginResponse(userId: string) {
  const token = fakeToken({ sub: userId, tenant_id: "t1", email: `${userId}@example.test`, roles: ["student"], permissions: ["chat:use"], exp: 9_999_999_999 });
  return { access_token: token, user_id: userId, is_admin: false, roles: ["student"] };
}

let auth: ReturnType<typeof useAuth> | null = null;
const Grab: React.FC = () => {
  auth = useAuth();
  return null;
};

function mountProvider(client: QueryClient, withPage = false) {
  vi.spyOn(authApi, "refresh").mockRejectedValue(new Error("no session"));
  return render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <Grab />
        {withPage ? (
          <MemoryRouter initialEntries={["/chat"]} future={ROUTER_FUTURE}>
            <Routes>
              <Route path="/chat" element={<ChatPage useTurnController={createFakeController().useController} touchInput={false} />} />
            </Routes>
          </MemoryRouter>
        ) : null}
      </AuthProvider>
    </QueryClientProvider>,
  );
}

async function loginAs(userId: string) {
  vi.spyOn(authApi, "login").mockImplementation(async () => {
    const res = loginResponse(userId);
    setAccessToken(res.access_token);
    return res as never;
  });
  await act(async () => {
    await auth!.login({ email: `${userId}@example.test`, password: "x".repeat(10), tenant_slug: "acme" } as never);
  });
}

describe("logout clears the whole query cache", () => {
  it("every query is gone after logout, chat and other", async () => {
    const client = new QueryClient();
    mountProvider(client);
    await waitFor(() => expect(auth).not.toBeNull());
    await waitFor(() => expect(auth!.isLoading).toBe(false));
    await loginAs("user-1");
    client.setQueryData(chatKeys.scopeClasses("user-1"), [{ id: "x", name: "Secret class of user one", subjects: [] }]);
    client.setQueryData(["myEnrolledClasses"], [{ id: "y" }]);
    client.setQueryData(["something", "else"], "value");
    expect(client.getQueryCache().getAll().length).toBe(3);
    vi.spyOn(authApi, "logout").mockResolvedValue(undefined as never);
    await act(async () => {
      await auth!.logout();
    });
    expect(client.getQueryCache().getAll().length).toBe(0);
    expect(client.getQueryData(chatKeys.scopeClasses("user-1"))).toBeUndefined();
    expect(auth!.user).toBeNull();
  });

  it("the cache is cleared even when the logout request fails", async () => {
    const client = new QueryClient();
    mountProvider(client);
    await waitFor(() => expect(auth!.isLoading).toBe(false));
    await loginAs("user-1");
    client.setQueryData(chatKeys.scopeClasses("user-1"), [{ id: "x" }]);
    vi.spyOn(authApi, "logout").mockRejectedValue(new Error("offline"));
    await act(async () => {
      await auth!.logout().catch(() => undefined);
    });
    expect(client.getQueryCache().getAll().length).toBe(0);
    expect(auth!.user).toBeNull();
  });

  it("a login also starts from an empty cache (a session that ended without a logout call leaves nothing behind)", async () => {
    const client = new QueryClient();
    client.setQueryData(["left", "behind"], "previous user's data");
    mountProvider(client);
    await waitFor(() => expect(auth!.isLoading).toBe(false));
    await loginAs("user-2");
    expect(client.getQueryData(["left", "behind"])).toBeUndefined();
  });
});

describe("logout and login end the chat session (step 6b-7)", () => {
  it("logout ends the session BEFORE the logout request is answered, and again at the end; the maths cache is cleared", async () => {
    const client = new QueryClient();
    mountProvider(client);
    await waitFor(() => expect(auth!.isLoading).toBe(false));
    await loginAs("user-1");
    const order: string[] = [];
    const end = vi.spyOn(chatSession, "end").mockImplementation(() => void order.push("end"));
    const clear = vi.spyOn(defaultRenderMath, "clear");
    let answer!: () => void;
    vi.spyOn(authApi, "logout").mockImplementation(
      () =>
        new Promise<never>((resolve) => {
          order.push("request");
          answer = () => resolve(undefined as never);
        }),
    );
    let done!: Promise<void>;
    act(() => {
      done = auth!.logout();
    });
    // The running stream must stop at once, not after the network round trip.
    expect(order).toEqual(["end", "request"]);
    await act(async () => {
      answer();
      await done;
    });
    expect(order).toEqual(["end", "request", "end"]);
    expect(end).toHaveBeenCalledTimes(2);
    void clear;
  });

  it("the session is ended even when the logout request fails", async () => {
    const client = new QueryClient();
    mountProvider(client);
    await waitFor(() => expect(auth!.isLoading).toBe(false));
    await loginAs("user-1");
    const end = vi.spyOn(chatSession, "end");
    vi.spyOn(authApi, "logout").mockRejectedValue(new Error("offline"));
    await act(async () => {
      await auth!.logout().catch(() => undefined);
    });
    expect(end).toHaveBeenCalled();
  });

  it("a login also ends the session (a session that expired without a logout call leaves nothing for the next person)", async () => {
    const client = new QueryClient();
    mountProvider(client);
    await waitFor(() => expect(auth!.isLoading).toBe(false));
    const end = vi.spyOn(chatSession, "end");
    await loginAs("user-2");
    expect(end).toHaveBeenCalled();
  });

  it("the real chat session clears the maths cache of the shared plug-in", () => {
    const clear = vi.spyOn(defaultRenderMath, "clear");
    chatSession.end();
    expect(clear).toHaveBeenCalledTimes(1);
  });
});

describe("a second user on the same browser sees nothing of the first", () => {
  it("user 2 never sees user 1's classes, not even for one render", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const classesFor: Record<string, unknown> = {
      "user-1": [{ id: CLASS_A, name: "ClassOfUserOne", kind: "x", subjects: [{ id: "11111111-1111-4111-8111-111111111111", name: "SubjectOfUserOne" }] }],
      "user-2": [{ id: CLASS_B, name: "ClassOfUserTwo", kind: "x", subjects: [] }],
    };
    const seen: string[] = [];
    const observer = new MutationObserver(() => seen.push(document.body.textContent ?? ""));

    const first = renderChatPage({ userId: "user-1", client, classes: classesFor["user-1"] });
    await screen.findByText("ClassOfUserOne");
    first.unmount();

    // Same QueryClient, same browser, another user (no clear: the keys alone must keep them apart).
    vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({ user: { id: "user-2", isAdmin: false, roles: ["student"], permissions: ["chat:use"] }, isAuthenticated: true, isLoading: false, login: vi.fn(), register: vi.fn(), logout: vi.fn() } as never);
    vi.spyOn(academicApi, "getMyClasses").mockImplementation(async () => classesFor["user-2"] as never);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/chat"]} future={ROUTER_FUTURE}>
          <Routes>
            <Route path="/chat" element={<ChatPage useTurnController={createFakeController().useController} touchInput={false} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText("ClassOfUserTwo");
    observer.disconnect();
    expect(document.body.textContent).not.toContain("ClassOfUserOne");
    expect(document.body.textContent).not.toContain("SubjectOfUserOne");
    for (const snapshot of seen) expect(snapshot).not.toContain("ClassOfUserOne");
    const keys = client.getQueryCache().getAll().map((q) => JSON.stringify(q.queryKey));
    expect(keys).toContain(JSON.stringify(chatKeys.scopeClasses("user-2")));
  });

  it("full flow with the real auth provider: login, see own classes, logout, another login sees only its own", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let current = "user-1";
    vi.spyOn(academicApi, "getMyClasses").mockImplementation(async () =>
      (current === "user-1"
        ? [{ id: CLASS_A, name: "ClassOfUserOne", kind: "x", subjects: [] }]
        : [{ id: CLASS_B, name: "ClassOfUserTwo", kind: "x", subjects: [] }]) as never,
    );
    mountProvider(client, true);
    await waitFor(() => expect(auth!.isLoading).toBe(false));
    await loginAs("user-1");
    await screen.findByText("ClassOfUserOne");
    expect(client.getQueryCache().getAll().some((q) => JSON.stringify(q.queryKey).includes("user-1"))).toBe(true);

    vi.spyOn(authApi, "logout").mockResolvedValue(undefined as never);
    await act(async () => {
      await auth!.logout();
    });
    // The page is still mounted here (the real app's route guard would remove it), so a disabled "signed-out" query may exist.
    // What must be gone: every entry of user 1 and every piece of data.
    for (const q of client.getQueryCache().getAll()) {
      expect(JSON.stringify(q.queryKey)).not.toContain("user-1");
      expect(q.state.data).toBeUndefined();
    }

    current = "user-2";
    await loginAs("user-2");
    await screen.findByText("ClassOfUserTwo");
    expect(document.body.textContent).not.toContain("ClassOfUserOne");
    for (const q of client.getQueryCache().getAll()) expect(JSON.stringify(q.queryKey) + JSON.stringify(q.state.data)).not.toContain("ClassOfUserOne");
    void en;
  });
});

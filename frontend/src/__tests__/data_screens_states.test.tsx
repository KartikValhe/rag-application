// Step 6b-15, part D: the four states of every data screen of the student, teacher and tenant-admin portals.
// A screen that asks the server for a list must tell apart: LOADING (a skeleton, no empty text, no failure text), FAILED (a neutral
// message and a working "Try again", never the empty text and never a text that blames the user), EMPTY (the calm text of a
// successful, truly empty answer) and DATA. Before this step most of these screens turned a failed request into an empty list
// ("No Enrolled Classes", "Class Not Found (404)", "No users found", "No lectures scheduled for today").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as AuthContextModule from "@/features/auth/AuthContext";
import { academicApi } from "@/features/academic/api/academicApi";
import { adminApi } from "@/api/admin";
import { assignmentsApi } from "@/features/assignments/api/assignmentsApi";
import { auditApi } from "@/features/audit/api/auditApi";
import { enrollmentsApi } from "@/features/enrollments/api/enrollmentsApi";
import { rolesApi } from "@/features/roles/api/rolesApi";
import { timetableApi } from "@/features/timetable/api/timetableApi";
import { getPythonWeekday } from "@/features/timetable/utils/timetableHelpers";
import { StudentClassesPage } from "@/features/student/StudentClassesPage";
import { StudentClassDetailPage } from "@/features/student/StudentClassDetailPage";
import { TeacherClassesPage } from "@/features/teacher/TeacherClassesPage";
import { TeacherClassDetailPage } from "@/features/teacher/TeacherClassDetailPage";
import { AdminDashboardPage } from "@/features/admin/AdminDashboardPage";
import { AcademicPage } from "@/features/academic/AcademicPage";
import { AssignmentsPage } from "@/features/assignments/AssignmentsPage";
import { AuditLogPage } from "@/features/audit/AuditLogPage";
import { EnrollmentsPage } from "@/features/enrollments/EnrollmentsPage";
import { RolesPage } from "@/features/roles/RolesPage";
import { ScheduleViewPage } from "@/features/timetable/pages/ScheduleViewPage";
import { NextLectureCard } from "@/features/timetable/components/NextLectureCard";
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
const FAILED_TITLE = /could not load/i;
const SENTINEL = "SERVER-TEXT-MUST-NOT-APPEAR";

type Mode = "loading" | "failed" | "empty" | "data" | "failThenData";
type Who = "student" | "teacher" | "admin";

const never = () => new Promise<never>(() => undefined);
const serverError = () => ({ isAxiosError: true, name: "AxiosError", message: SENTINEL, response: { status: 500, data: { detail: SENTINEL } } });

/** Answers a call as the mode says. `failThenData`: the first call fails, every later call gets the data. */
function answer<T>(mode: Mode, empty: T, data: T): () => Promise<T> {
  let calls = 0;
  return () => {
    calls += 1;
    if (mode === "loading") return never();
    if (mode === "failed") return Promise.reject(serverError());
    if (mode === "failThenData") return calls === 1 ? Promise.reject(serverError()) : Promise.resolve(data);
    return Promise.resolve(mode === "empty" ? empty : data);
  };
}

const CLASS_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const MY_CLASSES = [{ id: CLASS_ID, name: "BCA Batch", kind: "college", subjects: [{ id: "s1", name: "React JS", code: "RJS" }, { id: "s2", name: "Java", code: "JV" }] }];
const CLASS_LIST = { items: [{ id: CLASS_ID, name: "BCA Batch", kind: "college", description: null, created_at: "2026-01-01T00:00:00Z" }], total: 1 };
const NO_CLASS_LIST = { items: [], total: 0 };
const USERS = { items: [{ id: "u9", email: "ann.user@example.test", full_name: "Ann User", is_admin: false, status: "active", created_at: "2026-01-01T00:00:00Z" }], total: 1 };
const NO_USERS = { items: [], total: 0 };
const ROSTER = { items: [{ id: "e1", user_id: "u7", full_name: "Rita Roster", email: "rita@example.test", enrolled_at: "2026-01-02T00:00:00Z" }], total: 1 };

interface Screen {
  name: string;
  who: Who;
  path: string;
  route: string;
  element: React.ReactNode;
  arrange: (mode: Mode) => void;
  /** The text of a successful, truly empty answer. */
  empty: string | RegExp;
  /** A text that only shows when the data is shown. */
  data: string | RegExp;
  /** Texts that must be absent in every state but the one they belong to (a misleading text for a failure). */
  neverWhenFailed?: Array<string | RegExp>;
  /** The screen shows its empty text while loading by design? No: false by default. */
}

const goodDefaults = () => {
  vi.spyOn(adminApi, "getRegistrationMode").mockResolvedValue({ registration_mode: "open" });
  vi.spyOn(adminApi, "listPendingApprovals").mockResolvedValue(NO_USERS as never);
  vi.spyOn(rolesApi, "listPermissions").mockResolvedValue([] as never);
  vi.spyOn(timetableApi, "getMyNextLecture").mockResolvedValue({ status: "ok", message: "", current_lecture: null, next_lecture: null, tenant_timezone: "UTC" } as never);
};

const todayEntry = {
  id: "t1",
  timetable_id: "tt1",
  class_id: CLASS_ID,
  class_name: "BCA Batch",
  subject_id: "s1",
  subject_name: "Distinctive Subject Name",
  subject_code: "DSN",
  day_of_week: getPythonWeekday(),
  start_time: "09:00",
  end_time: "10:00",
  created_at: "2026-01-01T00:00:00Z",
};
const timetable = (entries: unknown[]) => ({ tenant_timezone: "UTC", classes: [{ id: "tt1", class_id: CLASS_ID, class_name: "BCA Batch", status: "published", entries }], teaching_entries: entries });

const SCREENS: Screen[] = [
  {
    name: "student: My Enrolled Classes",
    who: "student",
    path: "/student/classes",
    route: "/student/classes",
    element: <StudentClassesPage />,
    arrange: (m) => vi.spyOn(academicApi, "getMyClasses").mockImplementation(answer(m, [], MY_CLASSES) as never),
    empty: "No Enrolled Classes",
    data: "BCA Batch",
    neverWhenFailed: ["No Enrolled Classes"],
  },
  {
    name: "student: one class",
    who: "student",
    path: "/student/classes/:classId",
    route: `/student/classes/${CLASS_ID}`,
    element: <StudentClassDetailPage />,
    arrange: (m) => vi.spyOn(academicApi, "getMyClasses").mockImplementation(answer(m, [], MY_CLASSES) as never),
    empty: "Class Not Found (404)",
    data: "Enrolled Curriculum Subjects",
    neverWhenFailed: ["Class Not Found (404)"],
  },
  {
    name: "student: class timetable",
    who: "student",
    path: "/student/schedule",
    route: "/student/schedule",
    element: <ScheduleViewPage />,
    arrange: (m) => vi.spyOn(timetableApi, "getMyTimetable").mockImplementation(answer(m, timetable([]), timetable([todayEntry])) as never),
    empty: "No lectures scheduled for today.",
    data: /Distinctive Subject Name/,
    neverWhenFailed: ["No lectures scheduled for today."],
  },
  {
    name: "teacher: My Assigned Classes",
    who: "teacher",
    path: "/teacher/classes",
    route: "/teacher/classes",
    element: <TeacherClassesPage />,
    arrange: (m) => vi.spyOn(academicApi, "getMyClasses").mockImplementation(answer(m, [], MY_CLASSES) as never),
    empty: "No Classes Assigned",
    data: "BCA Batch",
    neverWhenFailed: ["No Classes Assigned"],
  },
  {
    name: "teacher: one class (the class list)",
    who: "teacher",
    path: "/teacher/classes/:classId",
    route: `/teacher/classes/${CLASS_ID}`,
    element: <TeacherClassDetailPage />,
    arrange: (m) => {
      vi.spyOn(academicApi, "getMyClasses").mockImplementation(answer(m, [], MY_CLASSES) as never);
      vi.spyOn(enrollmentsApi, "getClassRoster").mockResolvedValue(ROSTER as never);
    },
    empty: "Class Not Found (404)",
    data: "Assigned Teaching Subjects",
    neverWhenFailed: ["Class Not Found (404)"],
  },
  {
    name: "teacher: one class (the roster)",
    who: "teacher",
    path: "/teacher/classes/:classId",
    route: `/teacher/classes/${CLASS_ID}`,
    element: <TeacherClassDetailPage />,
    arrange: (m) => {
      vi.spyOn(academicApi, "getMyClasses").mockResolvedValue(MY_CLASSES as never);
      vi.spyOn(enrollmentsApi, "getClassRoster").mockImplementation(answer(m, { items: [], total: 0 }, ROSTER) as never);
    },
    empty: "No Students Enrolled",
    data: "Rita Roster",
    neverWhenFailed: ["Roster View Restricted"],
  },
  {
    name: "teacher: class timetable",
    who: "teacher",
    path: "/teacher/schedule",
    route: "/teacher/schedule",
    element: <ScheduleViewPage />,
    arrange: (m) => vi.spyOn(timetableApi, "getMyTimetable").mockImplementation(answer(m, timetable([]), timetable([todayEntry])) as never),
    empty: "No lectures scheduled for today.",
    data: /Distinctive Subject Name/,
    neverWhenFailed: ["No lectures scheduled for today."],
  },
  {
    name: "admin: users",
    who: "admin",
    path: "/admin/users",
    route: "/admin/users",
    element: <AdminDashboardPage />,
    arrange: (m) => vi.spyOn(adminApi, "listUsers").mockImplementation(answer(m, NO_USERS, USERS) as never),
    empty: "No users found.",
    data: "Ann User",
    neverWhenFailed: ["No users found."],
  },
  {
    name: "admin: Classes & Subjects (classes)",
    who: "admin",
    path: "/admin/academic",
    route: "/admin/academic",
    element: <AcademicPage />,
    arrange: (m) => {
      vi.spyOn(academicApi, "listClasses").mockImplementation(answer(m, NO_CLASS_LIST, CLASS_LIST) as never);
      vi.spyOn(academicApi, "listSubjects").mockResolvedValue({ items: [], total: 0 } as never);
    },
    empty: "No Classes Configured",
    data: "BCA Batch",
    neverWhenFailed: ["No Classes Configured"],
  },
  {
    name: "admin: teacher assignments",
    who: "admin",
    path: "/admin/assignments",
    route: "/admin/assignments",
    element: <AssignmentsPage />,
    arrange: (m) => {
      vi.spyOn(academicApi, "listClasses").mockResolvedValue(CLASS_LIST as never);
      const item = { id: "a1", user_id: "u2", teacher_name: "Tara Teacher", teacher_email: "tara@example.test", class_id: CLASS_ID, class_name: "BCA Batch", subject_id: "s1", subject_name: "React JS", assigned_at: "2026-01-01T00:00:00Z" };
      vi.spyOn(assignmentsApi, "listAssignments").mockImplementation(answer(m, { items: [], total: 0 }, { items: [item], total: 1 }) as never);
    },
    empty: "No Teacher Assignments",
    data: "Tara Teacher",
    neverWhenFailed: ["No Teacher Assignments"],
  },
  {
    name: "admin: audit log",
    who: "admin",
    path: "/admin/audit",
    route: "/admin/audit",
    element: <AuditLogPage />,
    arrange: (m) => {
      const item = { id: "l1", actor_email: "boss@example.test", action: "class.create", target_type: "class", target_id: "x", details: null, created_at: "2026-01-01T00:00:00Z" };
      vi.spyOn(auditApi, "listLogs").mockImplementation(answer(m, { items: [], total: 0 }, { items: [item], total: 1 }) as never);
    },
    empty: "No Audit Logs Found",
    data: "boss@example.test",
    neverWhenFailed: ["No Audit Logs Found"],
  },
  {
    name: "admin: enrollments (the class list)",
    who: "admin",
    path: "/admin/enrollments",
    route: "/admin/enrollments",
    element: <EnrollmentsPage />,
    arrange: (m) => {
      vi.spyOn(academicApi, "listClasses").mockImplementation(answer(m, NO_CLASS_LIST, CLASS_LIST) as never);
      vi.spyOn(enrollmentsApi, "getClassRoster").mockResolvedValue(ROSTER as never);
    },
    empty: "No Classes Available",
    data: "Rita Roster",
    neverWhenFailed: ["No Classes Available"],
  },
  {
    name: "admin: enrollments (the roster)",
    who: "admin",
    path: "/admin/enrollments",
    route: "/admin/enrollments",
    element: <EnrollmentsPage />,
    arrange: (m) => {
      vi.spyOn(academicApi, "listClasses").mockResolvedValue(CLASS_LIST as never);
      vi.spyOn(enrollmentsApi, "getClassRoster").mockImplementation(answer(m, { items: [], total: 0 }, ROSTER) as never);
    },
    empty: "No Students Enrolled",
    data: "Rita Roster",
    neverWhenFailed: ["No Students Enrolled"],
  },
  {
    name: "admin: roles (custom roles)",
    who: "admin",
    path: "/admin/roles",
    route: "/admin/roles",
    element: <RolesPage />,
    arrange: (m) => {
      const custom = { id: "r1", name: "Distinctive Custom Role", description: null, is_system: false, permissions: [] };
      vi.spyOn(rolesApi, "listRoles").mockImplementation(answer(m, [], [custom]) as never);
      vi.spyOn(adminApi, "listUsers").mockResolvedValue(USERS as never);
    },
    empty: "No Custom Roles",
    data: "Distinctive Custom Role",
    neverWhenFailed: ["No Custom Roles"],
  },
];

function mockAuth(who: Who) {
  const roles = who === "admin" ? ["tenant_admin"] : [who];
  vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
    user: { id: "u1", isAdmin: who === "admin", roles, permissions: who === "admin" ? ["*"] : ["chat:use"], email: "me@example.test" },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
  } as never);
}

function renderScreen(screen_: Screen) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[screen_.route]} future={ROUTER_FUTURE}>
        <Routes>
          <Route path={screen_.path} element={screen_.element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

let spies: Array<ReturnType<typeof vi.spyOn>> = [];
beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  spies = CONSOLE_METHODS.map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
  goodDefaults();
});
afterEach(() => {
  cleanup();
  for (const spy of spies) expect(spy).not.toHaveBeenCalled();
});

const has = (matcher: string | RegExp) => screen.queryAllByText(matcher).length > 0;
const failedShown = () => screen.queryAllByText(FAILED_TITLE).length > 0;

describe.each(SCREENS)("$name", (s) => {
  beforeEach(() => mockAuth(s.who));

  it("loading: no empty text, no failure text, no data", async () => {
    s.arrange("loading");
    renderScreen(s);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    expect(has(s.empty)).toBe(false);
    expect(failedShown()).toBe(false);
    expect(has(s.data)).toBe(false);
  });

  it("failed: a neutral message and Try again; never the empty text, never a text from the server", async () => {
    s.arrange("failed");
    renderScreen(s);
    await waitFor(() => expect(failedShown()).toBe(true));
    expect(screen.getAllByRole("button", { name: "Try again" }).length).toBeGreaterThan(0);
    expect(has(s.empty)).toBe(false);
    for (const text of s.neverWhenFailed ?? []) expect(has(text), String(text)).toBe(false);
    expect(has(s.data)).toBe(false);
    expect(document.body.textContent).not.toContain(SENTINEL);
  });

  it("failed, then Try again: the data is shown and the failure text is gone", async () => {
    s.arrange("failThenData");
    renderScreen(s);
    await waitFor(() => expect(failedShown()).toBe(true));
    await userEvent.click(screen.getAllByRole("button", { name: "Try again" })[0]);
    await waitFor(() => expect(has(s.data)).toBe(true));
    expect(failedShown()).toBe(false);
  });

  it("empty: the calm text of a successful empty answer, and no failure text", async () => {
    s.arrange("empty");
    renderScreen(s);
    await waitFor(() => expect(has(s.empty)).toBe(true));
    expect(failedShown()).toBe(false);
    expect(screen.queryByText(SENTINEL)).toBeNull();
  });

  it("data: the data is shown, with no empty text and no failure text", async () => {
    s.arrange("data");
    renderScreen(s);
    await waitFor(() => expect(has(s.data)).toBe(true));
    expect(has(s.empty)).toBe(false);
    expect(failedShown()).toBe(false);
  });
});

describe("teacher: the roster that the role may not see is not a failure", () => {
  beforeEach(() => mockAuth("teacher"));
  const screen_: Screen = SCREENS.find((s) => s.name === "teacher: one class (the roster)") as Screen;

  it("a refusal (403) keeps the calm 'Roster View Restricted' note, with no Try again", async () => {
    vi.spyOn(academicApi, "getMyClasses").mockResolvedValue(MY_CLASSES as never);
    vi.spyOn(enrollmentsApi, "getClassRoster").mockRejectedValue({ isAxiosError: true, name: "AxiosError", message: SENTINEL, response: { status: 403, data: { detail: SENTINEL } } });
    renderScreen(screen_);
    expect(await screen.findByText("Roster View Restricted")).toBeTruthy();
    expect(failedShown()).toBe(false);
    expect(document.body.textContent).not.toContain(SENTINEL);
  });

  it("a server error (500) is a failure with Try again, not 'restricted'", async () => {
    vi.spyOn(academicApi, "getMyClasses").mockResolvedValue(MY_CLASSES as never);
    vi.spyOn(enrollmentsApi, "getClassRoster").mockRejectedValue(serverError());
    renderScreen(screen_);
    await waitFor(() => expect(failedShown()).toBe(true));
    expect(screen.queryByText("Roster View Restricted")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Try again" }).length).toBeGreaterThan(0);
  });
});

describe("student: a failed class list never says the student is in no class, and never says the class does not exist", () => {
  beforeEach(() => mockAuth("student"));
  for (const name of ["student: My Enrolled Classes", "student: one class"]) {
    it(name, async () => {
      const s = SCREENS.find((x) => x.name === name) as Screen;
      s.arrange("failed");
      renderScreen(s);
      await waitFor(() => expect(failedShown()).toBe(true));
      expect(document.body.textContent).not.toMatch(/not enrolled|No Enrolled Classes|Class Not Found|does not exist/i);
    });
  }
});

describe("the next lecture card (dashboards)", () => {
  beforeEach(() => mockAuth("student"));
  const renderCard = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter future={ROUTER_FUTURE}>
          <NextLectureCard />
        </MemoryRouter>
      </QueryClientProvider>,
    );

  it("failed: a neutral message with Try again; Try again loads it again", async () => {
    const spy = vi.spyOn(timetableApi, "getMyNextLecture");
    spy.mockRejectedValueOnce(serverError());
    spy.mockResolvedValue({ status: "no_more_today", message: "Calm message.", current_lecture: null, next_lecture: null, tenant_timezone: "UTC" } as never);
    renderCard();
    await waitFor(() => expect(failedShown()).toBe(true));
    expect(document.body.textContent).not.toContain(SENTINEL);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("All Lectures Completed Today")).toBeTruthy();
    expect(failedShown()).toBe(false);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("loading shows no empty text", async () => {
    vi.spyOn(timetableApi, "getMyNextLecture").mockImplementation(never as never);
    renderCard();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(has("All Lectures Completed Today")).toBe(false);
    expect(has("No Upcoming Lectures")).toBe(false);
    expect(failedShown()).toBe(false);
  });
});

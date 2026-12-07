import React from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { ROUTER_FUTURE } from "@/routerFuture";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider } from "@/theme/ThemeProvider";
import { BrandingProvider, BrandingEditorPage } from "@/features/branding";
import { ToastProvider } from "@/components/ui/Toast";
import { AuthProvider } from "@/features/auth/AuthContext";
import {
  ProtectedRoute,
  AdminRoute,
  TeacherRoute,
  StudentRoute,
  PublicRoute,
  PlatformRoute,
} from "@/features/auth/guards";

import { LoginPage } from "@/features/auth/LoginPage";
import { RegisterPage } from "@/features/auth/RegisterPage";
import { ForgotPasswordPage } from "@/features/auth/ForgotPasswordPage";
import { ResetPasswordPage } from "@/features/auth/ResetPasswordPage";
import { VerifyEmailPage } from "@/features/auth/VerifyEmailPage";
import { AcceptInvitationPage } from "@/features/auth/AcceptInvitationPage";
import { RootRedirect } from "@/features/auth/RootRedirect";
import { NoAccessPage } from "@/features/auth/NoAccessPage";

import { PlatformLoginPage } from "@/features/platform/PlatformLoginPage";
import { PlatformDashboardPage } from "@/features/platform/PlatformDashboardPage";
import { AdminDashboardPage } from "@/features/admin/AdminDashboardPage";
import { RolesPage } from "@/features/roles/RolesPage";
import { AcademicPage } from "@/features/academic/AcademicPage";
import { EnrollmentsPage } from "@/features/enrollments/EnrollmentsPage";
import { AssignmentsPage } from "@/features/assignments/AssignmentsPage";
import { AuditLogPage } from "@/features/audit/AuditLogPage";
import { DashboardPage } from "@/features/dashboard/DashboardPage";
import { TeacherClassesPage } from "@/features/teacher/TeacherClassesPage";
import { TeacherClassDetailPage } from "@/features/teacher/TeacherClassDetailPage";
import { StudentClassesPage } from "@/features/student/StudentClassesPage";
import { StudentClassDetailPage } from "@/features/student/StudentClassDetailPage";
import { TimetableEditorPage, ScheduleViewPage } from "@/features/timetable";
import { MaterialsListPage } from "@/features/documents/pages/MaterialsListPage";
import { MaterialDetailPage } from "@/features/documents/pages/MaterialDetailPage";
import { MaterialsUsagePage } from "@/features/documents/pages/MaterialsUsagePage";
import { ChatRoute } from "@/features/chat/page/ChatRoute";
import { SettingsPage } from "@/features/settings/SettingsPage";
import { ErrorBoundary } from "@/components/layout";

// Development-only render lab for the chat screens (step 6b-4). The condition is a build-time constant, so a production
// build drops the lazy import and the page is not in any chunk (tests/chat_lab_build.test.ts proves it).
const ChatLabPage = import.meta.env.DEV ? React.lazy(() => import("@/features/chat/lab/ChatLabPage")) : null;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export const App: React.FC = () => {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <BrandingProvider>
          <ToastProvider>
            <AuthProvider>
              <BrowserRouter future={ROUTER_FUTURE}>
                <ErrorBoundary>
                  <Routes>
                  {/* Public Auth Routes */}
                  <Route
                    path="/login"
                    element={
                      <PublicRoute>
                        <LoginPage />
                      </PublicRoute>
                    }
                  />
                  <Route
                    path="/register"
                    element={
                      <PublicRoute>
                        <RegisterPage />
                      </PublicRoute>
                    }
                  />
                  <Route
                    path="/forgot-password"
                    element={
                      <PublicRoute>
                        <ForgotPasswordPage />
                      </PublicRoute>
                    }
                  />
                  <Route
                    path="/reset-password"
                    element={
                      <PublicRoute>
                        <ResetPasswordPage />
                      </PublicRoute>
                    }
                  />
                  <Route path="/verify-email" element={<VerifyEmailPage />} />
                  <Route path="/accept-invitation" element={<AcceptInvitationPage />} />

                  {/* Superadmin Platform Routes */}
                  <Route path="/platform/login" element={<PlatformLoginPage />} />
                  <Route
                    path="/platform"
                    element={
                      <PlatformRoute>
                        <PlatformDashboardPage />
                      </PlatformRoute>
                    }
                  />

                  {/* Tenant Admin Routes */}
                  <Route
                    path="/admin"
                    element={
                      <AdminRoute>
                        <AdminDashboardPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/roles"
                    element={
                      <AdminRoute>
                        <RolesPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/academic"
                    element={
                      <AdminRoute>
                        <AcademicPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/enrollments"
                    element={
                      <AdminRoute>
                        <EnrollmentsPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/assignments"
                    element={
                      <AdminRoute>
                        <AssignmentsPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/users"
                    element={
                      <AdminRoute>
                        <AdminDashboardPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/audit"
                    element={
                      <AdminRoute>
                        <AuditLogPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/branding"
                    element={
                      <AdminRoute>
                        <BrandingEditorPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/timetables"
                    element={
                      <AdminRoute>
                        <TimetableEditorPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/schedule"
                    element={
                      <AdminRoute>
                        <ScheduleViewPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/materials"
                    element={
                      <AdminRoute permission="document:view">
                        <MaterialsListPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/materials/usage"
                    element={
                      <AdminRoute permission="document:view">
                        <AdminRoute permission="settings:manage">
                          <MaterialsUsagePage />
                        </AdminRoute>
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/admin/materials/:documentId"
                    element={
                      <AdminRoute permission="document:view">
                        <MaterialDetailPage />
                      </AdminRoute>
                    }
                  />

                  {/* Settings (6b-14): one shared page, one address and one strict guard per portal */}
                  <Route
                    path="/admin/settings"
                    element={
                      <AdminRoute>
                        <SettingsPage />
                      </AdminRoute>
                    }
                  />
                  <Route
                    path="/teacher/settings"
                    element={
                      <TeacherRoute teacherOnly>
                        <SettingsPage />
                      </TeacherRoute>
                    }
                  />
                  <Route
                    path="/student/settings"
                    element={
                      <StudentRoute studentOnly>
                        <SettingsPage />
                      </StudentRoute>
                    }
                  />

                  {/* Member & Portal Dashboards */}
                  <Route
                    path="/dashboard"
                    element={
                      <ProtectedRoute portalOnly>
                        <DashboardPage />
                      </ProtectedRoute>
                    }
                  />

                  {/* The neutral page of an account with no role (6b-15): any signed-in user may open it, a user with a role is sent on */}
                  <Route
                    path="/no-access"
                    element={
                      <ProtectedRoute>
                        <NoAccessPage />
                      </ProtectedRoute>
                    }
                  />

                  {/* Teacher Portal Routes */}
                  <Route
                    path="/teacher/dashboard"
                    element={
                      <TeacherRoute>
                        <DashboardPage />
                      </TeacherRoute>
                    }
                  />
                  <Route
                    path="/teacher/classes"
                    element={
                      <TeacherRoute>
                        <TeacherClassesPage />
                      </TeacherRoute>
                    }
                  />
                  <Route
                    path="/teacher/classes/:classId"
                    element={
                      <TeacherRoute>
                        <TeacherClassDetailPage />
                      </TeacherRoute>
                    }
                  />
                  <Route
                    path="/teacher/schedule"
                    element={
                      <TeacherRoute>
                        <ScheduleViewPage />
                      </TeacherRoute>
                    }
                  />
                  <Route
                    path="/teacher/timetables"
                    element={
                      <TeacherRoute>
                        <TimetableEditorPage />
                      </TeacherRoute>
                    }
                  />
                  <Route
                    path="/teacher/materials"
                    element={
                      <TeacherRoute permission="document:view">
                        <MaterialsListPage />
                      </TeacherRoute>
                    }
                  />
                  <Route
                    path="/teacher/materials/:documentId"
                    element={
                      <TeacherRoute permission="document:view">
                        <MaterialDetailPage />
                      </TeacherRoute>
                    }
                  />

                  {/* Student Portal Routes */}
                  <Route
                    path="/student/dashboard"
                    element={
                      <StudentRoute>
                        <DashboardPage />
                      </StudentRoute>
                    }
                  />
                  <Route
                    path="/student/classes"
                    element={
                      <StudentRoute>
                        <StudentClassesPage />
                      </StudentRoute>
                    }
                  />
                  <Route
                    path="/student/classes/:classId"
                    element={
                      <StudentRoute>
                        <StudentClassDetailPage />
                      </StudentRoute>
                    }
                  />
                  <Route
                    path="/student/schedule"
                    element={
                      <StudentRoute>
                        <ScheduleViewPage />
                      </StudentRoute>
                    }
                  />

                  {/* Student chat page (6b-6): students only. /chat is a new chat, /chat/:conversationId opens a stored one (6b-10). */}
                  <Route
                    path="/chat"
                    element={
                      <StudentRoute studentOnly>
                        <ChatRoute />
                      </StudentRoute>
                    }
                  />
                  <Route
                    path="/chat/:conversationId"
                    element={
                      <StudentRoute studentOnly>
                        <ChatRoute />
                      </StudentRoute>
                    }
                  />

                  {/* Teacher and admin preview of the same chat page (6b-12a): its own address, marked as a preview. */}
                  <Route
                    path="/preview/chat"
                    element={
                      <TeacherRoute>
                        <ChatRoute preview />
                      </TeacherRoute>
                    }
                  />
                  <Route
                    path="/preview/chat/:conversationId"
                    element={
                      <TeacherRoute>
                        <ChatRoute preview />
                      </TeacherRoute>
                    }
                  />

                  {/* Development-only chat render lab: no backend calls, absent from production builds */}
                  {ChatLabPage ? (
                    <Route
                      path="/dev/chat-lab"
                      element={
                        <React.Suspense fallback={null}>
                          <ChatLabPage />
                        </React.Suspense>
                      }
                    />
                  ) : null}

                  {/* Default redirect */}
                  <Route path="/" element={<RootRedirect />} />
                  <Route path="*" element={<Navigate to="/login" replace />} />
                </Routes>
              </ErrorBoundary>
            </BrowserRouter>
            </AuthProvider>
          </ToastProvider>
        </BrandingProvider>
      </ThemeProvider>
    </QueryClientProvider >
  );
};


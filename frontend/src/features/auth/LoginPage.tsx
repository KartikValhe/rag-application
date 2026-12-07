import React, { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { useAuth } from "./AuthContext";
import { postLoginPath } from "./landing";
import { clearLoggedOutMark } from "./loginRedirect";
import { Button, Input, Alert, ThemeToggle } from "@/components/ui";
import { getTenantSlug } from "@/api/client";
import { useTheme } from "@/theme/ThemeProvider";
import { useBranding } from "@/features/branding";

const loginSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
  password: z.string().min(8, "Password must be at least 8 characters"),
  tenantSlug: z.string().min(1, "Tenant slug is required"),
});

type LoginFormData = z.infer<typeof loginSchema>;

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const { tenantSlug, setTenantSlug } = useTheme();
  const { branding } = useBranding();
  const navigate = useNavigate();
  const location = useLocation();
  // The login page is on screen: a visitor who opens a protected page from now on is saved as before (fix 6b-6b).
  useEffect(() => {
    clearLoggedOutMark();
  }, []);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [logoFailed, setLogoFailed] = useState<boolean>(false);

  const {
    register,
    handleSubmit,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
    defaultValues: {
      tenantSlug: (tenantSlug && tenantSlug !== "default" ? tenantSlug : getTenantSlug()) || "acme",
      email: "",
      password: "",
    },
  });

  const onSubmit = async (data: LoginFormData) => {
    setErrorMsg(null);
    try {
      setTenantSlug(data.tenantSlug);
      const res = await login({
        email: data.email,
        password: data.password,
        tenant_slug: data.tenantSlug,
      });
      // One place decides (landing.ts). A guard saved where the visitor was heading in location.state.from; only a student follows it.
      const from = (location.state as { from?: unknown } | null)?.from;
      navigate(postLoginPath({ isAdmin: res.is_admin, roles: res.roles }, from));
    } catch (err: unknown) {
      const axiosErr = err as { response?: { data?: { detail?: { message?: string } | string } } };
      const detail = axiosErr.response?.data?.detail;
      const message =
        typeof detail === "object" && detail?.message
          ? detail.message
          : typeof detail === "string"
            ? detail
            : "Invalid email, password, or tenant.";
      setErrorMsg(message);
    }
  };

  const fillQuickCredentials = (slug: string, email: string, pass: string) => {
    setValue("tenantSlug", slug, { shouldValidate: true });
    setValue("email", email, { shouldValidate: true });
    setValue("password", pass, { shouldValidate: true });
    setTenantSlug(slug);
    setLogoFailed(false);
  };

  return (
        <div className="min-h-dvh flex flex-col items-center justify-center bg-background px-4 py-8 sm:py-12 relative w-full">
          <div className="absolute top-4 right-4 z-20">
            <ThemeToggle />
          </div>

          {/* The page's one main landmark and its one h1 (6b-12c). */}
          <main className="w-full max-w-md">

          <div className="w-full max-w-md space-y-6 bg-surface p-6 sm:p-8 rounded-xl border border-border shadow-sm">
            <div className="text-center space-y-3">
              {branding.logo_url && !logoFailed ? (
                <img
                  src={branding.logo_url}
                  alt={branding.display_name}
                  className="h-12 max-w-[200px] object-contain mx-auto mb-2"
                  onError={() => setLogoFailed(true)}
                />
              ) : (
                <div className="w-12 h-12 rounded-xl bg-primary text-primary-foreground flex items-center justify-center font-bold text-xl mx-auto mb-2 shadow-sm">
                  {branding.display_name ? branding.display_name.charAt(0).toUpperCase() : "R"}
                </div>
              )}
              <h1 className="text-2xl font-bold tracking-tight text-text">
                {branding.display_name || "Sign In"}
              </h1>
              <p className="text-sm text-text-muted">
                {branding.tagline || "Access your organization's learning workspace"}
              </p>
            </div>

              {errorMsg && (
                <Alert variant="danger" title="Login Failed">
                  {errorMsg}
                </Alert>
              )}

                <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
                  <Input
                    label="Organization ID (Slug)"
                    placeholder="e.g. acme"
                    autoComplete="organization"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck="false"
                    error={errors.tenantSlug?.message}
                    {...register("tenantSlug")}
                  />

                  <Input
                    label="Email Address"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    autoCapitalize="none"
                    autoCorrect="off"
                    placeholder="you@institution.edu"
                    error={errors.email?.message}
                    {...register("email")}
                  />

          <div className="space-y-1">
                    <Input
                      label="Password"
                      type="password"
                      autoComplete="current-password"
                      placeholder="••••••••"
                      error={errors.password?.message}
                      {...register("password")}
                    />
                    <div className="flex justify-end pt-1">
                      <Link
                        to="/forgot-password"
                        className="text-xs text-primary hover:text-primary-hover font-medium min-h-[44px] sm:min-h-[auto] inline-flex items-center"
                      >
                    Forgot password?
                  </Link>
                </div>
            </div>

                <Button
                  type="submit"
                  className="w-full"
                  size="lg"
                  isLoading={isSubmitting}
                >
                  Sign In
                </Button>
              </form>

              <div className="text-center text-xs text-text-muted space-y-3">
                <div className="min-h-[44px] flex items-center justify-center">
                  Need an account?{" "}
                  <Link
                    to="/register"
                    className="text-primary hover:text-primary-hover font-semibold ml-1 inline-flex items-center"
                  >
                    Register
                  </Link>
                </div>

                {import.meta.env.DEV && (
                  <div className="pt-3 border-t border-border text-left space-y-2">
                    <p className="font-semibold text-text">Quick Demo Accounts:</p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => fillQuickCredentials("acme", "admin@acme.edu", "Admin123!")}
                        className="min-h-[44px] px-3 py-2 bg-surface-muted hover:bg-surface-hover rounded-md border border-border text-text font-medium flex items-center justify-center text-center cursor-pointer transition-colors"
                      >
                        Admin (acme)
                      </button>
                      <button
                        type="button"
                        onClick={() => fillQuickCredentials("acme", "teacher@acme.edu", "Teacher123!")}
                        className="min-h-[44px] px-3 py-2 bg-surface-muted hover:bg-surface-hover rounded-md border border-border text-text font-medium flex items-center justify-center text-center cursor-pointer transition-colors"
                      >
                        Teacher (acme)
                      </button>
                      <button
                        type="button"
                        onClick={() => fillQuickCredentials("acme", "student@acme.edu", "Student123!")}
                        className="min-h-[44px] px-3 py-2 bg-surface-muted hover:bg-surface-hover rounded-md border border-border text-text font-medium flex items-center justify-center text-center cursor-pointer transition-colors"
                      >
                        Student (acme)
                      </button>
                    </div>
                    <div className="pt-1 text-right">
                      <Link
                        to="/platform/login"
                        className="text-xs text-primary hover:underline min-h-[44px] inline-flex items-center"
                      >
                        Platform Superadmin Login &rarr;
                      </Link>
                    </div>
                  </div>
          )}
            </div>
          </div>
          </main>

        {/* Tenant-branded Footer Text */}
        <footer className="mt-6 text-center text-xs text-text-subtle pb-[env(safe-area-inset-bottom)]">
          {branding.footer_text || "© 2026 RAG Platform. All rights reserved."}
        </footer>
      </div>
      );
};

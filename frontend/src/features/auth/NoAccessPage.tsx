import React from "react";
import { Navigate } from "react-router-dom";
import { ShieldQuestion, LogOut } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { useAuth } from "./AuthContext";
import { landingPath } from "./landing";
import { hasPortalRole } from "./routeAccess";

// The neutral page of a signed-in account that holds no role with a portal (step 6b-15). It is deliberately bare: no portal menu,
// no organisation name, no role names, no e-mail address and no request to the server. The only action is Log out.
// A user who DOES hold a role never stays here: they are sent to their own page, so this text is never shown to them.
export const NoAccessPage: React.FC = () => {
  const { user, logout } = useAuth();

  if (hasPortalRole(user)) {
    return <Navigate to={landingPath(user)} replace />;
  }

  return (
    <main className="flex min-h-screen w-full items-center justify-center bg-background p-6">
      <div className="flex w-full max-w-md flex-col items-center rounded-xl border border-border bg-surface p-8 text-center shadow-xs">
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-surface-muted text-text-subtle">
          <ShieldQuestion className="h-6 w-6" aria-hidden="true" />
        </div>
        <h1 className="mb-2 text-xl font-semibold text-text">No access yet</h1>
        <p className="mb-6 text-sm text-text-muted">
          Your account does not have access to a portal yet. Please ask your administrator to assign you a role.
        </p>
        <Button type="button" variant="outline" className="min-h-[44px]" leftIcon={<LogOut className="h-4 w-4" aria-hidden="true" />} onClick={() => void logout()}>
          Log out
        </Button>
      </div>
    </main>
  );
};
